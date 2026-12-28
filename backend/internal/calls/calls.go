// Package calls gives a product surface a real voice/video room between two
// named parties — a ride, a food order, a match, a pharmacy order, a lab order.
//
// It exists beside the health consult engine rather than inside it. The consult
// engine prices a session, settles extensions through escrow and audits health
// events; a ride call or a marketplace conversation is free and has none of
// that. Both share the same LiveKit rail, so both fail closed the same way.
//
// The room is named `call-<namespace>-<uuid>`. The namespace keeps one
// product's rooms out of another's, and the uuid keeps a caller from naming a
// room it does not own. Authorization is NOT this package's job: every module
// resolves its own parties first and passes the ref it was given.
package calls

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"

	"spotlight/backend/internal/integrations/livekit"
)

// Namespace names the product surface a call belongs to.
type Namespace string

const (
	// NamespaceRide is a trip between a rider and a driver.
	NamespaceRide Namespace = "ride"
	// NamespaceFood is a delivery order between a customer, a restaurant and a rider.
	NamespaceFood Namespace = "food"
	// NamespaceConnect is a conversation between two matched members.
	NamespaceConnect Namespace = "connect"
	// NamespacePharmacy is a patient/pharmacist consult thread.
	NamespacePharmacy Namespace = "pharmacy"
	// NamespaceLab is a patient/lab order (sample, results, escalation).
	NamespaceLab Namespace = "lab"
)

// Role says what the joining party may do in the room.
type Role string

// Media modes a client may ask to open a call in. The room does not change;
// the mode only tells the client whether to publish a camera track.
const (
	// ModeVoice is audio only.
	ModeVoice = "voice"
	// ModeVideo is audio plus camera.
	ModeVideo = "video"
)

const (
	// RolePeer is the ordinary party: publish and subscribe, no room admin.
	RolePeer Role = "peer"
	// RoleOwner is the party that owns the interaction (the driver, the
	// restaurant, the pharmacist): publish, subscribe and room admin, so it
	// can end the call for both sides.
	RoleOwner Role = "owner"
)

var (
	// ErrUnavailable means LiveKit is not configured. Callers must answer
	// "not available" and never hand out a fabricated room.
	ErrUnavailable = errors.New("calls: live calls are not available")
	// ErrInvalid means the namespace, ref or role was malformed.
	ErrInvalid = errors.New("calls: invalid request")
)

// SFU is the part of the LiveKit client this package needs. *livekit.Client
// satisfies it; the interface keeps the rail testable without a server.
type SFU interface {
	ClientURL() string
	CreateRoom(ctx context.Context, name string) error
	DeleteRoom(ctx context.Context, name string) error
	JoinToken(req livekit.JoinRequest) (livekit.Token, error)
}

// Service hands out rooms and join tokens for one product surface set.
type Service struct {
	sfu SFU
	ttl time.Duration
}

// New builds the rail. A nil SFU is legal and means "not configured": every
// call then fails closed with ErrUnavailable instead of pretending a room
// exists.
func New(sfu SFU, ttl time.Duration) *Service {
	return &Service{sfu: sfu, ttl: ttl}
}

// Ticket is what a client needs to join: the credential and where to use it.
type Ticket struct {
	Provider string `json:"provider"`
	URL      string `json:"url"`
	Room     string `json:"room"`
	Token    string `json:"token"`
}

// Open provisions the room for this interaction (if it is not open yet) and
// mints a join token for one participant.
//
// The caller must have already decided that this user may take part in the
// interaction the ref names; this function only names the room.
func (s *Service) Open(ctx context.Context, ns Namespace, ref, userID string, role Role) (Ticket, error) {
	name, liveRole, err := plan(ns, ref, role)
	if err != nil {
		return Ticket{}, err
	}
	if s == nil || s.sfu == nil {
		return Ticket{}, ErrUnavailable
	}
	if strings.TrimSpace(userID) == "" {
		return Ticket{}, fmt.Errorf("%w: identity is required", ErrInvalid)
	}
	if err := s.sfu.CreateRoom(ctx, name); err != nil {
		return Ticket{}, fmt.Errorf("calls: provision room: %w", err)
	}
	tok, err := s.sfu.JoinToken(livekit.JoinRequest{
		Room:     name,
		Identity: userID,
		Role:     liveRole,
		TTL:      s.ttl,
	})
	if err != nil {
		return Ticket{}, fmt.Errorf("calls: join token: %w", err)
	}
	return Ticket{
		Provider: "livekit",
		URL:      s.sfu.ClientURL(),
		Room:     name,
		Token:    tok.JWT,
	}, nil
}

// Close ends the room and disconnects whoever is still in it. Modules call it
// when the interaction ends (a trip completes, an order is delivered).
func (s *Service) Close(ctx context.Context, ns Namespace, ref string) error {
	name, err := roomFor(ns, ref)
	if err != nil {
		return err
	}
	if s == nil || s.sfu == nil {
		return ErrUnavailable
	}
	if err := s.sfu.DeleteRoom(ctx, name); err != nil {
		return fmt.Errorf("calls: close room: %w", err)
	}
	return nil
}

// plan validates the request and turns it into a room name and a LiveKit role.
func plan(ns Namespace, ref string, role Role) (string, livekit.Role, error) {
	name, err := roomFor(ns, ref)
	if err != nil {
		return "", "", err
	}
	switch role {
	case RolePeer:
		return name, livekit.RolePeer, nil
	case RoleOwner:
		return name, livekit.RolePeerAdmin, nil
	default:
		return "", "", fmt.Errorf("%w: unknown role %q", ErrInvalid, role)
	}
}

// roomFor names the room for one interaction. The ref must be a uuid so the
// name cannot be steered at another namespace's room.
func roomFor(ns Namespace, ref string) (string, error) {
	switch ns {
	case NamespaceRide, NamespaceFood, NamespaceConnect, NamespacePharmacy, NamespaceLab:
	default:
		return "", fmt.Errorf("%w: unknown namespace %q", ErrInvalid, ns)
	}
	trimmed := strings.TrimSpace(ref)
	if trimmed == "" {
		return "", fmt.Errorf("%w: reference is required", ErrInvalid)
	}
	if _, err := uuid.Parse(trimmed); err != nil {
		return "", fmt.Errorf("%w: reference must be a uuid", ErrInvalid)
	}
	return roomName(ns, trimmed), nil
}

// ValidateMode answers whether a client may open a call in the named mode. The
// room itself does not care — one room serves a voice call and a video call
// between the same people — but a module must refuse a mode it never intended
// to support rather than silently treat it as voice. An empty mode is a voice
// call, so a client that does not care can leave it out.
func ValidateMode(mode string) error {
	switch mode {
	case "", ModeVoice, ModeVideo:
		return nil
	default:
		return fmt.Errorf("%w: call mode must be %q or %q", ErrInvalid, ModeVoice, ModeVideo)
	}
}

// roomName is the one place a call room is named.
func roomName(ns Namespace, ref string) string {
	return fmt.Sprintf("call-%s-%s", ns, ref)
}
