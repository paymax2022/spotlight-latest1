package healthlab

// Lab order calls: the patient who booked a test and the lab that owns the order
// get a voice or video room for that order — "can I fast this up?", "when will the
// result land?", "what does this value mean?".
//
// The room hangs off the order (`call-lab-<order id>`): the order names both
// parties and it ends. Authorization is this module's job; the shared rail only
// names rooms and mints tokens, and it fails closed when LiveKit is not wired.
//
// Unlike a pharmacy order, an order whose report is RELEASED stays callable. A
// result is the reason the transaction exists, and reading it is the conversation
// that follows — so only a finished order (CLOSED) or a dead one (CANCELLED,
// REFUNDED) has no room.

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
	ErrCallOrderNotFound = errors.New("lab: order not found")
	// ErrCallNotParticipant — the caller is neither the patient nor this lab's
	// owner.
	ErrCallNotParticipant = errors.New("lab: not a participant of this order")
	// ErrCallEnded — the order is closed, cancelled or refunded.
	ErrCallEnded = errors.New("lab: this order is closed")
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
	// Before the SFU is touched: CreateRoom re-provisions a room LiveKit already
	// closed when the order ended, so an ended order is refused, not revived.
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
	return s.callRail.Open(ctx, calls.NamespaceLab, orderID, userID, role)
}

// CloseCall ends the order's room and disconnects whoever is still in it. The
// state machine calls it (transition); best-effort by design — a room that is
// already gone is not an error the caller can act on.
func (s *Service) CloseCall(ctx context.Context, orderID string) {
	if s.callRail == nil {
		return
	}
	_ = s.callRail.Close(ctx, calls.NamespaceLab, orderID)
}

// callOrderEnded reports whether an order is finished or dead. Pipeline states —
// including RESULT_READY, ESCALATED and RELEASED — keep their room: a released
// result is the conversation the patient most needs.
func callOrderEnded(s OrderState) bool {
	switch s {
	case StateClosed, StateCancelled, StateRefunded:
		return true
	default:
		return false
	}
}

// closeCallForState is the state machine's hook: when a transition lands the
// order in a finished state, its room goes with it. Every terminal write in this
// module funnels through transition (transitionTx only moves pipeline states), so
// this single call covers them all.
func (s *Service) closeCallForState(ctx context.Context, orderID string, to OrderState) {
	if callOrderEnded(to) {
		s.CloseCall(ctx, orderID)
	}
}

// callParties resolves who may talk about an order and what state it is in. The
// lab side is resolved through labOwner, the same helper the payout and dispatch
// authZ use, so the call can never disagree with the money path about who owns a
// result.
func (s *Service) callParties(ctx context.Context, orderID string) (patient, owner string, state OrderState, err error) {
	var providerID string
	const q = `SELECT patient_id, lab_provider_id, state FROM lab_orders WHERE id=$1`
	if err := s.db.QueryRow(ctx, q, orderID).Scan(&patient, &providerID, &state); err != nil {
		return "", "", "", ErrCallOrderNotFound
	}
	owner, err = s.labOwner(ctx, providerID)
	if err != nil {
		return "", "", "", ErrCallOrderNotFound
	}
	return patient, owner, state, nil
}

// callErrStatus maps a call failure onto an HTTP status: an unavailable rail is
// 503, a bad mode 400, and the three authZ outcomes keep their own codes.
func callErrStatus(err error) int {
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

// Call — POST /orders/:id/call (patient or the owning lab).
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
		failErr(c, callErrStatus(err), err)
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"token":   ticket.Token,
		"rtc": gin.H{
			"provider": ticket.Provider,
			"url":      ticket.URL,
			"room":     ticket.Room,
		},
	})
}
