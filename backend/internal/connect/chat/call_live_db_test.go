package connectchat

// Live-DB proof for the Connect match call: the two people behind a mutual,
// active match open the conversation's room, and the same server-side gates that
// guard messaging (no match, block, moderation state) guard the call. Skips
// unless TEST_DATABASE_URL is set.

import (
	"context"
	"errors"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"spotlight/backend/internal/calls"
	connectsafety "spotlight/backend/internal/connect/safety"
	connecttrust "spotlight/backend/internal/connect/trust"
	"spotlight/backend/internal/integrations/livekit"
	"spotlight/backend/internal/testsupport"
)

type callFakeSFU struct {
	created []string
	deleted []string
	roles   []livekit.Role
}

func (f *callFakeSFU) ClientURL() string { return "wss://rtc.example.com" }

func (f *callFakeSFU) CreateRoom(_ context.Context, name string) error {
	f.created = append(f.created, name)
	return nil
}

func (f *callFakeSFU) DeleteRoom(_ context.Context, name string) error {
	f.deleted = append(f.deleted, name)
	return nil
}

func (f *callFakeSFU) JoinToken(req livekit.JoinRequest) (livekit.Token, error) {
	f.roles = append(f.roles, req.Role)
	return livekit.Token{JWT: "jwt-" + req.Room, ExpiresAt: time.Now().Add(time.Minute)}, nil
}

type callFx struct {
	t    *testing.T
	ctx  context.Context
	pool *pgxpool.Pool
	svc  *Service
	sfu  *callFakeSFU
}

func newCallFx(t *testing.T) *callFx {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("no TEST_DATABASE_URL set — skipping connect call live-DB test")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	if err := pool.Ping(ctx); err != nil {
		t.Fatalf("ping: %v", err)
	}
	// Pool teardown is registered before any fixture cleanup: t.Cleanup runs in
	// reverse order, so seeded users go first while the pool is still open.
	t.Cleanup(pool.Close)
	sfu := &callFakeSFU{}
	// The real safety collaborators, not stubs: the call path has to agree with the
	// messaging path, and that agreement lives in these two objects.
	safetySvc := connectsafety.NewService(pool)
	cfgReader := connecttrust.NewConfigReader(pool)
	svc := NewService(pool, cfgReader, connecttrust.NewShieldStore(pool, cfgReader, safetySvc), safetySvc).
		WithCalls(calls.New(sfu, time.Minute))
	return &callFx{t: t, ctx: ctx, pool: pool, svc: svc, sfu: sfu}
}

// user seeds an auth user and registers its teardown.
func (f *callFx) user() string {
	f.t.Helper()
	id := uuid.New().String()
	if _, err := f.pool.Exec(f.ctx, `INSERT INTO auth.users (id,email) VALUES ($1,$2)`, id, id+"@connectcall.test"); err != nil {
		f.t.Fatalf("seed user: %v", err)
	}
	testsupport.CleanupUser(f.t, f.pool, id)
	return id
}

// profile seeds the connect profile an auth user matches and chats through.
func (f *callFx) profile(userID string) string {
	f.t.Helper()
	var id string
	if err := f.pool.QueryRow(f.ctx, `INSERT INTO connect_profiles (user_id,display_name) VALUES ($1,$2) RETURNING id`,
		userID, "Caller").Scan(&id); err != nil {
		f.t.Fatalf("seed profile: %v", err)
	}
	return id
}

// pair seeds two users, their profiles and a mutual match between them.
// connect_matches stores a pair in canonical id order (CHECK profile_a <
// profile_b), so LEAST/GREATEST build it.
func (f *callFx) pair() (uidA, uidB, matchID string) {
	f.t.Helper()
	uidA, uidB = f.user(), f.user()
	pa, pb := f.profile(uidA), f.profile(uidB)
	if err := f.pool.QueryRow(f.ctx, `
		INSERT INTO connect_matches (profile_a, profile_b)
		VALUES (LEAST($1::uuid,$2::uuid), GREATEST($1::uuid,$2::uuid)) RETURNING id`,
		pa, pb).Scan(&matchID); err != nil {
		f.t.Fatalf("seed match: %v", err)
	}
	return uidA, uidB, matchID
}

// conversation returns the pair's conversation id, created lazily by the chat
// layer itself so the test does not hand-write a row the service owns.
func (f *callFx) conversation(matchID, userID string) string {
	f.t.Helper()
	convID, _, err := f.svc.OpenConversation(f.ctx, matchID, userID)
	if err != nil {
		f.t.Fatalf("open conversation: %v", err)
	}
	return convID
}

func (f *callFx) setState(convID, state string) {
	f.t.Helper()
	if _, err := f.pool.Exec(f.ctx, `UPDATE connect_conversations SET safety_state = $2 WHERE id = $1`, convID, state); err != nil {
		f.t.Fatalf("set state %q: %v", state, err)
	}
}

