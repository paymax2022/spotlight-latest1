// Registry tasks — the owner ↔ CAC-transactionRef binding.
//
// The widened CAC surface is transaction-based: the provider hands back a transactionRef at
// the first write and every later step (partners, shares, affiliates, PSC, stamp duty,
// submit, documents) is keyed by it. Two consequences drive this file:
//
//  1. IDOR. A bare ref in a request body would let any member read any other member's
//     in-flight application — which holds BVNs, dates of birth, addresses and director
//     lists. So every ref-keyed call resolves through ownedTask first, and a task that is
//     not yours is reported EXACTLY as a task that does not exist (ErrNotFound, not
//     ErrForbidden): the API must not be an oracle for "does this id belong to someone".
//
//  2. Idempotency. The row carries the fee snapshot and the Idempotency-Key it posted
//     under, so a retried "submit" converges on the one application and the one charge.
package business

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"spotlight/backend/go-common/dbutil"
)

// RegistryTask is one CAC application or paid document request.
type RegistryTask struct {
	ID              string         `json:"id"`
	UserID          string         `json:"userId"`
	Engine          string         `json:"engine"`
	Service         string         `json:"serviceKey"`
	Status          string         `json:"status"`
	Ref             string         `json:"providerRef,omitempty"`
	Subject         string         `json:"subject,omitempty"`
	Payload         map[string]any `json:"payload"`
	PriceKobo       int64          `json:"priceKobo"`
	PlatformFeeKobo int64          `json:"platformFeeKobo"`
	FeeLedgerRef    string         `json:"feeLedgerRef,omitempty"`
	LastError       string         `json:"lastError,omitempty"`
	CreatedAt       time.Time      `json:"createdAt"`
	UpdatedAt       time.Time      `json:"updatedAt"`
}

// Paid reports whether the merchant has already been charged for this task. This, not the
// price columns, is the authority: a task can carry a resolved price and still be unpaid.
func (t *RegistryTask) Paid() bool { return t != nil && t.FeeLedgerRef != "" }

// Task engine names, matching the CHECK on business_registry_tasks.engine.
const (
	EngineBN     = "bn"
	EngineLLC    = "llc"
	EngineAnnual = "annual_returns"
	EngineVRC    = "vrc"
	EngineLookup = "lookup"
)

// Task statuses, matching the same CHECK. 'awaiting_query' is the CAC "queried" state — the
// application needs an answer on specific fields before it can be resubmitted.
const (
	TaskDraft         = "draft"
	TaskInProgress    = "in_progress"
	TaskAwaitingQuery = "awaiting_query"
	TaskPaid          = "paid"
	TaskSubmitted     = "submitted"
	TaskApproved      = "approved"
	TaskDelivered     = "delivered"
	TaskRejected      = "rejected"
	TaskFailed        = "failed"
	TaskCancelled     = "cancelled"
)

const taskCols = `id, user_id, engine, service_key, status, COALESCE(provider_ref,''),
	COALESCE(subject,''), payload, price_kobo, platform_fee_kobo,
	COALESCE(fee_ledger_ref,''), last_error, created_at, updated_at`

func scanTask(row pgx.Row) (*RegistryTask, error) {
	var t RegistryTask
	var raw []byte
	err := row.Scan(&t.ID, &t.UserID, &t.Engine, &t.Service, &t.Status, &t.Ref, &t.Subject,
		&raw, &t.PriceKobo, &t.PlatformFeeKobo, &t.FeeLedgerRef, &t.LastError, &t.CreatedAt, &t.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	t.Payload = map[string]any{}
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &t.Payload)
	}
	return &t, nil
}

// CreateTask opens a task for a member. serviceKey is the price row that will gate its
// payment; engine selects the CAC plane.
func (r *Repository) CreateTask(ctx context.Context, userID, engine, serviceKey string, payload map[string]any) (*RegistryTask, error) {
	if payload == nil {
		payload = map[string]any{}
	}
	raw, _ := json.Marshal(payload)
	const q = `
		INSERT INTO public.business_registry_tasks (user_id, engine, service_key, status, payload)
		VALUES ($1,$2,$3,$4,$5)
		RETURNING ` + taskCols
	return scanTask(r.db.QueryRow(ctx, q, userID, engine, serviceKey, TaskDraft, raw))
}

// GetTask loads a task scoped to its owner. The user_id predicate is in the query, not in a
// comparison afterwards, so a foreign id and a missing id produce the identical
// ErrNotFound/404 path with no timing or message difference.
func (r *Repository) GetTask(ctx context.Context, userID, id string) (*RegistryTask, error) {
	// UUID-shape gate, same as GetProfile: a malformed id can never resolve, and letting
	// Postgres raise 22P02 would surface as a 500 through every task route.
	if _, err := uuid.Parse(id); err != nil {
		return nil, ErrNotFound
	}
	return scanTask(r.db.QueryRow(ctx,
		`SELECT `+taskCols+` FROM public.business_registry_tasks WHERE id = $1 AND user_id = $2`, id, userID))
}

