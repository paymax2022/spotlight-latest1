package transport

// Ride calls: the rider and the assigned driver can open the trip's room and
// talk. The room hangs off the trip itself, so the trip's own party check is
// the authorization — the call rail never decides who may join.

import (
	"context"
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"

	"spotlight/backend/go-common/ginutil"
	"spotlight/backend/go-common/httperr"
	"spotlight/backend/internal/calls"
)

// WithCalls injects the shared LiveKit call rail. Nil is legal and means
// "live calls are off": OpenCall then fails closed with 503 instead of
// handing out a room that cannot be joined.
func (s *Service) WithCalls(c *calls.Service) *Service {
	s.calls = c
	return s
}

// OpenCall gives one of the trip's two parties a room to talk in. The rider
// and the assigned driver may open it; anybody else is refused.
//
// The room is the trip's: `call-ride-<trip id>`. Mode is carried for the
// client (it decides whether the camera is published); the room itself is
// shared, so a voice call and a video call between the same two people meet
// in the same place.
func (s *Service) OpenCall(ctx context.Context, tripID, userID, mode string) (calls.Ticket, error) {
	if s.calls == nil {
		return calls.Ticket{}, calls.ErrUnavailable
	}
	if err := validateCallMode(mode); err != nil {
		return calls.Ticket{}, err
	}
	riderID, driverUserID, err := s.tripParties(ctx, tripID)
	if err != nil {
		return calls.Ticket{}, err
	}
	if userID != riderID && (driverUserID == "" || userID != driverUserID) {
		return calls.Ticket{}, codedErr(http.StatusForbidden, CodeForbidden, "not a participant of this trip")
	}
	role := calls.RolePeer
	if driverUserID != "" && userID == driverUserID {
		role = calls.RoleOwner
	}
	return s.calls.Open(ctx, calls.NamespaceRide, tripID, userID, role)
}

// CloseCall ends the trip's room. The trip is over, so nobody needs to keep
// talking: the room is closed and whoever is still in it is disconnected.
func (s *Service) CloseCall(ctx context.Context, tripID string) {
	if s.calls == nil {
		return
	}
	_ = s.calls.Close(ctx, calls.NamespaceRide, tripID)
}

// validateCallMode accepts the two media modes a call can be opened in. The
// vocabulary comes from the calls package so every module refuses the same set.
func validateCallMode(mode string) error {
	if err := calls.ValidateMode(mode); err != nil {
		return codedErr(http.StatusBadRequest, CodeInvalidState, "call mode must be voice or video")
	}
	return nil
}

// Call opens the trip's voice/video room. Reachable by both the rider
// (/mobility/trips/:id/call) and the driver (/driver/trips/:id/call) —
// object-level authz in Service.OpenCall is the real gate.
func (h *Handler) Call(c *gin.Context) {
	uid := ginutil.UserID(c)
	var req struct {
		Mode string `json:"mode"`
	}
	// An empty body is fine: the default is a voice call.
	_ = c.ShouldBindJSON(&req)

	ticket, err := h.svc.OpenCall(c.Request.Context(), c.Param("id"), uid, req.Mode)
	if err != nil {
		respondCallErr(c, err)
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

// respondCallErr maps a call failure onto an HTTP answer. An unavailable rail
// is a 503, not a 500: the client must be able to tell "try again later"
// from "we broke".
func respondCallErr(c *gin.Context, err error) {
	switch {
	case errors.Is(err, calls.ErrUnavailable):
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": httperr.Msg(c, http.StatusServiceUnavailable, err)})
	case errors.Is(err, calls.ErrInvalid):
		c.JSON(http.StatusBadRequest, gin.H{"error": httperr.Msg(c, http.StatusBadRequest, err)})
	default:
		respondErr(c, err)
	}
}
