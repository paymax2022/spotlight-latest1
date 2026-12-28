package consultengine

// Live-SFU proof for the session-time disconnect.
//
// A paid consult session has a booked end (ends_at). When that time passes the
// sweeper must end the session AND delete its room on the REAL LiveKit server,
// because deleting the room is what actually disconnects the two parties — a
// token that merely expires does not, and a hosted project does not reap an
// empty room. The unit suite (TestSweepWarnsThenEndsAndIsIdempotent) proves
// the sweep calls CloseRoom against a fake rail; only the server proves the
// room really goes away. A close that failed on the wire would be logged and
// swallowed, leaving a live room behind with two people still in it.
//
// Skips unless LIVEKIT_TEST_URL, LIVEKIT_TEST_API_KEY and LIVEKIT_TEST_API_SECRET
// are all set, so CI stays deterministic.

import (
	"context"
	"errors"
	"testing"
	"time"

	"spotlight/backend/internal/integrations/livekit"
	"spotlight/backend/internal/testsupport"
)

// realMedia is the production consult rail (internal/app/consult_livekit.go)
// reduced to the client it wraps: the same livekit.Client making the same calls.
type realMedia struct{ c *livekit.Client }

func (m realMedia) EnsureRoom(ctx context.Context, room string) error {
	return m.c.CreateRoom(ctx, room)
}

func (m realMedia) CloseRoom(ctx context.Context, room string) error {
	return m.c.DeleteRoom(ctx, room)
}

func (m realMedia) JoinToken(ctx context.Context, room, identity string, role MediaRole, ttl time.Duration) (string, error) {
	r := livekit.RolePeer
	if role == MediaPeerAdmin {
		r = livekit.RolePeerAdmin
	}
	tok, err := m.c.JoinToken(livekit.JoinRequest{Room: room, Identity: identity, Role: r, TTL: ttl})
	if err != nil {
		return "", err
	}
	return tok.JWT, nil
}

func (m realMedia) URL() string             { return m.c.ClientURL() }
func (m realMedia) TokenTTL() time.Duration { return livekit.DefaultTokenTTL }

// TestLiveSFUASessionThatRunsOutOfTimeLosesItsRoom proves the whole chain on a
// real media server: the session is booked, the room is provisioned, both
// parties get a credential LiveKit accepts, the booked time passes, the sweeper
// runs, and the room is gone from the server.
func TestLiveSFUASessionThatRunsOutOfTimeLosesItsRoom(t *testing.T) {
	sfu := testsupport.NewLiveSFU(t)
	f := newEngineFixture(t)
	// The same engine, but its media is the real server instead of the fake.
	f.svc = NewService(f.pool, realMedia{c: sfu.Client}, f.escrow, nil).
		WithClock(func() time.Time { return f.clock })

	pkg := f.publishVetVideo(t, 30, 500_000)
	sess, err := f.svc.Book(context.Background(), BookRequest{
		Vertical: VerticalVet, Mode: ModeVideo,
		PatientID:         f.patientID,
		ProviderOwnerKind: OwnerHealthProvider, ProviderOwnerID: f.providerRow,
		ProviderUserID:    f.providerID,
		SourceRef:         "vet_appointment:live-sfu",
		PackageID:         pkg.ID,
	})
	if err != nil {
		t.Fatalf("book: %v", err)
	}
	t.Cleanup(func() { _ = sfu.Client.DeleteRoom(context.Background(), sess.RoomName) })

	join, err := f.svc.Join(context.Background(), sess.ID, f.patientID)
	if err != nil {
		t.Fatalf("join: %v", err)
	}
	// The room must exist on the server, not merely in the code's imagination.
	sfu.RequireRoom(t, sess.RoomName)
	// And the credential must be one LiveKit's own parser accepts, scoped to
	// this room and this party.
	g := sfu.Grants(t, join.Token, sess.RoomName, f.patientID)
	if g.Video.CanPublish == nil || !*g.Video.CanPublish {
		t.Error("a consult party must be able to publish media")
	}
	if join.RTC.Provider != "livekit" || join.RTC.Room != sess.RoomName {
		t.Fatalf("rtc = %+v, want provider livekit and room %q", join.RTC, sess.RoomName)
	}

	// The booked time elapses. The sweeper is the backstop for when both
	// clients are gone and nobody pressed end.
	f.clock = sess.EndsAt.Add(time.Second)
	if err := f.svc.Sweep(context.Background()); err != nil {
		t.Fatalf("sweep: %v", err)
	}

	ended, err := f.svc.Get(context.Background(), sess.ID, f.patientID)
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	if ended.State != StateEnded {
		t.Fatalf("state = %q, want %q", ended.State, StateEnded)
	}
	// The room must be gone from the server. This is the assertion that matters:
	// while the room exists, the two parties are still connected to each other.
	sfu.RequireNoRoom(t, sess.RoomName)

	// And a party arriving after the session ended is refused, not admitted.
	if _, err := f.svc.Join(context.Background(), sess.ID, f.patientID); !errors.Is(err, ErrState) {
		t.Fatalf("join after the session ended: err = %v, want ErrState", err)
	}
}
