package healthpharmacy_test

// Live-DB proof for the pharmacy order call: the patient and the pharmacist who
// owns the dispensing pharmacy may open the order's room, nobody else may, an
// order that is no longer being fulfilled has no room, and completing or
// cancelling the order through the real state machine closes it.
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

	healthpharmacy "spotlight/backend/internal/health/pharmacy"
	"spotlight/backend/internal/calls"
	"spotlight/backend/internal/integrations/livekit"
	"spotlight/backend/internal/testsupport"
)

type callSFU struct {
	created []string
	deleted []string
	roles   []livekit.Role
}

func (f *callSFU) ClientURL() string { return "wss://rtc.example.com" }

func (f *callSFU) CreateRoom(_ context.Context, name string) error {
	f.created = append(f.created, name)
	return nil
}

func (f *callSFU) DeleteRoom(_ context.Context, name string) error {
	f.deleted = append(f.deleted, name)
	return nil
}

func (f *callSFU) JoinToken(req livekit.JoinRequest) (livekit.Token, error) {
	f.roles = append(f.roles, req.Role)
	return livekit.Token{JWT: "jwt-" + req.Room, ExpiresAt: time.Now().Add(time.Minute)}, nil
}

type callFixture struct {
	svc   *healthpharmacy.Service
	pool  *pgxpool.Pool
	sfu   *callSFU
	// Parties: patient placed the order; owner runs the pharmacy; stranger owns
	// nothing here.
	patient, owner, stranger, otherOwner string
	pharmacy, otherPharmacy              string
	orderID, otherOrderID                string
}

func newCallFixture(t *testing.T, wantOrderState string) callFixture {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("no TEST_DATABASE_URL set — skipping pharmacy call live-DB tests")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatalf("pool: %v", err)
	}
	if err := pool.Ping(ctx); err != nil {
		t.Fatalf("ping: %v", err)
	}
	// Registered first so LIFO runs it last, after the row cleanups below.
	t.Cleanup(func() { pool.Close() })
	f := callFixture{
		sfu:     &callSFU{},
		pool:    pool,
		patient: uuid.New().String(), owner: uuid.New().String(),
		stranger: uuid.New().String(), otherOwner: uuid.New().String(),
		pharmacy: uuid.New().String(), otherPharmacy: uuid.New().String(),
		orderID: uuid.New().String(), otherOrderID: uuid.New().String(),
	}
	f.svc = healthpharmacy.NewService(pool, nil, nil, nil, nil, nil, nil, nil).
		WithCalls(calls.New(f.sfu, time.Minute))
	for _, u := range []string{f.patient, f.owner, f.stranger, f.otherOwner} {
		if _, err := pool.Exec(ctx,
			`INSERT INTO auth.users (id,email) VALUES ($1,$2) ON CONFLICT DO NOTHING`, u, u+"@callseed.test"); err != nil {
			t.Fatalf("seed user: %v", err)
		}
		testsupport.CleanupUser(t, pool, u)
	}
	for _, p := range []struct{ id, owner, name string }{
		{f.pharmacy, f.owner, "Call Pharmacy"},
		{f.otherPharmacy, f.otherOwner, "Other Pharmacy"},
	} {
		if _, err := pool.Exec(ctx, `INSERT INTO health_providers (id, owner_user_id, domain, provider_type, display_name, status)
			 VALUES ($1,$2,'PHARMACY','pharmacist',$3,'APPROVED')`, p.id, p.owner, p.name); err != nil {
			t.Fatalf("seed provider: %v", err)
		}
	}
	// Two orders: the caller's and one placed by somebody else at another
	// pharmacy, so "not a participant" is proved against a real row.
	for _, o := range []struct {
		id, patientID, providerID string
	}{
		{f.orderID, f.patient, f.pharmacy},
		{f.otherOrderID, f.otherOwner, f.otherPharmacy},
	} {
		if _, err := pool.Exec(ctx, `INSERT INTO pharmacy_orders (id, patient_id, pharmacy_provider_id, state,
				 fulfilment_method, total_kobo, idempotency_key)
			 VALUES ($1,$2,$3,$4,'PICKUP',320000,$5)`, o.id, o.patientID, o.providerID, wantOrderState, "idem-"+o.id); err != nil {
			t.Fatalf("seed order: %v", err)
		}
	}
	t.Cleanup(func() {
		bg := context.Background()
		_, _ = pool.Exec(bg, `DELETE FROM pharmacy_orders WHERE id IN ($1,$2)`, f.orderID, f.otherOrderID)
		_, _ = pool.Exec(bg, `DELETE FROM health_providers WHERE id IN ($1,$2)`, f.pharmacy, f.otherPharmacy)
	})
	return f
}