func (f *callFx) block(blockerID, blockedID string) {
	f.t.Helper()
	if _, err := f.pool.Exec(f.ctx, `INSERT INTO connect_blocks (id,blocker_id,blocked_id) VALUES ($1,$2,$3)`,
		uuid.New().String(), blockerID, blockedID); err != nil {
		f.t.Fatalf("seed block: %v", err)
	}
}

// restrict severs an account the way moderation does (suspended, no expiry). The
// row cascades with the auth user CleanupUser already removes.
func (f *callFx) restrict(userID string) {
	f.t.Helper()
	if _, err := f.pool.Exec(f.ctx, `INSERT INTO connect_account_restrictions (user_id,type,active) VALUES ($1,'suspended',true)`, userID); err != nil {
		f.t.Fatalf("seed restriction: %v", err)
	}
}

func TestLiveDB_ConnectCall_OnlyTheMatchMayJoin(t *testing.T) {
	f := newCallFx(t)
	uidA, uidB, matchID := f.pair()
	convID := f.conversation(matchID, uidA)
	wantRoom := "call-connect-" + convID

	ticket, err := f.svc.OpenCall(f.ctx, convID, uidA, "video")
	if err != nil {
		t.Fatalf("a opens: %v", err)
	}
	if ticket.Room != wantRoom {
		t.Fatalf("room = %q, want %q", ticket.Room, wantRoom)
	}
	if ticket.Provider != "livekit" || ticket.Token == "" || ticket.URL == "" {
		t.Fatalf("ticket incomplete: %+v", ticket)
	}
	if len(f.sfu.created) != 1 || f.sfu.created[0] != wantRoom {
		t.Fatalf("created = %v, want [%s]", f.sfu.created, wantRoom)
	}

	// The other half of the match joins the same room. A match has no owner, so
	// both sides are ordinary peers — neither holds room admin over the other.
	if _, err := f.svc.OpenCall(f.ctx, convID, uidB, ""); err != nil {
		t.Fatalf("b opens: %v", err)
	}
	if len(f.sfu.created) < 2 {
		t.Fatalf("the second party did not ensure the room: %v", f.sfu.created)
	}
	// CreateRoom is an "ensure this room exists" call, so a second participant
	// re-ensures the same name. What must never happen is a second room.
	for _, n := range f.sfu.created {
		if n != wantRoom {
			t.Fatalf("a participant opened a different room: %v", f.sfu.created)
		}
	}
	if len(f.sfu.roles) != 2 || f.sfu.roles[0] != livekit.RolePeer || f.sfu.roles[1] != livekit.RolePeer {
		t.Fatalf("roles = %v, want [peer peer]", f.sfu.roles)
	}

	// Someone outside the match is refused with the answer messaging gives.
	stranger := f.user()
	_, err = f.svc.OpenCall(f.ctx, convID, stranger, "voice")
	if !errors.Is(err, ErrNoMatch) {
		t.Fatalf("stranger err = %v, want ErrNoMatch", err)
	}
	if got := errMap.Code(err); got != 403 {
		t.Fatalf("stranger status = %d, want 403", got)
	}

	// An unknown conversation is refused the same way: this module answers a
	// missing or foreign conversation with 403, never a distinguishable 404.
	_, err = f.svc.OpenCall(f.ctx, uuid.New().String(), uidA, "voice")
	if !errors.Is(err, ErrNoMatch) {
		t.Fatalf("unknown conversation err = %v, want ErrNoMatch", err)
	}

	// A mode the product does not support is refused before the room is touched.
	before := len(f.sfu.created)
	_, err = f.svc.OpenCall(f.ctx, convID, uidA, "hologram")
	if !errors.Is(err, calls.ErrInvalid) {
		t.Fatalf("bad mode err = %v, want calls.ErrInvalid", err)
	}
	if got := errMap.Code(err); got != 400 {
		t.Fatalf("bad mode status = %d, want 400", got)
	}
	if len(f.sfu.created) != before {
		t.Fatalf("a refused mode provisioned a room: %v", f.sfu.created)
	}
}