// FindTaskByRef resolves the task that owns a CAC transactionRef — the path a webhook or a
// resumed flow takes back to its member. Deliberately NOT scoped by user: the caller is
// internal, and the ref is the only handle CAC gives back.
func (r *Repository) FindTaskByRef(ctx context.Context, engine, ref string) (*RegistryTask, error) {
	if strings.TrimSpace(ref) == "" {
		return nil, ErrNotFound
	}
	return scanTask(r.db.QueryRow(ctx,
		`SELECT `+taskCols+` FROM public.business_registry_tasks WHERE engine = $1 AND provider_ref = $2
		 ORDER BY created_at DESC LIMIT 1`, engine, strings.TrimSpace(ref)))
}

// FindTaskByFeeRef resolves the task a previous charge already created.
//
// This is what makes a retried purchase converge instead of double-charging: the fee
// reference is derived from the caller's Idempotency-Key, not from a task id the client has
// to remember, so the replay finds its own row by the same handle the ledger used. Owner-
// scoped like every other read — a foreign fee ref must read as "not found".
func (r *Repository) FindTaskByFeeRef(ctx context.Context, userID, feeRef string) (*RegistryTask, error) {
	if strings.TrimSpace(feeRef) == "" {
		return nil, ErrNotFound
	}
	return scanTask(r.db.QueryRow(ctx,
		`SELECT `+taskCols+` FROM public.business_registry_tasks
		 WHERE user_id = $1 AND fee_ledger_ref = $2 ORDER BY created_at DESC LIMIT 1`,
		userID, strings.TrimSpace(feeRef)))
}

// ListTasks is the member's own application history.
func (r *Repository) ListTasks(ctx context.Context, userID string, limit int) ([]RegistryTask, error) {
	if limit <= 0 || limit > 100 {
		limit = 25
	}
	rows, err := r.db.Query(ctx,
		`SELECT `+taskCols+` FROM public.business_registry_tasks WHERE user_id = $1
		 ORDER BY created_at DESC LIMIT $2`, userID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []RegistryTask
	for rows.Next() {
		t, err := scanTask(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *t)
	}
	return out, rows.Err()
}

// taskPatch is one guarded update. Event is a short audit label ('bn.submitted'), and the
// WHERE carries user_id for the same reason reads do: an update must never be able to touch
// a row the caller cannot see.
type taskPatch struct {
	Status      string
	Ref         string
	Subject     string
	LastError   string
	PriceKobo   int64
	PlatformFee int64
	FeeRef      string
	// MergePayload keys are set individually (|| on the jsonb), leaving the rest of the
	// draft intact — a step that reports one field must not erase the others.
	MergePayload map[string]any
}

func (r *Repository) PatchTask(ctx context.Context, userID, id string, p taskPatch) (*RegistryTask, error) {
	sets := []string{"updated_at = now()"}
	args := []any{id, userID}
	add := func(col, val string) {
		args = append(args, val)
		sets = append(sets, col+" = $"+strconv.Itoa(len(args)))
	}
	if p.Status != "" {
		add("status", p.Status)
	}
	if p.Ref != "" {
		add("provider_ref", p.Ref)
	}
	if p.Subject != "" {
		add("subject", p.Subject)
	}
	if p.LastError != "" {
		add("last_error", p.LastError)
	}
	if p.PriceKobo > 0 {
		args = append(args, p.PriceKobo)
		sets = append(sets, "price_kobo = $"+strconv.Itoa(len(args)))
	}
	if p.PlatformFee > 0 {
		args = append(args, p.PlatformFee)
		sets = append(sets, "platform_fee_kobo = $"+strconv.Itoa(len(args)))
	}
	if p.FeeRef != "" {
		add("fee_ledger_ref", p.FeeRef)
	}
	if len(p.MergePayload) > 0 {
		raw, _ := json.Marshal(p.MergePayload)
		args = append(args, raw)
		sets = append(sets, "payload = COALESCE(payload,'{}'::jsonb) || $"+strconv.Itoa(len(args))+"::jsonb")
	}
	q := `UPDATE public.business_registry_tasks SET ` + strings.Join(sets, ", ") +
		` WHERE id = $1 AND user_id = $2 RETURNING ` + taskCols
	t, err := scanTask(r.db.QueryRow(ctx, q, args...))
	if errors.Is(err, ErrNotFound) {
		// Either the row is gone or it belongs to someone else — indistinguishable, by design.
		return nil, ErrNotFound
	}
	if err != nil && dbutil.IsUniqueViolation(err) {
		// The provider_ref is already claimed by another task: a retried submit that came
		// back with a ref someone else owns must not steal it.
		return nil, ErrDuplicate
	}
	return t, err
}
