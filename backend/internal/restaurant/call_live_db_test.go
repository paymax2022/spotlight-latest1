package restaurant

// Live-DB proof for the food call path: the three parties of an order may open
// the order's room, nobody else may, and the room is named after the order and
// closed when the order reaches an end state. Skips unless TEST_DATABASE_URL
// is set.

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
		t.Skip("no TEST_DATABASE_URL set — skipping food call live-DB test")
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

func (f *callFx) user(tag string) string {
	f.t.Helper()
	id := uuid.New().String()
	if _, err := f.pool.Exec(f.ctx, `INSERT INTO auth.users (id,email) VALUES ($1,$2)`, id, id+"@"+tag+".foodcall.test"); err != nil {
		f.t.Fatalf("seed user: %v", err)
	}
	testsupport.CleanupUser(f.t, f.pool, id)
	return id
}

// order seeds a restaurant owned by ownerID and one order placed by
// customerID and delivered by riderID ("" = no rider assigned yet).
func (f *callFx) order(customerID, ownerID, riderID string) string {
	f.t.Helper()
	var restID string
	if err := f.pool.QueryRow(f.ctx,
		`INSERT INTO restaurants (owner_id,name,address,is_open) VALUES ($1,'Call Kitchen','1 Test St',TRUE) RETURNING id`,
		ownerID).Scan(&restID); err != nil {
		f.t.Fatalf("seed restaurant: %v", err)
	}
	var rider any
	if riderID != "" {
		rider = riderID
	}
	var orderID string
	if err := f.pool.QueryRow(f.ctx,
		`INSERT INTO orders (customer_id,restaurant_id,rider_id,subtotal_kobo,total_kobo,status,delivery_address,idempotency_key)
		 VALUES ($1,$2,$3,500000,550000,'ready','1 Destination St',$4) RETURNING id`,
		customerID, restID, rider, "call-"+uuid.New().String()).Scan(&orderID); err != nil {
		f.t.Fatalf("seed order: %v", err)
	}
	return orderID
}

// isCallStatus asserts an error maps onto the given HTTP status through the
// same function the route handler uses.
func isCallStatus(t *testing.T, err error, want int) bool {
	t.Helper()
	return callErrStatus(err) == want
}

func TestLiveDB_FoodCall_OrderPartiesOnlyAndTheRoomIsTheOrder(t *testing.T) {
	f := newCallFx(t)
	customer := f.user("cust")
	owner := f.user("owner")
	rider := f.user("rider")
	stranger := f.user("nobody")
	orderID := f.order(customer, owner, rider)

	ticket, err := f.svc.OpenCall(f.ctx, orderID, customer, "video")
	if err != nil {
		t.Fatalf("customer open: %v", err)
	}
	wantRoom := "call-food-" + orderID
	if ticket.Room != wantRoom {
		t.Fatalf("room = %q, want %q", ticket.Room, wantRoom)
	}
	if ticket.Provider != "livekit" || ticket.Token == "" || ticket.URL == "" {
		t.Fatalf("ticket incomplete: %+v", ticket)
	}
	if len(f.sfu.created) != 1 || f.sfu.created[0] != wantRoom {
		t.Fatalf("created = %v, want [%s]", f.sfu.created, wantRoom)
	}

	// The restaurant joins the same room and holds the room-admin role; so does
	// the rider, as an ordinary peer.
	if _, err := f.svc.OpenCall(f.ctx, orderID, owner, "voice"); err != nil {
		t.Fatalf("owner open: %v", err)
	}
	if _, err := f.svc.OpenCall(f.ctx, orderID, rider, "voice"); err != nil {
		t.Fatalf("rider open: %v", err)
	}
	want := []livekit.Role{livekit.RolePeer, livekit.RolePeerAdmin, livekit.RolePeer}
	if len(f.sfu.roles) != 3 {
		t.Fatalf("roles = %v, want %v", f.sfu.roles, want)
	}
	for i, r := range want {
		if f.sfu.roles[i] != r {
			t.Fatalf("roles = %v, want %v", f.sfu.roles, want)
		}
	}

	// A stranger is refused.
	if _, err := f.svc.OpenCall(f.ctx, orderID, stranger, "voice"); err == nil {
		t.Fatal("a stranger must not open the order's room")
	} else if !isCallStatus(t, err, 403) {
		t.Fatalf("stranger error = %v, want a forbidden", err)
	}

	// An unknown order is a not-found, not a crash and not a room.
	if _, err := f.svc.OpenCall(f.ctx, uuid.New().String(), customer, "voice"); err == nil {
		t.Fatal("an unknown order must not open a room")
	} else if !isCallStatus(t, err, 404) {
		t.Fatalf("unknown order error = %v, want a not-found", err)
	}

	// A bad mode is refused before the room is touched.
	before := len(f.sfu.created)
	if _, err := f.svc.OpenCall(f.ctx, orderID, customer, "hologram"); err == nil {
		t.Fatal("an unknown mode must be refused")
	} else if !errors.Is(err, calls.ErrInvalid) {
		t.Fatalf("mode error = %v, want calls.ErrInvalid", err)
	}
	if len(f.sfu.created) != before {
		t.Fatalf("a refused mode provisioned a room: %v", f.sfu.created)
	}
}

func TestLiveDB_FoodCall_WithoutTheRailItFailsClosed(t *testing.T) {
	f := newCallFx(t)
	customer := f.user("cust")
	owner := f.user("owner")
	orderID := f.order(customer, owner, "")
	svc := NewService(f.pool, nil) // no WithCalls: live calls are off
	if _, err := svc.OpenCall(f.ctx, orderID, customer, "voice"); !errors.Is(err, calls.ErrUnavailable) {
		t.Fatalf("err = %v, want ErrUnavailable", err)
	}
}

func TestLiveDB_FoodCall_AnEndedOrderClosesTheRoom(t *testing.T) {
	f := newCallFx(t)
	customer := f.user("cust")
	owner := f.user("owner")
	orderID := f.order(customer, owner, "")
	if _, err := f.svc.OpenCall(f.ctx, orderID, customer, "voice"); err != nil {
		t.Fatalf("open: %v", err)
	}

	// A state the order can still move on from must leave the room alone.
	f.svc.closeCallForStatus(f.ctx, orderID, OrderPreparing)
	if len(f.sfu.deleted) != 0 {
		t.Fatalf("an in-progress order closed its room: %v", f.sfu.deleted)
	}

	// An end state closes it, and the name is the order's room.
	f.svc.closeCallForStatus(f.ctx, orderID, OrderDelivered)
	if len(f.sfu.deleted) != 1 || !strings.Contains(f.sfu.deleted[0], orderID) {
		t.Fatalf("deleted = %v, want the order's room", f.sfu.deleted)
	}
}