func TestLiveDB_ConnectCall_ModerationStateGovernsTheRoom(t *testing.T) {
	f := newCallFx(t)
	uidA, _, matchID := f.pair()
	convID := f.conversation(matchID, uidA)

	// Every state that stops a message must also stop a call: a room is contact.
	for _, st := range []string{StateFlagged, StateUnderReview, StateRestricted, StateClosed} {
		f.setState(convID, st)
		_, err := f.svc.OpenCall(f.ctx, convID, uidA, "voice")
		if !errors.Is(err, ErrConversationClosed) {
			t.Fatalf("state %q: err = %v, want ErrConversationClosed", st, err)
		}
		if got := errMap.Code(err); got != 409 {
			t.Fatalf("state %q: status = %d, want 409", st, got)
		}
	}
	if len(f.sfu.created) != 0 {
		t.Fatalf("a non-open conversation provisioned rooms: %v", f.sfu.created)
	}

	// Open again and the same call works — the gate is the state, not a scar.
	f.setState(convID, StateOpen)
	if _, err := f.svc.OpenCall(f.ctx, convID, uidA, "voice"); err != nil {
		t.Fatalf("an open conversation must allow the call: %v", err)
	}
}

func TestLiveDB_ConnectCall_ABlockRefusesBothSides(t *testing.T) {
	f := newCallFx(t)
	uidA, uidB, matchID := f.pair()
	convID := f.conversation(matchID, uidA)
	if _, err := f.svc.OpenCall(f.ctx, convID, uidA, "voice"); err != nil {
		t.Fatalf("open before the block: %v", err)
	}
	f.block(uidB, uidA)

	_, err := f.svc.OpenCall(f.ctx, convID, uidB, "voice")
	if !errors.Is(err, ErrBlocked) {
		t.Fatalf("blocker err = %v, want ErrBlocked", err)
	}
	if got := errMap.Code(err); got != 403 {
		t.Fatalf("blocker status = %d, want 403", got)
	}
	// A block is symmetric for contact, so the blocked user gets it too.
	if _, err := f.svc.OpenCall(f.ctx, convID, uidA, "voice"); !errors.Is(err, ErrBlocked) {
		t.Fatalf("blocked user err = %v, want ErrBlocked", err)
	}
	// Nothing new was provisioned after the block.
	if len(f.sfu.created) != 1 {
		t.Fatalf("rooms created after the block: %v", f.sfu.created)
	}
}

func TestLiveDB_ConnectCall_ClosingTheConversationClosesTheRoom(t *testing.T) {
	f := newCallFx(t)
	uidA, _, matchID := f.pair()
	convID := f.conversation(matchID, uidA)
	if _, err := f.svc.OpenCall(f.ctx, convID, uidA, "voice"); err != nil {
		t.Fatalf("open: %v", err)
	}
	f.svc.CloseCall(f.ctx, convID)
	if len(f.sfu.deleted) != 1 || f.sfu.deleted[0] != "call-connect-"+convID {
		t.Fatalf("deleted = %v, want the conversation's room", f.sfu.deleted)
	}
}

func TestLiveDB_ConnectCall_WithoutTheRailItFailsClosed(t *testing.T) {
	f := newCallFx(t)
	uidA, _, matchID := f.pair()
	convID := f.conversation(matchID, uidA)
	svc := NewService(f.pool, nil, nil, nil) // no WithCalls: live calls are off
	_, err := svc.OpenCall(f.ctx, convID, uidA, "voice")
	if !errors.Is(err, calls.ErrUnavailable) {
		t.Fatalf("err = %v, want ErrUnavailable", err)
	}
	if got := errMap.Code(err); got != 503 {
		t.Fatalf("status = %d, want 503", got)
	}
	svc.CloseCall(f.ctx, convID) // must be a no-op, not a nil dereference
}

func TestLiveDB_ConnectCall_AForeignRefIsRefusedBeforeTheRoomName(t *testing.T) {
	f := newCallFx(t)
	uidA, _, matchID := f.pair()
	f.conversation(matchID, uidA)

	// The room is named after the conversation, so the ref must be that uuid. A
	// match id (or anything else uuid-shaped but not a conversation) must not
	// reach the naming step, and a non-uuid must be a 400 rather than a database
	// cast error surfaced as a 500.
	_, err := f.svc.OpenCall(f.ctx, matchID+"x", uidA, "voice")
	if !errors.Is(err, calls.ErrInvalid) {
		t.Fatalf("malformed ref err = %v, want calls.ErrInvalid", err)
	}
	if got := errMap.Code(err); got != 400 {
		t.Fatalf("malformed ref status = %d, want 400", got)
	}
	if len(f.sfu.created) != 0 {
		t.Fatalf("a malformed ref provisioned a room: %v", f.sfu.created)
	}
	_, err = f.svc.OpenCall(f.ctx, matchID, uidA, "voice")
	if !errors.Is(err, ErrNoMatch) {
		t.Fatalf("match id as ref err = %v, want ErrNoMatch", err)
	}
	if len(f.sfu.created) != 0 {
		t.Fatalf("a foreign ref provisioned a room: %v", f.sfu.created)
	}
}

