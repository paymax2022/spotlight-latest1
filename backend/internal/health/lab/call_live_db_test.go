package healthlab

// Live-DB proof for the lab order call: the patient and the lab that owns the
// order open the order's room, nobody else may, a closed order has no room, and
// cancelling the order through the real state machine closes it. Unlike a
// pharmacy order, a released result stays callable — "what does this number mean"
// is the conversation the lab is for.
// Skips unless TEST_DATABASE_URL is set.

import (
	"context"
	"errors"
	"net/http"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"spotlight/backend/internal/calls"
	"spotlight/backend/internal/integrations/livekit"
	"spotlight/backend/internal/testsupport"
)

// labCallSFU records what the rail asked the SFU to do.
type labCallSFU struct {
	created []string
	deleted []string
	roles   []livekit.Role
}

func (f *labCallSFU) ClientURL() string { return "wss://rtc.example.com" }

func (f *labCallSFU) CreateRoom(_ context.Context, name string) error {
	f.created = append(f.created, name)
	return nil
}

func (f *labCallSFU) DeleteRoom(_ context.Context, name string) error {
	f.deleted = append(f.deleted, name)
	return nil
}

func (f *labCallSFU) JoinToken(req livekit.JoinRequest) (livekit.Token, error) {
	f.roles = append(f.roles, req.Role)
	return livekit.Token{JWT: "jwt-" + req.Room, ExpiresAt: time.Now().Add(time.Minute)}, nil
}

type labCallFx struct {
	svc            *Service
	pool           *pgxpool.Pool
	sfu            *labCallSFU
	patient, owner string
	foreign        string
	labID          string
	orderID        string
}

