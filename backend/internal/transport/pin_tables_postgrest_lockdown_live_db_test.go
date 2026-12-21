package transport_test

// LIVE-DB grant test for the PIN-table PostgREST lockdown (ADR-PR858, see
// docs/adr/ADR-PR858-pin-tables-postgrest-lockdown.md). parcels, towing_jobs, trips
// and business_deliveries each carry a handover secret (pickup/dropoff PIN,
// towing pin, trip PIN) and were reachable over PostgREST with an ordinary
// user JWT: the courier/driver SELECT policy exposed the PIN column, and the
// sender-only INSERT policy let a user forge rows (any status, own courier,
// no payment). Every legitimate read and write goes through the Go backend as
// the table owner / service_role, so anon and authenticated hold nothing.
//
// The pooling migration adds two more secret-bearing tables to the same rule:
// trip_pool_participants.pin (one handover secret PER commuter, so a leak
// compromises a stranger's ride, not the reader's own) and
// trip_pool_invites.token_hash (the share token — anyone who can read it can
// redeem an invite they were never sent). Both are listed here so a future
// blanket GRANT trips the catalog census as well as the probes below.
//
// Each case runs inside a transaction that seeds as the owner, then drops to
// the PostgREST role with the counterparty's JWT claims, and always rolls
// back — nothing is left behind. Skipped unless TEST_DATABASE_URL is set.

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// pinTable describes one secret-bearing table: how to seed a row whose
// counterparty (courier/driver/operator) is driverID, and which column holds
// the secret that counterparty must never read.
type pinTable struct {
	name      string
	pinColumn string
	// seed inserts one row as the owner and returns its id. ownerID is the
	// customer side (sender/rider/user/business owner); driverID is drivers.id
	// of the counterparty.
	seed func(ctx context.Context, tx pgx.Tx, ownerID, driverID string) (string, error)
	// forge is a client-shaped INSERT the owner would send over PostgREST.
	forge string
	// touch is the column the UPDATE probes write. It defaults to updated_at; the
	// pooling tables have no such column (trip_pool_participants timestamps with
	// joined_at/paid_at, trip_pool_invites with created_at), and the probe must
	// still be a legal statement that can only fail on the grant — otherwise a
	// 42703 would be reported as a pass.
	touch string
}

// touchCol keeps the UPDATE probes valid per table without letting them degrade
// into a no-op: an empty touch would make the statement "SET  = now()", which
// fails on syntax rather than on the grant.
func touchCol(tbl pinTable) string {
	if tbl.touch == "" {
		return "updated_at"
	}
	return tbl.touch
}