func TestLiveDB_PharmacyCall_OrderPartiesOnlyAndTheRoomIsTheOrder(t *testing.T) {
	f := newCallFixture(t, "CONFIRMED")
	ctx := context.Background()
	wantRoom := "call-pharmacy-" + f.orderID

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

	// The pharmacist (the provider's owner) joins the same room and holds the
	// owner role, so the side that dispenses can end the call for both.
	if _, err := f.svc.OpenCall(ctx, f.orderID, f.owner, "voice"); err != nil {
		t.Fatalf("pharmacist open: %v", err)
	}
	if len(f.sfu.roles) != 2 || f.sfu.roles[0] != livekit.RolePeer || f.sfu.roles[1] != livekit.RolePeerAdmin {
		t.Fatalf("roles = %v, want [peer peer_admin]", f.sfu.roles)
	}
	for _, n := range f.sfu.created {
		if n != wantRoom {
			t.Fatalf("a party opened a different room: %v", f.sfu.created)
		}
	}

	// A stranger, and a patient of another order, are refused.
	for _, who := range []string{f.stranger, f.otherOwner} {
		_, err := f.svc.OpenCall(ctx, f.orderID, who, "voice")
		if !errors.Is(err, healthpharmacy.ErrCallNotParticipant) {
			t.Fatalf("caller %s err = %v, want ErrCallNotParticipant", who, err)
		}
		if got := healthpharmacy.CallErrStatus(err); got != http.StatusForbidden {
			t.Fatalf("caller %s status = %d, want 403", who, got)
		}
	}

	// An unknown order is a 404, not a crash.
	_, err = f.svc.OpenCall(ctx, uuid.New().String(), f.patient, "voice")
	if !errors.Is(err, healthpharmacy.ErrCallOrderNotFound) {
		t.Fatalf("unknown order err = %v, want ErrCallOrderNotFound", err)
	}
	if got := healthpharmacy.CallErrStatus(err); got != http.StatusNotFound {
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

func TestLiveDB_PharmacyCall_AnEndedOrderHasNoRoom(t *testing.T) {
	// An ended order must not resurrect its room: CreateRoom would reopen a room
	// LiveKit already closed when the order finished.
	f := newCallFixture(t, "DELIVERED")
	ctx := context.Background()
	_, err := f.svc.OpenCall(ctx, f.orderID, f.patient, "voice")
	if !errors.Is(err, healthpharmacy.ErrCallEnded) {
		t.Fatalf("err = %v, want ErrCallEnded", err)
	}
	if got := healthpharmacy.CallErrStatus(err); got != http.StatusConflict {
		t.Fatalf("status = %d, want 409", got)
	}
	if len(f.sfu.created) != 0 {
		t.Fatalf("an ended order provisioned a room: %v", f.sfu.created)
	}
}

func TestLiveDB_PharmacyCall_CancellingTheOrderClosesTheRoom(t *testing.T) {
	f := newCallFixture(t, "CONFIRMED")
	ctx := context.Background()
	if _, err := f.svc.OpenCall(ctx, f.orderID, f.patient, "voice"); err != nil {
		t.Fatalf("open: %v", err)
	}
	if _, err := f.svc.Cancel(ctx, f.patient, f.orderID, "out of stock"); err != nil {
		t.Fatalf("cancel: %v", err)
	}
	wantRoom := "call-pharmacy-" + f.orderID
	if len(f.sfu.deleted) == 0 {
		t.Fatal("cancelling the order left the room open")
	}
	if f.sfu.deleted[len(f.sfu.deleted)-1] != wantRoom {
		t.Fatalf("deleted = %v, want the order's room %q last", f.sfu.deleted, wantRoom)
	}

	// And the same caller cannot then call the order back into existence.
	if _, err := f.svc.OpenCall(ctx, f.orderID, f.patient, "voice"); !errors.Is(err, healthpharmacy.ErrCallEnded) {
		t.Fatalf("after cancel err = %v, want ErrCallEnded", err)
	}
}

func TestLiveDB_PharmacyCall_WithoutTheRailItFailsClosed(t *testing.T) {
	f := newCallFixture(t, "CONFIRMED")
	ctx := context.Background()
	svc := healthpharmacy.NewService(f.pool, nil, nil, nil, nil, nil, nil, nil) // no WithCalls
	_, err := svc.OpenCall(ctx, f.orderID, f.patient, "voice")
	if !errors.Is(err, calls.ErrUnavailable) {
		t.Fatalf("err = %v, want ErrUnavailable", err)
	}
	if got := healthpharmacy.CallErrStatus(err); got != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want 503", got)
	}
	// A close without the rail is a no-op, not a nil dereference.
	svc.CloseCall(ctx, f.orderID)
}
