package doctor

// lab_result_writer_live_db_test.go — LAB-007: the doctor-console lab-result
// intake rail (POST /lab-orders/:orderId/result and its vet twin).
//
// The console shipped every lab-result READ (result-by-order, inbox, rich,
// review, share, comparisons) and the mobile app shipped the matching
// consumers (getLabResult, markLabResultReviewed, the new_lab_result alert),
// but repo-wide nothing ever INSERTed into doctor_lab_results /
// doctor_pet_lab_results — "doctor use of the lab result to aid treatment"
// was dead-on-arrival: the order's CHECK-allowed 'resulted'/'reviewed'
// statuses were unreachable and the inbox could never list anything. These
// tests pin the writer's contract end-to-end at the store layer:
//
//	order ordered ──Record──▶ result + values + notification + status resulted
//	   same Idempotency-Key ──replay──▶ identical result, zero extra rows
//	   reviewed ──Review──▶ status reviewed
//	   cancelled ──Record──▶ ErrLabOrderCancelled (409), no rows
//
// Runs only with TEST_DATABASE_URL set; owns and removes its fixture.

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
)

type labFixture struct {
	repo       *Repository
	pool       *pgxpool.Pool
	userID     string
	orderID    string
	petOrderID string
}

func newLabFixture(t *testing.T) labFixture {
	t.Helper()
	ctx := context.Background()
	pool := livePool(t)
	f := labFixture{
		repo:       NewRepository(pool),
		pool:       pool,
		userID:     uuid.NewString(),
		orderID:    uuid.NewString(),
		petOrderID: uuid.NewString(),
	}
	seed := []struct {
		q    string
		args []any
	}{
		{`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1,$2,$3)`,
			[]any{f.userID, f.userID + "@lab007.invalid",
				map[string]any{"full_name": "Doctor B Bassey", "role": "doctor"}}},
		{`INSERT INTO doctor_lab_orders
		     (id, user_id, patient, status, priority, idempotency_key)
		 VALUES ($1,$2,'{"name":"Ada Emeka"}'::jsonb,'ordered','routine',$3)`,
			[]any{f.orderID, f.userID, "lab007_order_" + f.orderID}},
		{`INSERT INTO doctor_pet_lab_orders
		     (id, user_id, ref, status, tests, idempotency_key)
		 VALUES ($1,$2,'PET-1','ordered','["FBC"]'::jsonb,$3)`,
			[]any{f.petOrderID, f.userID, "lab007_pet_" + f.petOrderID}},
	}
	for _, s := range seed {
		if _, err := pool.Exec(ctx, s.q, s.args...); err != nil {
			t.Fatalf("seed %q: %v", truncate(s.q), err)
		}
	}
	t.Cleanup(func() {
		cctx := context.WithoutCancel(ctx)
		clean := []string{
			`DELETE FROM doctor_notifications WHERE user_id=$1`,
			`DELETE FROM doctor_lab_interpretations WHERE user_id=$1`,
			`DELETE FROM doctor_lab_result_values WHERE user_id=$1`,
			`DELETE FROM doctor_lab_results WHERE user_id=$1`,
			`DELETE FROM doctor_pet_lab_results WHERE user_id=$1`,
			`DELETE FROM doctor_lab_order_tests WHERE user_id=$1`,
			`DELETE FROM doctor_lab_orders WHERE user_id=$1`,
			`DELETE FROM doctor_pet_lab_orders WHERE user_id=$1`,
			`DELETE FROM auth.users WHERE id=$1`,
		}
		for _, q := range clean {
			if _, err := pool.Exec(cctx, q, f.userID); err != nil {
				t.Logf("cleanup %q: %v", truncate(q), err)
			}
		}
	})
	return f
}

func count(t *testing.T, pool *pgxpool.Pool, q string, args ...any) int {
	t.Helper()
	var n int
	if err := pool.QueryRow(context.Background(), q, args...).Scan(&n); err != nil {
		t.Fatalf("count %q: %v", truncate(q), err)
	}
	return n
}

func sp(s string) *string { return &s }

