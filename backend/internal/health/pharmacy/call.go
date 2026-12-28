package healthpharmacy

// Pharmacy order calls: the patient who placed an order and the pharmacist who
// owns the dispensing pharmacy get a voice or video room for that order — "which
// substitute do you have?", "my parcel has not moved".
//
// The room hangs off the order (`call-pharmacy-<order id>`), because the order is
// the interaction the two people actually share: it names both parties, and it
// ends. The patient/pharmacist message thread is not a usable ref — it has no
// conversation row and no pharmacist on the other end (see consult.go), so there
// would be no second identity to authorize.
//
// Authorization is this module's job; the shared rail only names rooms and mints
// tokens. The pharmacist is the room owner (the dispensing side can end the call
// for both), the patient is an ordinary peer.

import (
	"context"
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"

	"spotlight/backend/go-common/ginutil"
	"spotlight/backend/internal/calls"
)

// Call failures are sentinels so the handler can answer 404 / 403 / 409 / 503
// distinctly, the way the rest of this module maps its errors.
var (
	// ErrCallOrderNotFound — no such order (or it cannot be read).
	ErrCallOrderNotFound = errors.New("pharmacy: order not found")
	// ErrCallNotParticipant — the caller is neither the patient nor this
	// pharmacy's owner. Answered as 403: the order id was already validated.
	ErrCallNotParticipant = errors.New("pharmacy: not a participant of this order")
	// ErrCallEnded — the order is delivered, collected, cancelled, closed or
	// refunded, so there is nothing left to talk about.
	ErrCallEnded = errors.New("pharmacy: this order is no longer active")
)

// WithCalls injects the shared LiveKit call rail. Nil is legal and means "live
// calls are off": OpenCall then fails closed with ErrUnavailable (503) instead of
// handing out a room nobody can join.
func (s *Service) WithCalls(c *calls.Service) *Service {
	s.callRail = c
	return s
}

// OpenCall gives one of the order's two parties a room to talk in.
func (s *Service) OpenCall(ctx context.Context, orderID, userID, mode string) (calls.Ticket, error) {
	if s.callRail == nil {
		return calls.Ticket{}, calls.ErrUnavailable
	}
	if err := calls.ValidateMode(mode); err != nil {
		return calls.Ticket{}, err
	}
	patient, owner, state, err := s.callParties(ctx, orderID)
	if err != nil {
		return calls.Ticket{}, err
	}
	// Checked before the SFU is touched: CreateRoom re-provisions a room that
	// LiveKit already closed when the order ended, so an ended order must be
	// refused rather than revived.
	if callOrderEnded(state) {
		return calls.Ticket{}, ErrCallEnded
	}
	role := calls.RolePeer
	switch userID {
	case owner:
		role = calls.RoleOwner
	case patient:
	default:
		return calls.Ticket{}, ErrCallNotParticipant
	}
	return s.callRail.Open(ctx, calls.NamespacePharmacy, orderID, userID, role)
}

// CloseCall ends the order's room and disconnects whoever is still in it. The
// state machine calls it (transition); best-effort by design — a room that is
// already gone is not an error the caller can act on.
func (s *Service) CloseCall(ctx context.Context, orderID string) {
	if s.callRail == nil {
		return
	}
	_ = s.callRail.Close(ctx, calls.NamespacePharmacy, orderID)
}

// callOrderEnded reports whether an order is past the point of being fulfilled.
// Every state here is one the patient or pharmacist would call an ended
// transaction: DELIVERED/COLLECTED finish the handover (only the bookkeeping
// CLOSED step follows), and CANCELLED/REFUNDED/CLOSED stop it.
func callOrderEnded(s OrderState) bool {
	switch s {
	case StateDelivered, StateCollected, StateClosed, StateCancelled, StateRefunded:
		return true
	default:
		return false
	}
}

// closeCallForState is the state machine's hook: when a transition lands the
// order in an ended state, its room goes with it.
func (s *Service) closeCallForState(ctx context.Context, orderID string, to OrderState) {
	if callOrderEnded(to) {
		s.CloseCall(ctx, orderID)
	}
}

// callParties resolves who is allowed to talk about an order and what state the
// order is in. It reads the order once and resolves the pharmacy's owner through
// the same helper the dispense and payout authZ use, so the call cannot disagree
// with the money path about who the pharmacist is.
func (s *Service) callParties(ctx context.Context, orderID string) (patient, owner string, state OrderState, err error) {
	var providerID string
	const q = `SELECT patient_id, pharmacy_provider_id, state FROM pharmacy_orders WHERE id=$1`
	if err := s.db.QueryRow(ctx, q, orderID).Scan(&patient, &providerID, &state); err != nil {
		return "", "", "", ErrCallOrderNotFound
	}
	owner, err = s.pharmacyOwner(ctx, providerID)
	if err != nil {
		return "", "", "", ErrCallOrderNotFound
	}
	return patient, owner, state, nil
}

// CallErrStatus maps a call failure onto an HTTP status: an unavailable rail is
// 503 (the client must be able to tell "try again later" from "we broke"), a bad
// mode 400, and the three authZ outcomes keep their own codes.
func CallErrStatus(err error) int {
	switch {
	case errors.Is(err, calls.ErrUnavailable):
		return http.StatusServiceUnavailable
	case errors.Is(err, calls.ErrInvalid):
		return http.StatusBadRequest
	case errors.Is(err, ErrCallOrderNotFound):
		return http.StatusNotFound
	case errors.Is(err, ErrCallNotParticipant):
		return http.StatusForbidden
	case errors.Is(err, ErrCallEnded):
		return http.StatusConflict
	default:
		return http.StatusInternalServerError
	}
}

// Call — POST /orders/:id/call (patient or the dispensing pharmacist).
//
// The body may carry {"mode":"voice"|"video"}; an absent body is a voice call.
// The answer has the same shape as every other call endpoint (token +
// rtc{provider,url,room}) so one client hook serves them all.
func (h *Handler) Call(c *gin.Context) {
	userID := ginutil.UserID(c)
	if userID == "" {
		ginutil.FailOK(c, http.StatusUnauthorized, "unauthenticated")
		return
	}
	orderID, ok := uuidPathID(c, "order id")
	if !ok {
		return
	}
	var req struct {
		Mode string `json:"mode"`
	}
	_ = c.ShouldBindJSON(&req)

	ticket, err := h.svc.OpenCall(c.Request.Context(), orderID, userID, req.Mode)
	if err != nil {
		failErr(c, CallErrStatus(err), err)
		return
	}
	c.JSON(http.StatusOK, gin.H{
		keySuccess: true,
		"token":    ticket.Token,
		"rtc": gin.H{
			"provider": ticket.Provider,
			"url":      ticket.URL,
			"room":     ticket.Room,
		},
	})
}