// TestLiveDB_ConnectCall_FlaggedMessageEndsTheCall pins the doctrine SendMessage
// already states — "moderation cuts contact immediately mid-conversation" — against
// the room as well as the thread. A live call IS contact, so a message that moves
// the conversation out of 'open' has to take the room with it.
func TestLiveDB_ConnectCall_FlaggedMessageEndsTheCall(t *testing.T) {
	f := newCallFx(t)
	uidA, uidB, matchID := f.pair()
	convID := f.conversation(matchID, uidA)
	wantRoom := "call-connect-" + convID
	t.Cleanup(func() {
		ctx := context.Background()
		if _, err := f.pool.Exec(ctx, `DELETE FROM connect_scam_shield_flags WHERE conversation_id = $1`, convID); err != nil {
			f.t.Errorf("cleanup shield flags: %v", err)
		}
	})

	if _, err := f.svc.OpenCall(f.ctx, convID, uidA, "voice"); err != nil {
		t.Fatalf("a opens: %v", err)
	}
	if _, err := f.svc.OpenCall(f.ctx, convID, uidB, "voice"); err != nil {
		t.Fatalf("b opens: %v", err)
	}
	if len(f.sfu.deleted) != 0 {
		t.Fatalf("an open conversation's room was deleted: %v", f.sfu.deleted)
	}

	// "send money" is one of the seeded financial-solicitation terms
	// (20260627000100_connect_foundation.sql), so the production detector runs here.
	if _, err := f.svc.SendMessage(f.ctx, convID, uidA, SendMessageRequest{
		Body: "can you send money to my wallet",
	}); err != nil {
		t.Fatalf("send: %v", err)
	}

	var state string
	if err := f.pool.QueryRow(f.ctx, `SELECT safety_state FROM connect_conversations WHERE id=$1`, convID).Scan(&state); err != nil {
		t.Fatalf("read state: %v", err)
	}
	if state == StateOpen {
		t.Fatal("a flagged message left the conversation open — the detector did not fire")
	}
	if len(f.sfu.deleted) != 1 || f.sfu.deleted[0] != wantRoom {
		t.Fatalf("deleted = %v, want [%s]: the live room survived a moderation cut", f.sfu.deleted, wantRoom)
	}

	// It stays cut: a flagged thread must not hand back a room on the next try.
	if _, err := f.svc.OpenCall(f.ctx, convID, uidA, "voice"); !errors.Is(err, ErrConversationClosed) {
		t.Fatalf("call after flag err = %v, want ErrConversationClosed", err)
	}
	if len(f.sfu.deleted) != 1 {
		t.Fatalf("the refused call re-touched the room: %v", f.sfu.deleted)
	}
}

// TestLiveDB_ConnectCall_RestrictedPartyIsSevered pins TS-009 for the call path: an
// active suspension or ban removes a member from contact paths, and a live room is a
// contact path. Before this, a suspended account could keep talking on LiveKit while
// every message it sent was refused.
func TestLiveDB_ConnectCall_RestrictedPartyIsSevered(t *testing.T) {
	f := newCallFx(t)
	uidA, uidB, matchID := f.pair()
	convID := f.conversation(matchID, uidA)
	wantRoom := "call-connect-" + convID

	if _, err := f.svc.OpenCall(f.ctx, convID, uidA, "voice"); err != nil {
		t.Fatalf("a opens before the ban: %v", err)
	}
	if _, err := f.svc.OpenCall(f.ctx, convID, uidB, "voice"); err != nil {
		t.Fatalf("b opens before the ban: %v", err)
	}

	f.restrict(uidA)

	// The restricted member cannot open a call...
	if _, err := f.svc.OpenCall(f.ctx, convID, uidA, "voice"); !errors.Is(err, ErrRestricted) {
		t.Fatalf("restricted opener err = %v, want ErrRestricted", err)
	}
	// ...and neither can their partner, because the room would contain them.
	if _, err := f.svc.OpenCall(f.ctx, convID, uidB, "voice"); !errors.Is(err, ErrRestricted) {
		t.Fatalf("partner of a restricted member err = %v, want ErrRestricted", err)
	}
	if got := errMap.Code(errOf(f.svc.OpenCall(f.ctx, convID, uidB, "voice"))); got != 403 {
		t.Fatalf("restricted status = %d, want 403", got)
	}

	// A message attempt is the moment the server notices: the live room goes with it.
	f.sfu.deleted = nil
	if _, err := f.svc.SendMessage(f.ctx, convID, uidB, SendMessageRequest{Body: "are you there"}); !errors.Is(err, ErrRestricted) {
		t.Fatalf("send to a restricted partner err = %v, want ErrRestricted", err)
	}
	if len(f.sfu.deleted) != 1 || f.sfu.deleted[0] != wantRoom {
		t.Fatalf("deleted = %v, want [%s]: a severed account kept its live room", f.sfu.deleted, wantRoom)
	}
}

func errOf(_ interface{}, err error) error { return err }