func TestRecordLabResult_OrderedToResultedToReviewed(t *testing.T) {
	f := newLabFixture(t)
	ctx := context.Background()
	svc := &Service{repo: f.repo} // store-level service: only the repo-backed path is under test

	req := RecordLabResultRequest{
		Ref:     sp("LAB-777"),
		LabName: sp("City Lab"),
		Values: []LabResultValue{
			{TestName: sp("Haemoglobin"), Value: sp("9.8"), Unit: sp("g/dL"), RefRange: sp("12-16"), Flag: sp("LOW")},
			{TestName: sp("WBC"), Value: sp("6.1"), Flag: sp("normal")},
		},
	}
	res, err := svc.RecordLabResult(ctx, f.userID, f.orderID, "lab007_res_1", req)
	if err != nil {
		t.Fatalf("RecordLabResult: %v", err)
	}
	if res.Ref == nil || *res.Ref != "LAB-777" {
		t.Errorf("ref = %v, want LAB-777", res.Ref)
	}
	if len(res.Values) != 2 {
		t.Fatalf("values = %d, want both analytes stored (flag 'LOW' normalised)", len(res.Values))
	}
	if res.Reviewed {
		t.Error("fresh result must not be pre-reviewed")
	}
	if res.ReportedAt == nil {
		t.Error("reportedAt defaults to now when omitted")
	}
	// The patient snapshot carries over from the order.
	var pat struct {
		Name string `json:"name"`
	}
	_ = json.Unmarshal(res.Patient, &pat)
	if pat.Name != "Ada Emeka" {
		t.Errorf("patient = %s, want the order's snapshot", res.Patient)
	}
	// order → resulted
	o, err := f.repo.getLabOrder(ctx, f.userID, f.orderID)
	if err != nil || o.Status != "resulted" {
		t.Fatalf("order status = %q err=%v, want resulted", o.Status, err)
	}
	// notification posted once
	if n := count(t, f.pool,
		`SELECT count(*) FROM doctor_notifications WHERE user_id=$1 AND notif_type='new_lab_result'`,
		f.userID); n != 1 {
		t.Errorf("new_lab_result notifications = %d, want 1", n)
	}

	// Replay: same Idempotency-Key returns the same result, adds nothing.
	again, err := svc.RecordLabResult(ctx, f.userID, f.orderID, "lab007_res_1", req)
	if err != nil {
		t.Fatalf("replay: %v", err)
	}
	if again.ID != res.ID {
		t.Errorf("replay id = %s, want %s", again.ID, res.ID)
	}
	if n := count(t, f.pool, `SELECT count(*) FROM doctor_lab_results WHERE order_id=$1`, f.orderID); n != 1 {
		t.Errorf("result rows after replay = %d, want 1", n)
	}
	if n := count(t, f.pool, `SELECT count(*) FROM doctor_lab_result_values WHERE result_id=$1`, res.ID); n != 2 {
		t.Errorf("value rows after replay = %d, want 2", n)
	}
	if n := count(t, f.pool,
		`SELECT count(*) FROM doctor_notifications WHERE user_id=$1 AND notif_type='new_lab_result'`,
		f.userID); n != 1 {
		t.Errorf("notifications after replay = %d, want 1", n)
	}

	// Review closes the order.
	if _, err := svc.ReviewLabResult(ctx, f.userID, res.ID, "lab007_rev_1",
		ReviewLabResultRequest{Interpretation: sp("Iron-deficiency anaemia — supplement")}); err != nil {
		t.Fatalf("ReviewLabResult: %v", err)
	}
	o, err = f.repo.getLabOrder(ctx, f.userID, f.orderID)
	if err != nil || o.Status != "reviewed" {
		t.Fatalf("order status = %q err=%v, want reviewed", o.Status, err)
	}

	// Bad flag spelling is a 400-class sentinel, not a DB-error 500.
	if _, err := svc.RecordLabResult(ctx, f.userID, f.orderID, "lab007_res_bad",
		RecordLabResultRequest{Values: []LabResultValue{{Flag: sp("critical")}}}); !errors.Is(err, ErrInvalidLabFlag) {
		t.Errorf("bad flag err = %v, want ErrInvalidLabFlag", err)
	}
}

