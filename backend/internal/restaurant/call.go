package restaurant

// Food calls: the customer, the restaurant and the assigned rider can open the
// order's room and talk. The room hangs off the order, so the order's own party
// check is the authorization — the call rail never decides who may join, and a
// stranger never learns anything beyond "not yours".

import (
	"context"
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"

	"spotlight/backend/go-common/ginutil"
	"spotlight/backend/go-common/httperr"
	"spotlight/backend/internal/calls"
)

// callStatusErrors map a call refusal onto the HTTP status the route answers
// with. The order's party list is the only gate, so the two refusals a caller
// can trigger — wrong person, no such order — must stay distinguishable: a
// client that is told 404 stops retrying, one told 403 knows to ask someone
// else.
var (
	// ErrCallOrderNotFound — no order with that id.
	ErrCallOrderNotFound = errors.New("restaurant: order not found")
	// ErrCallNotParticipant — the caller is not the customer, the restaurant
	// owner or the assigned rider.
	ErrCallNotParticipant = errors.New("restaurant: not a participant of this order")
	// ErrCallEnded — the order has reached an end state, so its call is over.
	ErrCallEnded = errors.New("restaurant: this order is already closed")
)

// WithCalls injects the shared LiveKit call rail. Nil is legal and means
// "live calls are off": OpenCall then fails closed with 503 instead of handing
// out a room nobody can join.
func (s *Service) WithCalls(c *calls.Service) *Service {
	s.callRail = c
	return s
}

// OpenCall gives one of the order's parties a room to talk in.
//
// The room is the order's: `call-food-<order id>`. All three parties meet in
// the same room — a customer asking the restaurant about an allergen and a
// rider asking where the gate is are the same conversation surface. Mode is
// carried for the client (it decides whether the camera is published); the room
// itself is shared, so a voice call and a video call meet in the same place.
func (s *Service) OpenCall(ctx context.Context, orderID, userID, mode string) (calls.Ticket, error) {
	if s.callRail == nil {
		return calls.Ticket{}, calls.ErrUnavailable
	}
	if err := validateCallMode(mode); err != nil {
		return calls.Ticket{}, err
	}
	customer, owner, rider, st, err := s.callParties(ctx, orderID)
	if err != nil {
		return calls.Ticket{}, err
	}
	if isEndStatus(st) {
		return calls.Ticket{}, ErrCallEnded
	}
	role := calls.RolePeer
	switch userID {
	case owner:
		// The restaurant owns the order, so it may also end the call for
		// everyone else (a wrong-number or abusive caller).
		role = calls.RoleOwner
	case customer, rider:
		role = calls.RolePeer
	default:
		return calls.Ticket{}, ErrCallNotParticipant
	}
	return s.callRail.Open(ctx, calls.NamespaceFood, orderID, userID, role)
}

// CloseCall ends the order's room: whoever is still in it is disconnected.
func (s *Service) CloseCall(ctx context.Context, orderID string) {
	if s.callRail == nil {
		return
	}
	_ = s.callRail.Close(ctx, calls.NamespaceFood, orderID)
}

// closeCallForStatus closes the order's room when the order reached an end
// state. It is called from every path that writes a terminal status, so a
// delivered order cannot leave an open room behind.
func (s *Service) closeCallForStatus(ctx context.Context, orderID string, to OrderStatus) {
	if isEndStatus(to) {
		s.CloseCall(ctx, orderID)
	}
}

// isEndStatus is the order lifecycle's set of states where nobody still needs
// to talk about the order: delivered, refunded, failed or otherwise closed.
// `served` stays out of it — a dine-in table can still call the counter.
func isEndStatus(to OrderStatus) bool {
	switch to {
	case OrderDelivered, OrderCancelled, OrderRejected, OrderDispatchFailed, OrderDeliveryFailed, OrderClosed:
		return true
	default:
		return false
	}
}

// callParties resolves the three people behind an order plus its status. The
// status rides along because the call must know whether the order is still
// alive; the parties alone would let a delivered order open a fresh room.
func (s *Service) callParties(ctx context.Context, orderID string) (customer, owner, rider string, status OrderStatus, err error) {
	var restaurantID string
	var riderPtr *string
	const oq = `SELECT customer_id, restaurant_id, rider_id, status FROM orders WHERE id=$1`
	if err := s.db.QueryRow(ctx, oq, orderID).Scan(&customer, &restaurantID, &riderPtr, &status); err != nil {
		return "", "", "", "", ErrCallOrderNotFound
	}
	if err := s.db.QueryRow(ctx, `SELECT owner_id FROM restaurants WHERE id=$1`, restaurantID).Scan(&owner); err != nil {
		return "", "", "", "", ErrCallOrderNotFound
	}
	if riderPtr != nil {
		rider = *riderPtr
	}
	return customer, owner, rider, status, nil
}

// validateCallMode accepts the two media modes a call can be opened in. An
// empty mode is a voice call: the client that does not care does not send one.
// The words live in the calls package so every module refuses the same set.
func validateCallMode(mode string) error {
	return calls.ValidateMode(mode)
}

// callErrStatus maps a call failure onto an HTTP status: unavailable rail →
// 503, malformed request → 400, no such order → 404, wrong party → 403, order
// already closed → 409, anything else → 500. A 500 here means LiveKit refused,
// not that the caller did something wrong, so the two must not share a code.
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
	case err != nil:
		return http.StatusInternalServerError
	default:
		return http.StatusOK
	}
}

// Call opens the order's voice/video room. Reachable by the customer, the
// restaurant and the rider — object-level authz in Service.OpenCall is the gate.
//
// POST /restaurant/orders/:orderId/call
func (h *Handler) Call(c *gin.Context) {
	userID := ginutil.UserID(c)
	var req struct {
		Mode string `json:"mode"`
	}
	// An empty body is fine: the default is a voice call.
	_ = c.ShouldBindJSON(&req)

	ticket, err := h.svc.OpenCall(c.Request.Context(), c.Param("orderId"), userID, req.Mode)
	if err != nil {
		status := callErrStatus(err)
		c.JSON(status, gin.H{keyError: httperr.Msg(c, status, err)})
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