var pinTables = []pinTable{
	{
		name: "parcels", pinColumn: "dropoff_pin",
		seed: func(ctx context.Context, tx pgx.Tx, ownerID, driverID string) (id string, err error) {
			err = tx.QueryRow(ctx, `
				INSERT INTO parcels (sender_id, courier_id, pickup_address, dropoff_address,
				                     receiver_name, receiver_phone, fare_kobo, status,
				                     pickup_pin, dropoff_pin)
				VALUES ($1,$2,'A','B','R','+2348000000000',150000,'courier_assigned','1111','2222')
				RETURNING id`, ownerID, driverID).Scan(&id)
			return
		},
		forge: `INSERT INTO parcels (sender_id, courier_id, pickup_address, dropoff_address,
		                             receiver_name, receiver_phone, fare_kobo, status)
		        VALUES ($1,$2,'A','B','R','+2348000000000',150000,'pickup_pin_verified')`,
	},
	{
		name: "towing_jobs", pinColumn: "pin",
		seed: func(ctx context.Context, tx pgx.Tx, ownerID, driverID string) (id string, err error) {
			err = tx.QueryRow(ctx, `
				INSERT INTO towing_jobs (user_id, operator_id, pickup_address, fare_kobo, pin)
				VALUES ($1,$2,'A',150000,'3333') RETURNING id`, ownerID, driverID).Scan(&id)
			return
		},
		forge: `INSERT INTO towing_jobs (user_id, operator_id, pickup_address, fare_kobo)
		        VALUES ($1,$2,'A',150000)`,
	},
	{
		name: "trips", pinColumn: "trip_pin",
		seed: func(ctx context.Context, tx pgx.Tx, ownerID, driverID string) (id string, err error) {
			err = tx.QueryRow(ctx, `
				INSERT INTO trips (rider_id, driver_id, pickup_address, dest_address, fare_kobo,
				                   idempotency_key, trip_pin)
				VALUES ($1,$2,'A','B',150000,$3,'4444') RETURNING id`,
				ownerID, driverID, "pin-lockdown-"+uuid.NewString()).Scan(&id)
			return
		},
		forge: `INSERT INTO trips (rider_id, driver_id, pickup_address, dest_address, fare_kobo, idempotency_key)
		        VALUES ($1,$2,'A','B',150000,'forged-'||gen_random_uuid())`,
	},
	{
		name: "business_deliveries", pinColumn: "dropoff_pin",
		seed: func(ctx context.Context, tx pgx.Tx, ownerID, driverID string) (id string, err error) {
			var bizID string
			if err = tx.QueryRow(ctx, `
				INSERT INTO business_accounts (owner_id, name)
				VALUES ($1,'PIN Lockdown Biz') RETURNING id`, ownerID).Scan(&bizID); err != nil {
				return "", fmt.Errorf("seed business_accounts: %w", err)
			}
			err = tx.QueryRow(ctx, `
				INSERT INTO business_deliveries (business_id, courier_id, pickup_address, dropoff_address,
				                                 receiver_name, receiver_phone, dropoff_pin)
				VALUES ($1,$2,'A','B','R','+2348000000000','5555') RETURNING id`, bizID, driverID).Scan(&id)
			return
		},
		forge: `INSERT INTO business_deliveries (business_id, courier_id, pickup_address, dropoff_address,
		                                         receiver_name, receiver_phone)
		        SELECT b.id, $2, 'A','B','R','+2348000000000' FROM business_accounts b WHERE b.owner_id = $1`,
	},
	// ─── pooling (WP-D, design §5.1 + ADR-PR858 applied to the new tables) ────
	//
	// Both rows hang off a pool whose id is a fixed literal rather than a column
	// reference, because the forge is handed only ($1 owner, $2 driver) and a
	// subquery back into trip_pools would make the expected denial name the WRONG
	// table (that table's grant was never revoked by this test's claim) and the
	// forge probe would pass for the wrong reason. The same literal is used by the
	// seed, which does create the trip and the pool, so a missing grant on the
	// pooling tables — or a re-added one — is the only thing that can decide these
	// cases. Nothing is committed: every case runs in a transaction that rolls back.
	{
		name: "trip_pool_participants", pinColumn: "pin", touch: "paid_at",
		seed: func(ctx context.Context, tx pgx.Tx, ownerID, driverID string) (id string, err error) {
			poolID, err := seedPinPool(ctx, tx, ownerID, driverID, pinPoolTripID, pinPoolID)
			if err != nil {
				return "", err
			}
			// A DECLINED joiner row: exempt from trip_pool_participants_one_active_ux,
			// so the forged APPROVED row below would collide with nothing if the grant
			// existed — the denial must come from the REVOKE, not from an index.
			err = tx.QueryRow(ctx, `
				INSERT INTO public.trip_pool_participants
				    (pool_id, rider_id, role, state, pickup_m, dropoff_m, travelled_m,
				     initial_kobo, share_kobo, bonus_kobo, due_kobo, decided_by, decided_at, pin)
				VALUES ($1,$2,'joiner','DECLINED',1000,5000,4000,200000,160000,40000,200000,'driver',now(),'246813')
				RETURNING id`, poolID, ownerID).Scan(&id)
			if err != nil {
				return "", fmt.Errorf("seed trip_pool_participants (pool %s): %w", poolID, err)
			}
			return id, nil
		},
		// The dangerous forge: an APPROVED row on somebody else's pool, with a
		// settlement_id and an invite_id nobody authorised. invite_id has no FK in
		// the migration, so only the grant stops it.
		forge: `INSERT INTO public.trip_pool_participants
		            (pool_id, rider_id, role, state, due_kobo, invite_id, pin)
		        VALUES ('` + pinPoolID + `',$1,'joiner','APPROVED',150000,$2,'000000')`,
	},
	{
		name: "trip_pool_invites", pinColumn: "token_hash", touch: "accepted_at",
		seed: func(ctx context.Context, tx pgx.Tx, ownerID, driverID string) (id string, err error) {
			poolID, err := seedPinPool(ctx, tx, ownerID, driverID, pinInviteTripID, pinInvitePoolID)
			if err != nil {
				return "", err
			}
			err = tx.QueryRow(ctx, `
				INSERT INTO public.trip_pool_invites (pool_id, created_by, token_hash, expires_at)
				VALUES ($1,$2,$3, now() + interval '1 hour')
				RETURNING id`, poolID, ownerID, "seeded-hash-"+poolID[:8]).Scan(&id)
			if err != nil {
				return "", fmt.Errorf("seed trip_pool_invites (pool %s): %w", poolID, err)
			}
			return id, nil
		},
		// A rider minting their own invite would hand themselves a token whose hash
		// the driver never agreed to publish — the invite is A's to issue (§76).
		forge: `INSERT INTO public.trip_pool_invites (pool_id, created_by, token_hash, expires_at)
		        VALUES ('` + pinInvitePoolID + `',$1,'forged-'||$2::text, now() + interval '1 hour')`,
	},
}