func TestRecordLabResult_ForeignUnknownCancelled(t *testing.T) {
	f := newLabFixture(t)
	ctx := context.Background()
	svc := &Service{repo: f.repo}
	// Foreign order folds to the same not-found a missing one returns.
	if _, err := svc.RecordLabResult(ctx, uuid.NewString(), f.orderID, "lab007_x", RecordLabResultRequest{}); !errors.Is(err, ErrNotFound) {
		t.Errorf("foreign = %v, want ErrNotFound", err)
	}
	if _, err := svc.RecordLabResult(ctx, f.userID, uuid.NewString(), "lab007_y", RecordLabResultRequest{}); !errors.Is(err, ErrNotFound) {
		t.Errorf("unknown = %v, want ErrNotFound", err)
	}
	// Cancelled refuses with its own conflict sentinel.
	if _, err := f.repo.CancelLabOrder(ctx, f.userID, f.orderID); err != nil {
		t.Fatalf("cancel setup: %v", err)
	}
	if _, err := svc.RecordLabResult(ctx, f.userID, f.orderID, "lab007_z", RecordLabResultRequest{}); !errors.Is(err, ErrLabOrderCancelled) {
		t.Errorf("cancelled = %v, want ErrLabOrderCancelled", err)
	}
	if n := count(t, f.pool, `SELECT count(*) FROM doctor_lab_results WHERE order_id=$1`, f.orderID); n != 0 {
		t.Errorf("result rows on cancelled order = %d, want 0", n)
	}
}

func TestRecordPetLabResult_Journey(t *testing.T) {
	f := newLabFixture(t)
	ctx := context.Background()
	svc := &Service{repo: f.repo}
	req := RecordPetLabResultRequest{
		Values:         json.RawMessage(`[{"test":"Parvo Ag","value":"positive"}]`),
		Interpretation: nil,
	}
	res, err := svc.RecordPetLabResult(ctx, f.userID, f.petOrderID, "lab007_petres_1", req)
	if err != nil {
		t.Fatalf("RecordPetLabResult: %v", err)
	}
	if res.OrderID == nil || *res.OrderID != f.petOrderID {
		t.Errorf("orderId = %v, want %s", res.OrderID, f.petOrderID)
	}
	// jsonb re-spaces on storage ("test": "x"), so compare parsed, not byte-exact.
	var vals []map[string]string
	if err := json.Unmarshal(res.Values, &vals); err != nil || len(vals) != 1 || vals[0]["test"] != "Parvo Ag" {
		t.Errorf("values = %s err=%v, want the reported array round-tripped", res.Values, err)
	}
	o, err := f.repo.getPetLabOrderByID(ctx, f.userID, f.petOrderID)
	if err != nil || o.Status != "resulted" {
		t.Fatalf("pet order status = %q err=%v, want resulted", o.Status, err)
	}
	// Replay is a no-op.
	again, err := svc.RecordPetLabResult(ctx, f.userID, f.petOrderID, "lab007_petres_1", req)
	if err != nil || again.ID != res.ID {
		t.Fatalf("replay = %v err=%v, want same result %s", again, err, res.ID)
	}
	// Review closes it.
	if _, err := svc.ReviewPetLabResult(ctx, f.userID, res.ID, "lab007_petrev"); err != nil {
		t.Fatalf("ReviewPetLabResult: %v", err)
	}
	// Give the best-effort close a moment-free deterministic hook: re-review
	// (replay path) re-applies the guarded flip.
	if _, err := svc.ReviewPetLabResult(ctx, f.userID, res.ID, "lab007_petrev2"); err != nil {
		t.Fatalf("re-review: %v", err)
	}
	o, err = f.repo.getPetLabOrderByID(ctx, f.userID, f.petOrderID)
	if err != nil || o.Status != "reviewed" {
		t.Fatalf("pet order status = %q err=%v, want reviewed", o.Status, err)
	}
}
