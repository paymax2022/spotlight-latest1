package testsupport

// Proof against a REAL LiveKit server. The unit suites fake the SFU, which is how
// they can assert "the room was created before the token" — but a fake accepts
// whatever name it is given. These helpers let a test ask the server itself whether
// the room the code named actually exists, and whether the credential it minted is
// one LiveKit's own parser verifies. That is the difference between "the code calls
// the right method" and "a phone can join this call".
//
// Every user is skipped unless LIVEKIT_TEST_URL, LIVEKIT_TEST_API_KEY and
// LIVEKIT_TEST_API_SECRET are all set, so CI stays deterministic. docs/runbooks/livekit.md
// ("Verify") describes pointing them at a throwaway server.

import (
	"context"
	"errors"
	"os"
	"testing"
	"time"

	"github.com/livekit/protocol/auth"

	"spotlight/backend/internal/integrations/livekit"
)

// LiveSFU is a verified connection to a real LiveKit server plus the credentials the
// test needs to parse tokens with LiveKit's own parser.
type LiveSFU struct {
	Client    *livekit.Client
	APIKey    string
	apiSecret string
}

// NewLiveSFU skips unless the three LIVEKIT_TEST_* variables are set, builds the
// production client from them, and fails the test outright if the server does not
// answer — a live harness that silently connects to nothing proves nothing.
func NewLiveSFU(t *testing.T) *LiveSFU {
	t.Helper()
	url, key, secret := os.Getenv("LIVEKIT_TEST_URL"), os.Getenv("LIVEKIT_TEST_API_KEY"), os.Getenv("LIVEKIT_TEST_API_SECRET")
	if url == "" || key == "" || secret == "" {
		t.Skip("no live SFU: set LIVEKIT_TEST_URL, LIVEKIT_TEST_API_KEY and LIVEKIT_TEST_API_SECRET")
	}
	c, err := livekit.NewClient(livekit.Config{URL: url, APIKey: key, APISecret: secret})
	if err != nil {
		t.Fatalf("livekit.NewClient(%s): %v", url, err)
	}
	h, err := probeReachable(context.Background(), c.Health, healthAttempts, healthRetryDelay)
	if err != nil {
		t.Fatalf("live SFU %s is not reachable: %v", h.Host, err)
	}
	return &LiveSFU{Client: c, APIKey: key, apiSecret: secret}
}

// A remote media server is one network round trip away from being slow, and the
// client's health check gives up after five seconds. One missed deadline is a
// slow answer, not a dead server, so the harness asks again before it decides.
const (
	healthAttempts   = 3
	healthRetryDelay = 2 * time.Second
)

// probeReachable calls probe until it answers or the attempts run out. It returns
// the last health it saw together with an error, so the caller can report what
// the server actually said.
func probeReachable(ctx context.Context, probe func(context.Context) livekit.Health, attempts int, delay time.Duration) (livekit.Health, error) {
	if attempts < 1 {
		attempts = 1
	}
	var h livekit.Health
	for i := 0; i < attempts; i++ {
		if i > 0 {
			select {
			case <-ctx.Done():
				return h, ctx.Err()
			case <-time.After(delay):
			}
		}
		h = probe(ctx)
		if h.Reachable {
			return h, nil
		}
	}
	if h.Error == "" {
		h.Error = "no answer"
	}
	return h, errors.New(h.Error)
}

// Rooms lists the room names the server currently holds.
func (s *LiveSFU) Rooms(t *testing.T) []string {
	t.Helper()
	names, err := s.Client.ListRooms(context.Background())
	if err != nil {
		t.Fatalf("ListRooms: %v", err)
	}
	return names
}

// roomTimeout bounds how long a room is chased. A single-node server (the reference
// infra/livekit deployment) answers ListRooms from memory, but a hosted project is
// replicated and answers from an eventually-consistent index: measured against
// LiveKit Cloud, a room created a second ago was still missing from the list while an
// older one had just appeared. Polling is the only way to tell "not yet visible" from
// "never created"; a fixed sleep would be both slower and flakier.
const roomTimeout = 20 * time.Second

func (s *LiveSFU) waitFor(t *testing.T, name string, want bool) []string {
	t.Helper()
	names, err := waitForRoom(time.Now().Add(roomTimeout), name, want, func() ([]string, error) {
		return s.Client.ListRooms(context.Background())
	})
	if err != nil {
		t.Fatalf("ListRooms: %v — the server did not answer in %s", err, roomTimeout)
	}
	return names
}

// waitForRoom polls list until the room's presence matches want, or the deadline
// passes. A failed listing is not a verdict: the media server is remote and one
// timed-out answer says nothing about whether the room exists, so the wait asks
// again. It returns the last room list it saw, and the last transport error if
// the server never answered at all.
func waitForRoom(deadline time.Time, name string, want bool, list func() ([]string, error)) ([]string, error) {
	var names []string
	var lastErr error
	for {
		got, err := list()
		if err != nil {
			lastErr = err
		} else {
			lastErr = nil
			names = got
			found := false
			for _, n := range names {
				if n == name {
					found = true
					break
				}
			}
			if found == want {
				return names, nil
			}
		}
		if time.Now().After(deadline) {
			return names, lastErr
		}
		time.Sleep(250 * time.Millisecond)
	}
}

// HasRoom asks the server whether this exact room exists. The name is the whole
// point: infra/livekit/livekit.yaml runs with auto_create:false, so a room only
// exists because some code asked for it.
func (s *LiveSFU) HasRoom(t *testing.T, name string) bool {
	t.Helper()
	for _, n := range s.waitFor(t, name, true) {
		if n == name {
			return true
		}
	}
	return false
}

// RequireRoom fails unless the server reports the room.
func (s *LiveSFU) RequireRoom(t *testing.T, name string) {
	t.Helper()
	if !s.HasRoom(t, name) {
		t.Fatalf("server has no room %q (rooms: %v) — with auto_create:false a token for it is a dead end",
			name, s.Rooms(t))
	}
}

// RequireNoRoom is the close-side assertion: after a call ends the room must be gone.
func (s *LiveSFU) RequireNoRoom(t *testing.T, name string) {
	t.Helper()
	for _, n := range s.waitFor(t, name, false) {
		if n == name {
			t.Errorf("room %q is still live after close — the parties can rejoin a finished call", name)
			return
		}
	}
}

// Grants verifies a minted token the way the SFU does — LiveKit's own parser, with the
// shared secret — and returns its grants. A token that fails here would be refused at
// connect time no matter what the decoded claims look like.
func (s *LiveSFU) Grants(t *testing.T, jwt, wantRoom, wantIdentity string) *auth.ClaimGrants {
	t.Helper()
	v, err := auth.ParseAPIToken(jwt)
	if err != nil {
		t.Fatalf("LiveKit cannot parse this token: %v", err)
	}
	if got := v.APIKey(); got != s.APIKey {
		t.Errorf("token key = %q, want the configured key", got)
	}
	_, grants, err := v.Verify(s.apiSecret)
	if err != nil {
		t.Fatalf("LiveKit rejects this token: %v", err)
	}
	if grants == nil || grants.Video == nil {
		t.Fatal("token carries no video grant — the server would allow nothing")
	}
	if grants.Identity != wantIdentity {
		t.Errorf("token identity = %q, want %q", grants.Identity, wantIdentity)
	}
	if grants.Video.Room != wantRoom {
		t.Errorf("token room = %q, want %q", grants.Video.Room, wantRoom)
	}
	if !grants.Video.RoomJoin {
		t.Error("token has no roomJoin — the client cannot connect")
	}
	s.RequireRoom(t, wantRoom)
	return grants
}
