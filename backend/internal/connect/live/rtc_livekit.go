package connectlive

// The LiveKit issuer behind RTCTokenIssuer.
//
// hmacIssuer (the original default) signs a digest of a claim string. That is a
// self-check, not a media credential: no LiveKit server accepts it, so a session
// that issued one had a token and no room. This file mints the real thing on the
// same rail the 1:1 calls and the consult engine use — one LiveKit client, one
// signing path, one way to fail closed.
//
// A live session is one-to-many, so the roles differ from the call rail's
// peer/owner pair: the host and an accepted co-host publish, everyone else only
// subscribes. Nothing here decides WHO may join — Service.IssueRTCToken resolves
// the caller's participant role from the session first.

import (
	"context"
	"fmt"
	"strings"

	"github.com/google/uuid"

	"spotlight/backend/internal/integrations/livekit"
)

// LiveKitRail is the slice of the SFU a live session needs: name a room, mint the
// join token for one identity, say where clients connect, and take the room away
// again when the broadcast ends. *livekit.Client satisfies it; the interface keeps
// the provisioning order testable without a server, because that order is the
// security property.
type LiveKitRail interface {
	ClientURL() string
	CreateRoom(ctx context.Context, name string) error
	DeleteRoom(ctx context.Context, name string) error
	JoinToken(req livekit.JoinRequest) (livekit.Token, error)
}

// liveKitIssuer turns a session plus a participant role into a join credential.
type liveKitIssuer struct{ rail LiveKitRail }

// NewLiveKitRTCIssuer returns the LiveKit-backed issuer, or nil when no rail was
// wired. nil is the answer that keeps Service.IssueRTCToken refusing with
// ErrRTCUnconfig (HTTP 503) instead of handing out a token for a server this
// deployment cannot reach — the same contract NewRTCIssuer keeps for the hmac path.
//
// Wire it with a pointer check, never with a possibly-nil *livekit.Client: a
// typed-nil in an interface is not nil and would panic on the first join.
func NewLiveKitRTCIssuer(rail LiveKitRail) RTCTokenIssuer {
	if rail == nil {
		return nil
	}
	return &liveKitIssuer{rail: rail}
}

// Issue mints the credential for one participant of one session.
//
// The room is created first. infra/livekit/livekit.yaml runs with
// `auto_create: false` on purpose — otherwise any valid participant token could
// conjure a room — so an issuer that only signed a token would be handing out a
// credential for a room that does not exist. CreateRoom is idempotent, so every
// viewer of a live session provisions the same room and joins it.
func (l *liveKitIssuer) Issue(ctx context.Context, sessionID, userID, role string) (*RTCToken, error) {
	id := strings.TrimSpace(sessionID)
	// The session id is the only variable in the room name, so it must stay a uuid:
	// anything else could steer this grant at another session's room (or at a name
	// LiveKit would reject with an error that reads like a server fault).
	if _, err := uuid.Parse(id); err != nil {
		return nil, fmt.Errorf("%w: live session id must be a uuid", ErrInvalidInput)
	}
	room := "live-connect-" + id
	lkRole, ok := liveKitRoleFor(role)
	if !ok {
		return nil, fmt.Errorf("%w: unknown live participant role %q", ErrInvalidInput, role)
	}
	if err := l.rail.CreateRoom(ctx, room); err != nil {
		return nil, fmt.Errorf("connect: provision live room: %w", err)
	}
	tok, err := l.rail.JoinToken(livekit.JoinRequest{
		Room:     room,
		Identity: strings.TrimSpace(userID),
		Role:     lkRole,
	})
	if err != nil {
		return nil, fmt.Errorf("connect: live join token: %w", err)
	}
	return &RTCToken{
		SessionID: id,
		UserID:    userID,
		Channel:   room,
		Room:      room,
		Role:      role,
		Provider:  "livekit",
		URL:       l.rail.ClientURL(),
		Token:     tok.JWT,
		ExpiresAt: tok.ExpiresAt,
	}, nil
}

// Close removes the room this issuer created. The host ending the broadcast is
// the only event that takes it away: a hosted project does not reliably reap an
// empty room, so a room left behind would stay live on the shared project.
//
// The session id is checked exactly as in Issue — it is the only variable in the
// room name, and a name built from anything else could close another session's
// room.
func (l *liveKitIssuer) Close(ctx context.Context, sessionID string) error {
	id := strings.TrimSpace(sessionID)
	if _, err := uuid.Parse(id); err != nil {
		return fmt.Errorf("%w: live session id must be a uuid", ErrInvalidInput)
	}
	if err := l.rail.DeleteRoom(ctx, "live-connect-"+id); err != nil {
		return fmt.Errorf("connect: close live room: %w", err)
	}
	return nil
}

// liveKitRoleFor maps the session's participant role onto an SFU permission set.
// Unknown roles are refused, never defaulted to the widest grant.
func liveKitRoleFor(role string) (livekit.Role, bool) {
	switch role {
	case RoleHost, RoleCohost:
		return livekit.RoleHost, true
	case RoleViewer:
		return livekit.RoleViewer, true
	default:
		return "", false
	}
}