// Fixed ids for the pooling fixtures: one trip + one pool per table so the two
// seeds never collide inside a single transaction, and so the forge's literal
// pool_id matches what the seed created.
const (
	pinPoolTripID   = "0a110000-0000-4000-8000-000000000001"
	pinPoolID       = "0a110000-0000-4000-8000-000000000002"
	pinInviteTripID = "0a110000-0000-4000-8000-000000000003"
	pinInvitePoolID = "0a110000-0000-4000-8000-000000000004"
)

// seedPinPool creates the trip + OPEN pool the pooling tables hang off, with the
// caller's chosen ids. Trips are needed because trip_pools.trip_id is both NOT NULL
// and UNIQUE (one pool per trip), and fare_kobo has a schema floor.
func seedPinPool(ctx context.Context, tx pgx.Tx, riderID, driverID, tripID, poolID string) (string, error) {
	// $4 and not 'pin-lockdown-pool-'||$1: a cast on $1 pins its type to text, which
	// then contradicts the uuid trips.id demands — 42P08, not a policy refusal.
	if _, err := tx.Exec(ctx, `
		INSERT INTO trips (id, rider_id, driver_id, pickup_address, dest_address, fare_kobo, idempotency_key)
		VALUES ($1,$2,$3,'A','B',150000,$4)`,
		tripID, riderID, driverID, "pin-lockdown-pool-"+tripID); err != nil {
		return "", fmt.Errorf("seed trips %s: %w", tripID, err)
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO public.trip_pools
		    (id, trip_id, driver_id, state, seats_total, fare_kobo, route_length_m, commission_bps, join_deadline_at)
		VALUES ($1,$2,$3,'OPEN',4,150000,10000,800, now() + interval '1 hour')`,
		poolID, tripID, driverID); err != nil {
		return "", fmt.Errorf("seed trip_pools %s: %w", poolID, err)
	}
	return poolID, nil
}

// actAs drops the transaction to a PostgREST role carrying userID's JWT
// claims, exactly as PostgREST does per request.
func actAs(ctx context.Context, t *testing.T, tx pgx.Tx, role, userID string) {
	t.Helper()
	claims := fmt.Sprintf(`{"sub":"%s","role":"%s"}`, userID, role)
	if _, err := tx.Exec(ctx, `SELECT set_config('request.jwt.claims', $1, true),
	                                  set_config('request.jwt.claim.sub', $2, true)`, claims, userID); err != nil {
		t.Fatalf("set claims: %v", err)
	}
	if _, err := tx.Exec(ctx, "SET LOCAL ROLE "+role); err != nil {
		t.Fatalf("set role %s: %v", role, err)
	}
}

// wantPermissionDenied requires a grant-level denial on table itself, so a
// 42501 from some other object (or an RLS WITH CHECK refusal) cannot pass.
func wantPermissionDenied(t *testing.T, what, table string, err error) {
	t.Helper()
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) || pgErr.Code != "42501" ||
		!strings.Contains(pgErr.Message, "permission denied for table "+table) {
		t.Fatalf("%s: want permission denied for table %s, got %v", what, table, err)
	}
}

// pinFixture opens a transaction and seeds an owner user, a courier user with
// a drivers row, and one row of tbl. The caller must roll back.
func pinFixture(ctx context.Context, t *testing.T, tbl pinTable) (tx pgx.Tx, ownerID, courierUserID, driverID, rowID string) {
	t.Helper()
	pool := deliverySchemaPool(t)
	t.Cleanup(pool.Close)
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatalf("begin: %v", err)
	}
	t.Cleanup(func() { _ = tx.Rollback(context.Background()) })

	ownerID, courierUserID = uuid.NewString(), uuid.NewString()
	for _, id := range []string{ownerID, courierUserID} {
		if _, err := tx.Exec(ctx, `INSERT INTO auth.users (id,email) VALUES ($1,$2)`, id, id+"@pinlock.test"); err != nil {
			t.Fatalf("seed auth user: %v", err)
		}
	}
	if err := tx.QueryRow(ctx, `
		INSERT INTO drivers (user_id, name, vehicle_reg, status, verification_status)
		VALUES ($1,'PIN Lockdown Courier',$2,'offline','draft') RETURNING id`,
		courierUserID, "PIN-"+courierUserID[:8]).Scan(&driverID); err != nil {
		t.Fatalf("seed driver: %v", err)
	}
	if rowID, err = tbl.seed(ctx, tx, ownerID, driverID); err != nil {
		t.Fatalf("seed %s: %v", tbl.name, err)
	}
	return
}

func TestPinTablesPostgRESTLockdown_Integration(t *testing.T) {
	ctx := context.Background()

	// Catalog check: neither PUBLIC nor the PostgREST roles hold any table or
	// column privilege, so a later blanket GRANT re-exposing a PIN fails here.
	t.Run("catalog: no privileges for PUBLIC/anon/authenticated", func(t *testing.T) {
		pool := deliverySchemaPool(t)
		defer pool.Close()
		for _, tbl := range pinTables {
			var tableGrants, columnGrants int
			if err := pool.QueryRow(ctx, `
				SELECT (SELECT count(*) FROM information_schema.role_table_grants
				         WHERE table_schema='public' AND table_name=$1
				           AND grantee IN ('PUBLIC','anon','authenticated')),
				       (SELECT count(*) FROM information_schema.column_privileges
				         WHERE table_schema='public' AND table_name=$1
				           AND grantee IN ('PUBLIC','anon','authenticated'))`,
				tbl.name).Scan(&tableGrants, &columnGrants); err != nil {
				t.Fatalf("%s: catalog query: %v", tbl.name, err)
			}
			if tableGrants != 0 || columnGrants != 0 {
				t.Errorf("%s: want no PUBLIC/anon/authenticated privileges, got %d table + %d column grants",
					tbl.name, tableGrants, columnGrants)
			}
		}
	})

	for _, tbl := range pinTables {
		tbl := tbl
		t.Run(tbl.name+"/courier cannot read PIN", func(t *testing.T) {
			tx, _, courierUserID, _, rowID := pinFixture(ctx, t, tbl)
			actAs(ctx, t, tx, "authenticated", courierUserID)
			var pin *string
			err := tx.QueryRow(ctx, fmt.Sprintf(`SELECT %s FROM %s WHERE id=$1`, tbl.pinColumn, tbl.name), rowID).Scan(&pin)
			wantPermissionDenied(t, "courier SELECT "+tbl.pinColumn, tbl.name, err)
		})
		t.Run(tbl.name+"/owner cannot read PIN", func(t *testing.T) {
			tx, ownerID, _, _, rowID := pinFixture(ctx, t, tbl)
			actAs(ctx, t, tx, "authenticated", ownerID)
			var pin *string
			err := tx.QueryRow(ctx, fmt.Sprintf(`SELECT %s FROM %s WHERE id=$1`, tbl.pinColumn, tbl.name), rowID).Scan(&pin)
			wantPermissionDenied(t, "owner SELECT "+tbl.pinColumn, tbl.name, err)
		})
		t.Run(tbl.name+"/owner cannot forge a row", func(t *testing.T) {
			tx, ownerID, _, driverID, _ := pinFixture(ctx, t, tbl)
			actAs(ctx, t, tx, "authenticated", ownerID)
			_, err := tx.Exec(ctx, tbl.forge, ownerID, driverID)
			wantPermissionDenied(t, "forged INSERT", tbl.name, err)
		})
		t.Run(tbl.name+"/courier cannot update or delete", func(t *testing.T) {
			tx, _, courierUserID, _, rowID := pinFixture(ctx, t, tbl)
			actAs(ctx, t, tx, "authenticated", courierUserID)
			_, err := tx.Exec(ctx, fmt.Sprintf(`UPDATE %s SET %s = now() WHERE id=$1`, tbl.name, touchCol(tbl)), rowID)
			wantPermissionDenied(t, "UPDATE", tbl.name, err)
			// The failed UPDATE aborted the tx; probe DELETE on a fresh fixture.
			tx2, _, courier2, _, row2 := pinFixture(ctx, t, tbl)
			actAs(ctx, t, tx2, "authenticated", courier2)
			_, err = tx2.Exec(ctx, fmt.Sprintf(`DELETE FROM %s WHERE id=$1`, tbl.name), row2)
			wantPermissionDenied(t, "DELETE", tbl.name, err)
		})
		t.Run(tbl.name+"/anon holds nothing", func(t *testing.T) {
			tx, _, _, _, rowID := pinFixture(ctx, t, tbl)
			actAs(ctx, t, tx, "anon", uuid.NewString())
			var id string
			err := tx.QueryRow(ctx, fmt.Sprintf(`SELECT id FROM %s WHERE id=$1`, tbl.name), rowID).Scan(&id)
			wantPermissionDenied(t, "anon SELECT", tbl.name, err)
		})
		t.Run(tbl.name+"/service_role keeps full access", func(t *testing.T) {
			tx, _, _, _, rowID := pinFixture(ctx, t, tbl)
			actAs(ctx, t, tx, "service_role", uuid.NewString())
			var pin *string
			if err := tx.QueryRow(ctx, fmt.Sprintf(`SELECT %s FROM %s WHERE id=$1`, tbl.pinColumn, tbl.name), rowID).Scan(&pin); err != nil {
				t.Fatalf("service_role SELECT: %v", err)
			}
			if pin == nil {
				t.Fatalf("service_role read a NULL %s; seed should have set it", tbl.pinColumn)
			}
			if _, err := tx.Exec(ctx, fmt.Sprintf(`UPDATE %s SET %s = now() WHERE id=$1`, tbl.name, touchCol(tbl)), rowID); err != nil {
				t.Fatalf("service_role UPDATE: %v", err)
			}
		})
	}
}
