package transport

// Live-DB proof for the ride call path: the trip's two parties may open the
// trip's room, nobody else may, and the room is named after the trip.
// Skips unless TEST_DATABASE_URL is set.

import (
	"context"
	"errors"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"spotlight/backend/internal/calls"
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
		t.Skip("no TEST_DATABASE_URL set — skipping ride call live-DB test")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	if err := pool.Ping(ctx); err != nil {
		t.Fatalf("ping: %v", err)
	}
	t.Cleanup(pool.Close)
	sfu := &callFakeSFU{}
	svc := NewService(pool, nil).WithCalls(calls.New(sfu, time.Minute))
	return &callFx{t: t, ctx: ctx, pool: pool, svc: svc, sfu: sfu}
}

func (f *callFx) user() string {
	f.t.Helper()
	id := uuid.New().String()
	if _, err := f.pool.Exec(f.ctx, `INSERT INTO auth.users (id,email) VALUES ($1,$2)`, id, id+"@ridecall.test"); err != nil {
		f.t.Fatalf("seed user: %v", err)
	}
	testsupport.CleanupUser(f.t, f.pool, id)
	return id
}

func (f *callFx) trip(riderID, driverUserID string) (tripID string, driverRowID string) {
	f.t.Helper()
	if driverUserID != "" {
		if err := f.pool.QueryRow(f.ctx, `
			INSERT INTO drivers (user_id,name,vehicle_reg,vehicle_type,status)
			VALUES ($1,'Call Driver','RIDE-001','car','online') RETURNING id`, driverUserID).Scan(&driverRowID); err != nil {
			f.t.Fatalf("seed driver: %v", err)
		}
	}
	if err := f.pool.QueryRow(f.ctx, `
		INSERT INTO trips (rider_id,driver_id,pickup_address,dest_address,fare_kobo,status,idempotency_key)
		VALUES ($1,$2,'Pickup','Destination',150000,'accepted',$3) RETURNING id`,
		riderID, nullUUID(driverRowID), "call-"+uuid.New().String()).Scan(&tripID); err != nil {
		f.t.Fatalf("seed trip: %v", err)
	}
	return tripID, driverRowID
}

func nullUUID(s string) any {
	if s == "" {
		return nil
	}
	return s
}

func TestLiveDB_RideCall_TripPartiesOnlyAndTheRoomIsTheTrip(t *testing.T) {
	f := newCallFx(t)
	rider := f.user()
	driver := f.user()
	stranger := f.user()
	tripID, _ := f.trip(rider, driver)

	ticket, err := f.svc.OpenCall(f.ctx, tripID, rider, "video")
	if err != nil {
		t.Fatalf("rider open: %v", err)
	}
	wantRoom := "call-ride-" + tripID
	if ticket.Room != wantRoom {
		t.Fatalf("room = %q, want %q", ticket.Room, wantRoom)
	}
	if ticket.Provider != "livekit" || ticket.Token == "" || ticket.URL == "" {
		t.Fatalf("ticket incomplete: %+v", ticket)
	}
	if len(f.sfu.created) != 1 || f.sfu.created[0] != wantRoom {
		t.Fatalf("created = %v, want [%s]", f.sfu.created, wantRoom)
	}

	// The driver joins the same room and holds the room-admin role.
	if _, err := f.svc.OpenCall(f.ctx, tripID, driver, "voice"); err != nil {
		t.Fatalf("driver open: %v", err)
	}
	if len(f.sfu.roles) != 2 || f.sfu.roles[0] != livekit.RolePeer || f.sfu.roles[1] != livekit.RolePeerAdmin {
		t.Fatalf("roles = %v, want [peer peer_admin]", f.sfu.roles)
	}

	// A stranger is refused.
	_, err = f.svc.OpenCall(f.ctx, tripID, stranger, "voice")
	if err == nil {
		t.Fatal("a stranger must not open the trip's room")
	}
	var coded *CodedError
	if !errors.As(err, &coded) || coded.Status != 403 {
		t.Fatalf("stranger error = %v, want a 403", err)
	}

	// An unknown trip is a 404, not a crash.
	if _, err := f.svc.OpenCall(f.ctx, uuid.New().String(), rider, "voice"); err == nil {
		t.Fatal("an unknown trip must not open a room")
	} else if !errors.As(err, &coded) || coded.Status != 404 {
		t.Fatalf("unknown trip error = %v, want a 404", err)
	}

	// A bad mode is refused before the room is touched.
	before := len(f.sfu.created)
	if _, err := f.svc.OpenCall(f.ctx, tripID, rider, "hologram"); err == nil {
		t.Fatal("an unknown mode must be refused")
	}
	if len(f.sfu.created) != before {
		t.Fatalf("a refused mode provisioned a room: %v", f.sfu.created)
	}
}

func TestLiveDB_RideCall_WithoutTheRailItFailsClosed(t *testing.T) {
	f := newCallFx(t)
	rider := f.user()
	tripID, _ := f.trip(rider, "")
	svc := NewService(f.pool, nil) // no WithCalls: live calls are off
	_, err := svc.OpenCall(f.ctx, tripID, rider, "voice")
	if !errors.Is(err, calls.ErrUnavailable) {
		t.Fatalf("err = %v, want ErrUnavailable", err)
	}
}

func TestLiveDB_RideCall_ClosingTheTripClosesTheRoom(t *testing.T) {
	f := newCallFx(t)
	rider := f.user()
	tripID, _ := f.trip(rider, "")
	if _, err := f.svc.OpenCall(f.ctx, tripID, rider, "voice"); err != nil {
		t.Fatalf("open: %v", err)
	}
	f.svc.CloseCall(f.ctx, tripID)
	if len(f.sfu.deleted) != 1 || !strings.Contains(f.sfu.deleted[0], tripID) {
		t.Fatalf("deleted = %v, want the trip's room", f.sfu.deleted)
	}
}