func newLabCallFx(t *testing.T, state string) labCallFx {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("no TEST_DATABASE_URL set — skipping lab call live-DB tests")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatalf("pool: %v", err)
	}
	if err := pool.Ping(ctx); err != nil {
		t.Fatalf("ping: %v", err)
	}
	t.Cleanup(pool.Close)
	f := labCallFx{pool: pool, sfu: &labCallSFU{}}
	f.svc = NewService(pool, nil, nil, nil, nil, nil, nil, nil).WithCalls(calls.New(f.sfu, time.Minute))

	f.patient, f.owner = uuid.New().String(), uuid.New().String()
	f.labID = uuid.New().String()
	foreign := uuid.New().String()
	for _, u := range []string{f.patient, f.owner, foreign} {
		if _, err := pool.Exec(ctx,
			`INSERT INTO auth.users (id,email) VALUES ($1,$2) ON CONFLICT DO NOTHING`, u, u+"@labcall.test"); err != nil {
			t.Fatalf("seed user: %v", err)
		}
		testsupport.CleanupUser(t, pool, u)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO health_providers (id, owner_user_id, domain, provider_type, display_name, status)
		 VALUES ($1,$2,'LAB','lab','Call Test Lab','APPROVED')`, f.labID, f.owner); err != nil {
		t.Fatalf("seed provider: %v", err)
	}
	f.orderID = uuid.New().String()
	if _, err := pool.Exec(ctx, `INSERT INTO lab_orders (id, patient_id, lab_provider_id, state, collection_method, total_kobo, idempotency_key)
		 VALUES ($1,$2,$3,$4,'HOME',150000,$5)`, f.orderID, f.patient, f.labID, state, "labcall-"+f.orderID); err != nil {
		t.Fatalf("seed order: %v", err)
	}
	f.foreign = foreign
	t.Cleanup(func() {
		bg := context.Background()
		_, _ = pool.Exec(bg, `DELETE FROM lab_order_lines WHERE order_id IN (SELECT id FROM lab_orders WHERE lab_provider_id=$1)`, f.labID)
		_, _ = pool.Exec(bg, `DELETE FROM lab_orders WHERE id=$1`, f.orderID)
		_, _ = pool.Exec(bg, `DELETE FROM health_providers WHERE id=$1`, f.labID)
	})
	return f
}

func TestLiveDB_LabCall_OrderPartiesOnlyAndTheRoomIsTheOrder(t *testing.T) {
	f := newLabCallFx(t, "SCHEDULED")
	ctx := context.Background()
	wantRoom := "call-lab-" + f.orderID

	ticket, err := f.svc.OpenCall(ctx, f.orderID, f.patient, "video")
	if err != nil {
		t.Fatalf("patient open: %v", err)
	}
	if ticket.Room != wantRoom {
		t.Fatalf("room = %q, want %q", ticket.Room, wantRoom)
	}
	if ticket.Provider != "livekit" || ticket.Token == "" || ticket.URL == "" {
		t.Fatalf("ticket incomplete: %+v", ticket)
	}

	// The lab (the provider's owner) joins the same room as the room owner.
	if _, err := f.svc.OpenCall(ctx, f.orderID, f.owner, "voice"); err != nil {
		t.Fatalf("lab open: %v", err)
	}
	if len(f.sfu.roles) != 2 || f.sfu.roles[0] != livekit.RolePeer || f.sfu.roles[1] != livekit.RolePeerAdmin {
		t.Fatalf("roles = %v, want [peer peer_admin]", f.sfu.roles)
	}
	for _, n := range f.sfu.created {
		if n != wantRoom {
			t.Fatalf("a party opened a different room: %v", f.sfu.created)
		}
	}

	// Somebody outside the order is refused, without learning it exists.
	_, err = f.svc.OpenCall(ctx, f.orderID, f.foreign, "voice")
	if !errors.Is(err, ErrCallNotParticipant) {
		t.Fatalf("stranger err = %v, want ErrCallNotParticipant", err)
	}
	if got := callErrStatus(err); got != http.StatusForbidden {
		t.Fatalf("stranger status = %d, want 403", got)
	}

	// An unknown order is a 404, not a crash.
	_, err = f.svc.OpenCall(ctx, uuid.New().String(), f.patient, "voice")
	if !errors.Is(err, ErrCallOrderNotFound) {
		t.Fatalf("unknown order err = %v, want ErrCallOrderNotFound", err)
	}
	if got := callErrStatus(err); got != http.StatusNotFound {
		t.Fatalf("unknown order status = %d, want 404", got)
	}

	// A mode the rail does not know is refused before any room is touched.
	before := len(f.sfu.created)
	if _, err := f.svc.OpenCall(ctx, f.orderID, f.patient, "hologram"); !errors.Is(err, calls.ErrInvalid) {
		t.Fatalf("bad mode err = %v, want calls.ErrInvalid", err)
	}
	if len(f.sfu.created) != before {
		t.Fatalf("a refused mode provisioned a room: %v", f.sfu.created)
	}
}

func TestLiveDB_LabCall_AReleasedResultIsStillCallable(t *testing.T) {
	// The pipeline states a patient or lab would phone about, including the ones
	// after the report exists.
	for _, st := range []string{"CREATED", "SAMPLE_COLLECTED", "IN_TRANSIT", "ACCESSIONED", "PROCESSING", "RESULT_READY", "ESCALATED", "RELEASED"} {
		f := newLabCallFx(t, st)
		if _, err := f.svc.OpenCall(context.Background(), f.orderID, f.patient, "voice"); err != nil {
			t.Fatalf("state %s: open = %v, want the call allowed", st, err)
		}
	}
	// Only a finished order has no room.
	for _, st := range []string{"CLOSED", "CANCELLED", "REFUNDED"} {
		f := newLabCallFx(t, st)
		_, err := f.svc.OpenCall(context.Background(), f.orderID, f.patient, "voice")
		if !errors.Is(err, ErrCallEnded) {
			t.Fatalf("state %s: err = %v, want ErrCallEnded", st, err)
		}
		if got := callErrStatus(err); got != http.StatusConflict {
			t.Fatalf("state %s: status = %d, want 409", st, got)
		}
		if len(f.sfu.created) != 0 {
			t.Fatalf("state %s provisioned a room: %v", st, f.sfu.created)
		}
	}
}

func TestLiveDB_LabCall_CancellingTheOrderClosesTheRoom(t *testing.T) {
	f := newLabCallFx(t, "SCHEDULED")
	ctx := context.Background()
	if _, err := f.svc.OpenCall(ctx, f.orderID, f.patient, "voice"); err != nil {
		t.Fatalf("open: %v", err)
	}
	if _, err := f.svc.Cancel(ctx, f.patient, f.orderID, "rescheduled"); err != nil {
		t.Fatalf("cancel: %v", err)
	}
	wantRoom := "call-lab-" + f.orderID
	if len(f.sfu.deleted) == 0 {
		t.Fatal("cancelling the order left the room open")
	}
	if f.sfu.deleted[len(f.sfu.deleted)-1] != wantRoom {
		t.Fatalf("deleted = %v, want the order's room %q last", f.sfu.deleted, wantRoom)
	}
	// And the caller cannot call the order back into existence.
	if _, err := f.svc.OpenCall(ctx, f.orderID, f.patient, "voice"); !errors.Is(err, ErrCallEnded) {
		t.Fatalf("after cancel err = %v, want ErrCallEnded", err)
	}
}

func TestLiveDB_LabCall_WithoutTheRailItFailsClosed(t *testing.T) {
	f := newLabCallFx(t, "SCHEDULED")
	ctx := context.Background()
	svc := NewService(f.pool, nil, nil, nil, nil, nil, nil, nil) // no WithCalls
	_, err := svc.OpenCall(ctx, f.orderID, f.patient, "voice")
	if !errors.Is(err, calls.ErrUnavailable) {
		t.Fatalf("err = %v, want ErrUnavailable", err)
	}
	if got := callErrStatus(err); got != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want 503", got)
	}
	svc.CloseCall(ctx, f.orderID) // a no-op, not a nil dereference
}
