package connectchat

// Connect match calls: the two people behind a mutual, active match get a voice
// or video room for their conversation.
//
// Authorization is not duplicated here — it is the same resolver that guards
// messaging, because a room is contact and must not be easier to get than a
// message. The rail only names the room (`call-connect-<conversation id>`), so
// both halves of a match always land in the same place and a caller cannot steer
// the name at somebody else's conversation.
//
// A match has no owner, so both sides join as ordinary peers: neither can end the
// call for the other, and the room ends with the interaction instead (a block, an
// unmatch, an account deletion).

import (
	"context"
	"fmt"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"spotlight/backend/go-common/ginutil"
	"spotlight/backend/go-common/httperr"
	"spotlight/backend/internal/calls"
)

// WithCalls injects the shared LiveKit call rail. Nil is legal and means "live
// calls are off": OpenCall then fails closed with ErrUnavailable (503) instead of
// handing out a room nobody can join.
func (s *Service) WithCalls(c *calls.Service) *Service {
	s.callRail = c
	return s
}

// OpenCall gives one half of a match a room to talk to the other half in.
//
// mode is carried for the client — it decides whether a camera is published — and
// the same room serves a voice and a video call. An empty mode is a voice call.
func (s *Service) OpenCall(ctx context.Context, convID, userID, mode string) (calls.Ticket, error) {
	if s.callRail == nil {
		return calls.Ticket{}, calls.ErrUnavailable
	}
	if err := calls.ValidateMode(mode); err != nil {
		return calls.Ticket{}, err
	}
	// The rail requires a uuid ref, and the conversation lookup casts one into
	// SQL. Check the shape here so a typo is a 400 rather than a database cast
	// error reported as our own failure.
	ref := strings.TrimSpace(convID)
	if _, err := uuid.Parse(ref); err != nil {
		return calls.Ticket{}, fmt.Errorf("%w: conversation id must be a uuid", calls.ErrInvalid)
	}
	pm, err := s.resolveConversationByID(ctx, s.db, ref, userID)
	if err != nil {
		return calls.Ticket{}, err
	}
	if pm.state != StateOpen {
		return calls.Ticket{}, ErrConversationClosed
	}
	// TS-009 covers a room as much as a message: an active suspension or ban severs
	// the account from every contact path — including a call already open, which this
	// closes rather than merely refusing to renew.
	restricted, err := s.anyRestricted(ctx, s.db, userID, pm.otherUser)
	if err != nil {
		return calls.Ticket{}, err
	}
	if restricted {
		s.CloseCall(ctx, pm.convID)
		return calls.Ticket{}, ErrRestricted
	}
	// Name the room from the id the database holds, not from the caller's
	// spelling: uuids are case-insensitive, and an uppercase path parameter must
	// not fork one conversation into two rooms.
	return s.callRail.Open(ctx, calls.NamespaceConnect, pm.convID, userID, calls.RolePeer)
}

// CloseCall ends a conversation's room, disconnecting whoever is still in it.
// Modules that end the interaction (a block, an unmatch, an account deletion)
// call it; best-effort by design — a room that is already gone is not an error
// the caller can act on.
func (s *Service) CloseCall(ctx context.Context, convID string) {
	if s.callRail == nil {
		return
	}
	_ = s.callRail.Close(ctx, calls.NamespaceConnect, strings.TrimSpace(convID))
}

// Call — POST /api/v1/connect/conversations/:id/call (participant-only).
//
// The body may carry {"mode":"voice"|"video"}; an absent body is a voice call.
// The answer has the same shape as every other call endpoint in the product
// (token + rtc{provider,url,room}) so one client hook serves them all.
func (h *Handler) Call(c *gin.Context) {
	userID := ginutil.UserID(c)
	if userID == "" {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "authentication required"})
		return
	}
	var req struct {
		Mode string `json:"mode"`
	}
	// An empty or absent body is fine: the default is a voice call.
	_ = c.ShouldBindJSON(&req)

	ticket, err := h.svc.OpenCall(c.Request.Context(), c.Param("id"), userID, req.Mode)
	if err != nil {
		code := errMap.Code(err)
		c.JSON(code, gin.H{"error": httperr.Msg(c, code, err)})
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
