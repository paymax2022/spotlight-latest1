package healthlab

import (
	"context"
	"errors"
	"fmt"
	"log"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"spotlight/backend/go-common/cryptox"
	"spotlight/backend/internal/calls"
	"spotlight/backend/internal/escrow"
	"spotlight/backend/internal/finance/ledger"
)

// Auditor — minimal immutable-audit slice (HL-12). nil is safe.
type Auditor interface {
	LogAction(actorUserID, targetUserID, action, module, resourceType, resourceID string, oldValues, newValues map[string]any, ipAddress, userAgent, severity string)
}

// EscrowHolder is the funds-hold rail (HL-9). Satisfied by internal/escrow.Service.
// Hold debits the payer into the shared escrow account on CREATED; Release credits
// the lab payee on RELEASED; Refund returns funds on CANCELLED. All three are
// idempotent on idemKey (escrow enforces replay-safety internally).
type EscrowHolder interface {
	Hold(ctx context.Context, payerID, reference, moduleType, idemKey string, amountKobo int64) (HoldRef, error)
	Release(ctx context.Context, escrowID, payeeID string) error
	Refund(ctx context.Context, escrowID string) error
	// RefundIf is Refund plus an in-transaction guard run under the hold's
	// FOR UPDATE lock — compensation paths use it to re-prove the hold is
	// still unbound before any money moves back (see failAfterHold).
	RefundIf(ctx context.Context, escrowID string, guard func(context.Context, pgx.Tx) error) error
}

// HoldRef is the minimal projection of an escrow hold the order needs.
type HoldRef interface {
	HoldID() string
}

// Dispatcher is the transport last-mile rail (REUSE internal/transport). A
// phlebotomist dispatch (home collection) and the results courier are dispatch
// jobs on this existing rail — we never rebuild routing. CreateDelivery returns an
// opaque delivery reference tracked by the transport module.
type Dispatcher interface {
	CreateDelivery(ctx context.Context, senderID, reference, idemKey string) (string, error)
}

// ProviderGate checks HL-2: only a verified (APPROVED) MLSCN lab may list a
// catalog and transact. Staff-scoped actions (collect / results / custody)
// currently resolve through isLabStaff → the lab's verified OWNER — the
// single-identity capability model carries no staff↔lab affiliation, so the
// scientist/phlebotomist checks below are reserved for the affiliation model
// and the production adapter already delegates them to the owner answer.
// Satisfied by a thin adapter over health/providers (health_providers +
// capability roles).
type ProviderGate interface {
	// IsApprovedLab reports whether the provider is an APPROVED MLSCN lab (HL-2).
	IsApprovedLab(ctx context.Context, providerID string) (bool, error)
	// VerifiedLabOwner reports whether userID owns the given lab provider AND it is
	// APPROVED (catalog governance authZ).
	VerifiedLabOwner(ctx context.Context, userID, providerID string) (bool, error)
	// IsVerifiedScientist reports whether userID is verified scientist staff OF
	// the lab (HL-7 sign-off authority; HL-2). Since ADR-PR641 the affiliation
	// itself is read from lab_staff inside the service (isLabAffiliated); this
	// seam retains the provider-scoped contract for adapters.
	IsVerifiedScientist(ctx context.Context, userID, providerID string) (bool, error)
	// IsVerifiedPhlebotomist reports whether userID is verified phlebotomist
	// staff OF the lab (home-collection authority; HL-2). Same ADR-PR641 note:
	// the affiliation is read from lab_staff inside the service.
	IsVerifiedPhlebotomist(ctx context.Context, userID, providerID string) (bool, error)
}

// PayoutGate checks HL-10: provider payouts require the correct KYC tier. nil is
// treated as "not gated" only in non-payout paths; result release calls it.
type PayoutGate interface {
	PayoutEligible(ctx context.Context, ownerUserID string) (bool, error)
}

// Notifier is the HL-7 human-escalation channel. On a critical/abnormal result the
// service notifies the patient AND the ordering clinician — never a silent in-app
// flag. Satisfied by an adapter over the notifications service; nil is safe but
// escalation is then recorded only via audit + the escalated state.
type Notifier interface {
	NotifyCriticalResult(ctx context.Context, patientID, orderID string, status string) error
}

// RecordsVault is the NDPA records vault (REUSE health/records, HL-8). Result
// release writes the authoritative result into the patient's vault as a record +
// signed-URL document; reads are consent-gated and access-logged there. Create
// returns the new record id which is pinned onto the order.
type RecordsVault interface {
	Create(ctx context.Context, ownerID, createdBy, subjectType, recordType, title, body string, petRef *string) (string, error)
}

// Service is the LabOrder + catalog + sample/custody + result engine.
type Service struct {
	db         *pgxpool.Pool
	escrow     EscrowHolder
	dispatch   Dispatcher
	prov       ProviderGate
	payout     PayoutGate
	notify     Notifier
	vault      RecordsVault
	audit      Auditor
	commission CommissionRecorder // optional; nil ⇒ realized-profit recording is a no-op
	consent    ConsentGate        // optional; nil ⇒ result sharing is unavailable (503)
	vaultRead  VaultReader        // optional; nil ⇒ signed report URLs are unavailable (503)
	earn       EarningsReader     // optional; nil ⇒ earnings are unavailable (503)
	crypto     CryptoPayer        // optional; nil ⇒ crypto payment is unavailable (503)
	callRail   *calls.Service     // optional LiveKit call rail (WithCalls); nil ⇒ calls 503
}

func NewService(db *pgxpool.Pool, escrow EscrowHolder, dispatch Dispatcher, prov ProviderGate, payout PayoutGate, notify Notifier, vault RecordsVault, audit Auditor) *Service {
	return &Service{db: db, escrow: escrow, dispatch: dispatch, prov: prov, payout: payout, notify: notify, vault: vault, audit: audit}
}

// CommissionRecorder is the nil-safe seam into the central Commission & Profit
// module (§ profit registry). app-wiring injects a thin adapter over the finance
// commission service; when the commission feature is off (or no recorder is wired)
// the field is nil and recording is a silent no-op. Modeled as a LOCAL interface so
// lab never imports the commission package at compile time (mirrors the
// transport/doctor seams) — the adapter, which lives in app-wiring, discards the
// returned earning row and surfaces only the error.
// This records realized profit ONLY; it never moves money. The lab module's own
// money movements (the escrow HELD→RELEASE of the patient payment to the lab) are
// unchanged, and the injected recorder is deliberately constructed WITHOUT a ledger
// so RecordFor never re-posts to the ledger (no double count of the commission
// revenue account) — it appends the immutable earning row used by profit reports.
type CommissionRecorder interface {
	RecordFor(ctx context.Context, category, service, subtype string, grossKobo int64,
		sourceModule, sourceRef string, userID *string, idempotencyKey string) error
}

// SetCommissionRecorder injects the central profit-recording seam (app-wiring,
// post-construction). Nil is accepted and disables recording.
func (s *Service) SetCommissionRecorder(cr CommissionRecorder) { s.commission = cr }

// recordCommissionSafe records realized Spotlight profit for a released lab order.
// It is best-effort and MUST NEVER affect the caller's outcome: a nil recorder is a
// no-op, and any error is logged and swallowed so a profit-registry failure can
// never fail or reverse the result release / payout. The recorded breakdown is
// resolved server-side from the central rate card; the source ref (the order id)
// doubles as the idempotency key so retries and reconciliation sweeps never
// double-count.
func (s *Service) recordCommissionSafe(ctx context.Context, category, service, subtype string, grossKobo int64,
	sourceRef string, userID *string) {
	if s.commission == nil || grossKobo <= 0 {
		return
	}
	if err := s.commission.RecordFor(ctx, category, service, subtype, grossKobo,
		"health.lab", sourceRef, userID, sourceRef); err != nil {
		log.Printf("[health.lab] commission record (source=%s gross=%d) failed, continuing: %v", sourceRef, grossKobo, err)
	}
}

// UpsertTest writes a catalog test. HL-2: only the verified lab owner may list
// tests for that lab. Prep instructions + TAT are surfaced to the patient.
func (s *Service) UpsertTest(ctx context.Context, ownerID string, t Test) (*Test, error) {
	if ownerID == "" {
		return nil, errors.New("lab: unauthenticated")
	}
	if s.prov != nil {
		ok, err := s.prov.VerifiedLabOwner(ctx, ownerID, t.LabProviderID)
		if err != nil {
			return nil, err
		}
		if !ok {
			return nil, errors.New("lab: not a verified lab owner (HL-2)")
		}
	}
	if strings.TrimSpace(t.Name) == "" {
		return nil, errors.New("lab: test name required")
	}
	if t.PriceKobo <= 0 {
		return nil, errors.New("lab: price must be positive kobo")
	}
	if t.TATHours < 0 {
		return nil, errors.New("lab: tat_hours must be non-negative")
	}
	if t.ID == "" {
		t.ID = uuid.New().String()
	}
	if strings.TrimSpace(t.Category) == "" {
		t.Category = "wellness"
	}
	const q = `
		INSERT INTO lab_tests
			(id, lab_provider_id, code, name, specimen, prep_instructions, tat_hours, ref_range, price_kobo, active,
			 category, description, home_collection, fasting_required)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
		ON CONFLICT (id) DO UPDATE SET
			code=$3, name=$4, specimen=$5, prep_instructions=$6, tat_hours=$7, ref_range=$8,
			price_kobo=$9, active=$10, category=$11, description=$12, home_collection=$13,
			fasting_required=$14, updated_at=now()`
	if _, err := s.db.Exec(ctx, q, t.ID, t.LabProviderID, t.Code, t.Name, t.Specimen,
		t.PrepInstructions, t.TATHours, t.RefRange, t.PriceKobo, t.Active,
		t.Category, t.Description, t.HomeCollection, t.FastingRequired); err != nil {
		return nil, fmt.Errorf("lab: upsert test: %w", err)
	}
	s.audited(ownerID, "", "health.lab.test.upsert", t.ID, nil,
		map[string]any{"name": t.Name, "price_kobo": t.PriceKobo, "tat_hours": t.TATHours})
	return &t, nil
}

// ListTests returns the active catalog (tests + packages) for a lab. The catalog
// read is a plain active filter; prep instructions + TAT are surfaced.
func (s *Service) ListTests(ctx context.Context, labProviderID string) ([]Test, error) {
	const base = `
		SELECT ` + testColumns + `
		FROM lab_tests WHERE active = true`
	q := base + labFilter(labProviderID) + ` ORDER BY name ASC LIMIT 200`
	var rows pgx.Rows
	var err error
	if labProviderID != "" {
		rows, err = s.db.Query(ctx, q, labProviderID)
	} else {
		rows, err = s.db.Query(ctx, q)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Test
	for rows.Next() {
		t, err := scanTest(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, nil
}

// ListPackages returns the active bundle catalog (HEALTH-BUILD §6). Mirrors
// ListTests exactly — a package is priced/booked the same way a single test
// is, just with test_ids attached — this is the one catalog read the mobile
// Lab Home Screen calls that never had a backend route at all.
func (s *Service) ListPackages(ctx context.Context, labProviderID string) ([]Package, error) {
	const base = `
		SELECT id, lab_provider_id, name, description, prep_instructions, tat_hours, price_kobo, test_ids, active, created_at
		FROM lab_packages WHERE active = true`
	q := base + labFilter(labProviderID) + ` ORDER BY name ASC LIMIT 200`
	var rows pgx.Rows
	var err error
	if labProviderID != "" {
		rows, err = s.db.Query(ctx, q, labProviderID)
	} else {
		rows, err = s.db.Query(ctx, q)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Package
	for rows.Next() {
		var p Package
		if err := rows.Scan(&p.ID, &p.LabProviderID, &p.Name, &p.Description, &p.PrepInstructions,
			&p.TATHours, &p.PriceKobo, &p.TestIDs, &p.Active, &p.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, nil
}

// ListOrdersForPatient returns the caller's own LabOrders, most recent first —
// the read the Lab Home Screen's "active order" card and an order-history
// screen need. Scoped by WHERE patient_id = $1 rather than an object-level
// check per row: there is nothing to authorize beyond "these are yours."
// Each order's lines are attached the same way Get() does for a single order.
func (s *Service) ListOrdersForPatient(ctx context.Context, patientID string) ([]Order, error) {
	const q = `
		SELECT id, patient_id, lab_provider_id, state, collection_method, total_kobo,
		       escrow_id, delivery_ref, result_record_id, cancel_reason, idempotency_key, created_at
		FROM lab_orders WHERE patient_id = $1
		ORDER BY created_at DESC LIMIT 200`
	rows, err := s.db.Query(ctx, q, patientID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	// Non-nil so the handler serialises [] rather than null for a patient with
	// no orders yet — the exact shape mismatch that crashed getTests().
	out := []Order{}
	for rows.Next() {
		var o Order
		var state, method string
		if err := rows.Scan(&o.ID, &o.PatientID, &o.LabProviderID, &state, &method, &o.TotalKobo,
			&o.EscrowID, &o.DeliveryRef, &o.ResultRecordID, &o.CancelReason, &o.IdempotencyKey, &o.CreatedAt); err != nil {
			return nil, err
		}
		o.State = OrderState(state)
		o.CollectionMethod = CollectionMethod(method)
		out = append(out, o)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for i := range out {
		lines, err := s.loadLines(ctx, out[i].ID)
		if err != nil {
			return nil, err
		}
		out[i].Lines = lines
	}
	ptrs := make([]*Order, len(out))
	for i := range out {
		ptrs[i] = &out[i]
	}
	s.decorateOrders(ctx, ptrs)
	return out, nil
}

func labFilter(id string) string {
	if id == "" {
		return ""
	}
	return " AND lab_provider_id = $1"
}

// CreateOrderInput is the validated order-creation payload.
type CreateOrderInput struct {
	LabProviderID    string
	CollectionMethod CollectionMethod
	IdempotencyKey   string
	TestIDs          []string
	PackageIDs       []string
	// ExpectedTotalKobo, when set, is the total the patient confirmed. If the
	// server's price differs the order is refused with ErrQuoteChanged BEFORE any
	// money moves, so a price edit between quote and order can never overcharge.
	ExpectedTotalKobo *int64
	// Home-collection details the patient chose. Required for HOME (the
	// phlebotomist needs somewhere to go); ignored for WALK_IN.
	CollectionAddress string
	CollectionLat     *float64
	CollectionLng     *float64
	ScheduledFor      *time.Time
}

// CreateOrder builds a LabOrder and HELDs the patient payment on the escrow rail
// (HL-9). The total is computed server-side from current catalog prices in kobo
// (never trusts the client). The whole operation is replay-safe on the idempotency
// key (escrow.Hold dedups the money leg, the order row carries a UNIQUE
// idempotency_key).
func (s *Service) CreateOrder(ctx context.Context, patientID string, in CreateOrderInput) (*Order, error) {
	if patientID == "" {
		return nil, errors.New("lab: unauthenticated")
	}
	if in.IdempotencyKey == "" {
		return nil, errors.New("lab: idempotency key required (HL-9)")
	}
	if len(in.TestIDs)+len(in.PackageIDs) == 0 {
		return nil, ErrEmptyOrder
	}
	if in.CollectionMethod != CollectHome && in.CollectionMethod != CollectWalkIn {
		return nil, errors.New("lab: collection_method must be HOME or WALK_IN")
	}
	if err := validateCollectionDetails(&in); err != nil {
		return nil, err
	}
	// Replay: return the existing order for this idempotency key — but only when
	// it belongs to THIS patient. Keys are client-chosen: resolving one to
	// whichever order happens to hold it would hand a caller a stranger's order
	// (escrow id, totals, state) by replaying their key.
	if existing, err := s.getByIdem(ctx, patientID, in.IdempotencyKey); err == nil && existing != nil {
		return existing, nil
	}
	// Fail closed on a foreign key BEFORE the money leg: escrow.Hold dedups on
	// the bare key and would attach the other patient's hold to this attempt.
	if taken, err := s.idemTakenByOther(ctx, patientID, in.IdempotencyKey); err != nil {
		return nil, err
	} else if taken {
		return nil, ErrIdemConflict
	}
	// HL-2: order only against a live, verified MLSCN lab.
	if s.prov != nil {
		ok, err := s.prov.IsApprovedLab(ctx, in.LabProviderID)
		if err != nil {
			return nil, err
		}
		if !ok {
			return nil, errors.New("lab: supplier is not an approved MLSCN lab (HL-2)")
		}
	}

	// ONE pricing function for the held amount and the quote shown to the patient.
	// The client supplies ids only; tests, packages and the home fee are priced
	// from the catalog and the lab's profile here (kobo integers, overflow-guarded).
	quote, err := s.QuoteOrder(ctx, in)
	if err != nil {
		return nil, err
	}
	if in.ExpectedTotalKobo != nil && *in.ExpectedTotalKobo != quote.TotalKobo {
		return nil, &QuoteChangedError{Quote: quote}
	}
	lines, total := quote.Lines, quote.TotalKobo

	orderID := uuid.New().String()
	ref := "lab:" + orderID

	// HL-9: HELD on CREATED. The escrow debit posts the balanced ledger leg and
	// fails closed on insufficient funds before any order row is written.
	hold, err := s.escrow.Hold(ctx, patientID, ref, "health.lab", in.IdempotencyKey, total)
	if err != nil {
		// ledger.ErrDuplicate from adoption = this key is durably claimed by
		// a different claim — caller-facing, the same ErrIdemConflict the
		// foreign-key check returns.
		if errors.Is(err, ledger.ErrDuplicate) {
			return nil, ErrIdemConflict
		}
		return nil, fmt.Errorf("lab: hold payment: %w", err)
	}
	escrowID := hold.HoldID()

	// failAfterHold refunds the just-placed hold before returning an error —
	// without a compensating refund a failure here would strand the patient's
	// money in escrow with no order row to ever resolve it. The refund is gated
	// on the hold being this payer's AND UNBOUND: escrow.Hold dedups on the
	// bare idempotency key, so escrowID can name a hold this attempt did not
	// create — a foreign replay's hold, or the SAME payer's live hold under a
	// concurrent same-key create (the loser's insert dies on
	// UNIQUE(idempotency_key) only AFTER the winner commits). Refunding a bound
	// hold would unwind a live order's payment out from under it.
	// The bound-ness probe runs INSIDE RefundIf's resolution transaction under
	// the same FOR UPDATE lock the binding transaction below takes on
	// escrow_holds — the pool-side EXISTS-probe + bare-Refund pair this replaces
	// was a TOCTOU: the probe could pass while the winner's binding was still
	// uncommitted, and the unguarded refund would then slip in after the
	// winner's insert committed. ErrHoldBound ⇒ a winner exists ⇒ the same
	// uniform ErrIdemConflict the foreign-key check returns.
	failAfterHold := func(err error) (*Order, error) {
		if rerr := s.escrow.RefundIf(ctx, escrowID, s.unboundHoldGuard(escrowID, patientID)); rerr != nil {
			if errors.Is(rerr, escrow.ErrHoldBound) {
				return nil, ErrIdemConflict
			}
			return nil, fmt.Errorf("%w (refund also failed: %w)", err, rerr)
		}
		return nil, err
	}

	// The tx body runs in a closure so the deferred Rollback has released the
	// escrow_holds FOR UPDATE lock BEFORE failAfterHold's RefundIf tries to
	// take it — calling the compensation while this tx still holds the lock
	// would deadlock the loser against itself.
	o, txErr := func() (*Order, error) {
		tx, err := s.db.Begin(ctx)
		if err != nil {
			return nil, fmt.Errorf("lab: begin: %w", err)
		}
		defer func() { _ = tx.Rollback(ctx) }()

		// F1 binding half: serialize the domain-row binding against escrow
		// resolution on the hold row's lock — identical to the pharmacy path.
		if err := s.lockEscrowForBinding(ctx, tx, escrowID); err != nil {
			return nil, err
		}
		const insOrder = `
			INSERT INTO lab_orders
				(id, patient_id, lab_provider_id, state, collection_method, total_kobo, escrow_id, idempotency_key,
				 collection_address, collection_lat, collection_lng, scheduled_for, home_fee_kobo)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`
		if _, err := tx.Exec(ctx, insOrder, orderID, patientID, in.LabProviderID,
			string(StateCreated), string(in.CollectionMethod), total, escrowID, in.IdempotencyKey,
			in.CollectionAddress, in.CollectionLat, in.CollectionLng, in.ScheduledFor, quote.HomeFeeKobo); err != nil {
			return nil, fmt.Errorf("lab: insert order: %w", err)
		}
		const insLine = `
			INSERT INTO lab_order_lines (id, order_id, test_id, test_name, unit_price_kobo, package_id)
			VALUES ($1,$2,$3,$4,$5,$6)`
		for i := range lines {
			lines[i].OrderID = orderID
			if _, err := tx.Exec(ctx, insLine, lines[i].ID, orderID, lines[i].TestID, lines[i].TestName, lines[i].UnitPriceKobo, lines[i].PackageID); err != nil {
				return nil, fmt.Errorf("lab: insert line: %w", err)
			}
		}
		if err := tx.Commit(ctx); err != nil {
			return nil, fmt.Errorf("lab: commit order: %w", err)
		}
		return &Order{
			ID: orderID, PatientID: patientID, LabProviderID: in.LabProviderID,
			State: StateCreated, CollectionMethod: in.CollectionMethod, TotalKobo: total, HomeFeeKobo: quote.HomeFeeKobo,
			EscrowID: &escrowID, IdempotencyKey: in.IdempotencyKey, Lines: lines, CreatedAt: time.Now(),
		}, nil
	}()
	if txErr != nil {
		return failAfterHold(txErr)
	}
	s.audited(patientID, "", "health.lab.order.create", orderID, nil,
		map[string]any{"state": string(StateCreated), "total_kobo": total, "home_fee_kobo": quote.HomeFeeKobo, "escrow_id": escrowID,
			"collection_method": string(in.CollectionMethod)})
	return o, nil
}

// lockEscrowForBinding is the BINDING half of the hold-bind / resolution-race
// fix: inside the transaction that writes the bound lab_orders row it locks
// the escrow_holds row FOR UPDATE and requires it to still be HELD. The
// loser's RefundIf compensation takes the SAME row lock before probing
// bound-ness, so binding and resolution are fully serialized — identical
// mechanics to healthpharmacy.lockEscrowForBinding (escrow_id has no FK, so
// nothing else orders the two paths).
func (s *Service) lockEscrowForBinding(ctx context.Context, tx pgx.Tx, escrowID string) error {
	var state string
	if err := tx.QueryRow(ctx,
		`SELECT state FROM escrow_holds WHERE id=$1 FOR UPDATE`, escrowID).Scan(&state); err != nil {
		return fmt.Errorf("lab: lock escrow hold for binding: %w", err)
	}
	if state != string(escrow.StateHeld) {
		return fmt.Errorf("lab: escrow hold is %s, not HELD — refusing to bind an order", state)
	}
	return nil
}

// unboundHoldGuard is the RESOLUTION half: the RefundIf guard, run under the
// refund tx's FOR UPDATE hold lock after the FSM check — re-proves payer
// ownership AND that no committed lab_orders row is bound, vetoing with
// escrow.ErrHoldBound (folded into ErrIdemConflict by failAfterHold).
func (s *Service) unboundHoldGuard(escrowID, payerID string) func(context.Context, pgx.Tx) error {
	return func(ctx context.Context, tx pgx.Tx) error {
		var free bool
		if err := tx.QueryRow(ctx,
			`SELECT EXISTS(
				SELECT 1 FROM escrow_holds h
				WHERE h.id=$1 AND h.payer_id=$2
				  AND NOT EXISTS (SELECT 1 FROM lab_orders o WHERE o.escrow_id = h.id))`,
			escrowID, payerID).Scan(&free); err != nil {
			return fmt.Errorf("lab: bound-hold guard: %w", err)
		}
		if !free {
			return escrow.ErrHoldBound
		}
		return nil
	}
}

// isLabOwner reports whether actorID owns the order's lab: the provider-gate
// answer when the gate is wired (VerifiedLabOwner = owner AND APPROVED), else
// the provider row's owner_user_id as a fail-closed fallback — an unwired gate
// must not silently open provider-side writes to any caller.
func (s *Service) isLabOwner(ctx context.Context, actorID, providerID string) (bool, error) {
	if actorID == "" {
		return false, nil
	}
	if s.prov != nil {
		return s.prov.VerifiedLabOwner(ctx, actorID, providerID)
	}
	owner, err := s.labOwner(ctx, providerID)
	if err != nil {
		return false, err
	}
	return actorID == owner, nil
}

// isLabStaff reports whether actorID may act as staff on this lab's orders:
// the lab's verified owner, or an ACTIVE lab_staff affiliation of ANY role
// (ADR-PR641). Custody-facing actions — collect, handover, breach — use this
// gate: both roles move a sample through the chain of custody legitimately.
// Fail-closed when the provider gate is unwired (owner-row fallback via
// isLabOwner) and when no affiliation store is available.
func (s *Service) isLabStaff(ctx context.Context, actorID, providerID string) (bool, error) {
	return s.isLabAffiliated(ctx, actorID, providerID, "")
}

// isLabScientist reports whether actorID may perform this lab's bench work and
// result sign-off (HL-1/HL-7): the verified owner, or an ACTIVE 'scientist'
// affiliation. A phlebotomist affiliation covers collection and custody, never
// result entry, validation, release, or amendment.
func (s *Service) isLabScientist(ctx context.Context, actorID, providerID string) (bool, error) {
	return s.isLabAffiliated(ctx, actorID, providerID, labRoleScientist)
}

// labStaffRole is a lab_staff affiliation role (ADR-PR641): 'scientist' runs
// the bench and signs results off; 'phlebotomist' collects and carries samples.
type labStaffRole = string

const (
	labRoleScientist    labStaffRole = "scientist"
	labRolePhlebotomist labStaffRole = "phlebotomist"
)

// isLabAffiliated is the staff↔lab affiliation gate (ADR-PR641): verified
// owner of THIS lab, or an ACTIVE lab_staff row for (provider, actor) —
// optionally narrowed to one role. The affiliation row is the ONLY non-owner
// path: the single-identity capability model (a lab_scientist/phlebotomist
// health_providers row) names no employing lab, so a bare capability answer
// must never authorize anyone. Fail-closed: empty actor denies via isLabOwner,
// an unwired store (nil db) denies, and a lookup error propagates rather than
// granting.
func (s *Service) isLabAffiliated(ctx context.Context, actorID, providerID, role string) (bool, error) {
	if ok, err := s.isLabOwner(ctx, actorID, providerID); err != nil {
		return false, err
	} else if ok {
		return true, nil
	}
	if s.db == nil {
		return false, nil
	}
	q := `SELECT EXISTS(SELECT 1 FROM lab_staff
	      WHERE lab_provider_id=$1 AND user_id=$2 AND status='ACTIVE'`
	args := []any{providerID, actorID}
	if role != "" {
		q += ` AND role=$3`
		args = append(args, role)
	}
	q += `)`
	var ok bool
	if err := s.db.QueryRow(ctx, q, args...).Scan(&ok); err != nil {
		return false, fmt.Errorf("lab: staff affiliation check: %w", err)
	}
	return ok, nil
}

// UpsertStaff grants, re-activates, or suspends a staff affiliation on a lab
// the caller verifiably owns (HL-2, ADR-PR641). The grant is the affiliation
// the interim owner-only gate lacked: an ACTIVE 'scientist' may then perform
// bench work and sign results off for THIS lab; an ACTIVE 'phlebotomist' may
// collect samples and move custody — never on another lab's orders. status
// defaults to ACTIVE; SUSPENDED/REMOVED revoke the grant in place so the
// affiliation row (and its audit trail) is retained.
func (s *Service) UpsertStaff(ctx context.Context, ownerID, providerID, staffUserID, role, status string) error {
	if ownerID == "" {
		return errors.New("lab: unauthenticated")
	}
	if role != labRoleScientist && role != labRolePhlebotomist {
		return errors.New("lab: staff role must be 'scientist' or 'phlebotomist'")
	}
	if staffUserID == "" {
		return errors.New("lab: staff user_id required")
	}
	if status == "" {
		status = "ACTIVE"
	}
	if status != "ACTIVE" && status != "SUSPENDED" && status != "REMOVED" {
		return errors.New("lab: staff status must be ACTIVE, SUSPENDED or REMOVED")
	}
	// Only the verified owner of THIS lab may write its roster — the grant
	// authorizes clinical work and the escrow-releasing sign-off, so the
	// write gate is the same object-level ownership the order reads use.
	if ok, err := s.isLabOwner(ctx, ownerID, providerID); err != nil {
		return err
	} else if !ok {
		return errors.New("lab: not a verified owner of this lab (HL-2)")
	}
	if s.db == nil {
		return errors.New("lab: staff store unavailable")
	}
	const q = `
		INSERT INTO lab_staff (lab_provider_id, user_id, role, status, granted_by)
		VALUES ($1,$2,$3,$4,$5)
		ON CONFLICT (lab_provider_id, user_id)
		DO UPDATE SET role=$3, status=$4, granted_by=$5, updated_at=now()`
	if _, err := s.db.Exec(ctx, q, providerID, staffUserID, role, status, ownerID); err != nil {
		return fmt.Errorf("lab: upsert staff: %w", err)
	}
	s.audited(ownerID, staffUserID, "health.lab.staff.upsert", providerID, nil,
		map[string]any{"role": role, "status": status})
	return nil
}

// mayCollectSample reports whether actorID may collect this order's sample.
// Collection is a staff action on this lab's order (any ACTIVE affiliation
// role, or the owner — see isLabStaff). Called BEFORE the order-state check so
// a foreign actor cannot learn the state from the refusal.
func (s *Service) mayCollectSample(ctx context.Context, actorID string, o *Order) (bool, error) {
	return s.isLabStaff(ctx, actorID, o.LabProviderID)
}

// Schedule moves CREATED → SCHEDULED. For a HOME collection it dispatches a
// phlebotomist on the transport last-mile rail (REUSE — no routing rebuild) and
// pins the returned dispatch reference. Walk-in orders schedule without dispatch.
// Only the lab itself (verified owner) or a platform admin may schedule —
// scheduling books real dispatch resources and advances someone else's paid
// order, so the actor gate runs before any state probe or side effect.
func (s *Service) Schedule(ctx context.Context, actorID, orderID string, isAdmin bool) (*Order, error) {
	o, err := s.load(ctx, orderID)
	if err != nil {
		return nil, err
	}
	if !isAdmin {
		ok, err := s.isLabOwner(ctx, actorID, o.LabProviderID)
		if err != nil {
			return nil, err
		}
		if !ok {
			return nil, ErrOrderNotFound
		}
	}
	var deliveryRef *string
	if o.CollectionMethod == CollectHome && s.dispatch != nil {
		ref, derr := s.dispatch.CreateDelivery(ctx, o.PatientID, "lab-collect:"+orderID, o.IdempotencyKey+":collect")
		if derr != nil {
			return nil, fmt.Errorf("lab: dispatch phlebotomist: %w", derr)
		}
		deliveryRef = &ref
	}
	out, err := s.transition(ctx, actorID, orderID, StateScheduled, func(tx pgx.Tx, cur *Order) error {
		_, e := tx.Exec(ctx, `UPDATE lab_orders SET delivery_ref=$2 WHERE id=$1`, orderID, deliveryRef)
		return e
	}, "health.lab.order.schedule")
	if err != nil {
		return nil, err
	}
	out.DeliveryRef = deliveryRef
	return out, nil
}

// Collect is the phlebotomist (HOME) or lab intake (WALK_IN) action that creates
// the Sample and opens the chain of custody (HL-6). It moves the order SCHEDULED →
// SAMPLE_COLLECTED, mints a barcode, and writes the first immutable custody event
// (→ COLLECTED). The collector becomes the initial custodian. Only the lab's
// staff — an ACTIVE lab_staff affiliation of either role, or the owner
// (HL-2, ADR-PR641) — may collect a HOME sample or run WALK_IN intake. The
// actor gate runs BEFORE the state check so a foreign actor cannot learn
// another patient's order state from the refusal.
func (s *Service) Collect(ctx context.Context, collectorID, orderID, note string) (*Sample, error) {
	return s.collectWith(ctx, collectorID, orderID, note, "")
}

// collectWith is Collect with an optional scanned tube barcode. A phlebotomist's
// tubes arrive pre-labelled, so the scanned code becomes the sample's barcode of
// record; empty means "mint one". A barcode already on another sample is refused.
func (s *Service) collectWith(ctx context.Context, collectorID, orderID, note, scannedBarcode string) (*Sample, error) {
	o, err := s.load(ctx, orderID)
	if err != nil {
		return nil, err
	}
	// HL-2 actor gate first — a foreign actor gets the same role refusal
	// regardless of what state the order is in (no state oracle).
	if ok, err := s.mayCollectSample(ctx, collectorID, o); err != nil {
		return nil, err
	} else if !ok {
		return nil, ErrOrderNotFound
	}
	if o.State != StateScheduled {
		return nil, fmt.Errorf("lab: order must be SCHEDULED before collection, is %s", o.State)
	}
	// One sample per order (HL-6: the order's specimen is a single tracked entity).
	if existing, _ := s.sampleByOrder(ctx, orderID); existing != nil {
		return existing, nil
	}

	sampleID := uuid.New().String()
	barcode := generateBarcode()
	if scannedBarcode != "" {
		barcode = normalizeBarcode(scannedBarcode)
		var taken bool
		if err := s.db.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM lab_samples WHERE barcode_ref = $1)`, barcode).Scan(&taken); err != nil {
			return nil, err
		}
		if taken {
			return nil, ErrBarcodeInUse
		}
	}

	tx, err := s.db.Begin(ctx)
	if err != nil {
		return nil, fmt.Errorf("lab: begin: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	const insSample = `
		INSERT INTO lab_samples (id, order_id, state, collection_method, custodian_id, barcode_ref, collected_by)
		VALUES ($1,$2,$3,$4,$5,$6,$7)`
	if _, err := tx.Exec(ctx, insSample, sampleID, orderID, string(SampleCollected),
		string(o.CollectionMethod), collectorID, barcode, collectorID); err != nil {
		return nil, fmt.Errorf("lab: insert sample: %w", err)
	}
	// HL-6: first immutable custody event (chain origin).
	if err := appendCustody(ctx, tx, sampleID, "", SampleCollected, collectorID, nil, &collectorID, note); err != nil {
		return nil, err
	}
	// Order → SAMPLE_COLLECTED (guarded inside the same tx).
	if err := s.transitionTx(ctx, tx, collectorID, o, StateSampleCollected); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, fmt.Errorf("lab: commit collect: %w", err)
	}

	sample := &Sample{
		ID: sampleID, OrderID: orderID, State: SampleCollected, CollectionMethod: o.CollectionMethod,
		CustodianID: &collectorID, BarcodeRef: barcode, CollectedBy: &collectorID, CollectedAt: time.Now(),
	}
	s.audited(collectorID, o.PatientID, "health.lab.sample.collect", sampleID, nil,
		map[string]any{"order_id": orderID, "state": string(SampleCollected), "barcode": barcode})
	return sample, nil
}

// Handover records a custody transfer (e.g. phlebotomist → courier → lab) as an
// immutable custody event and moves the sample COLLECTED/IN_CUSTODY → HANDED_OVER,
// optionally dispatching a results-courier / sample-courier on the transport rail.
// HL-6: each handover is logged; the chain stays unbroken.
func (s *Service) Handover(ctx context.Context, actorID, sampleID, toCustodianID, note string) (*Sample, error) {
	sm, err := s.loadSample(ctx, sampleID)
	if err != nil {
		return nil, err
	}
	// HL-2/HL-6 actor gate: only verified staff of THIS lab (owner or an ACTIVE
	// lab_staff affiliation — see isLabStaff) may reassign custody. A foreign
	// actor must not learn the sample exists — the refusal is the same
	// regardless of the sample's state.
	o, err := s.load(ctx, sm.OrderID)
	if err != nil {
		return nil, err
	}
	if ok, gerr := s.isLabStaff(ctx, actorID, o.LabProviderID); gerr != nil {
		return nil, gerr
	} else if !ok {
		return nil, ErrOrderNotFound
	}
	to := SampleHandedOver
	target := sm.State
	switch target {
	case SampleCollected, SampleInCustody:
	default:
		return nil, fmt.Errorf("lab: sample not in a handover-able state, is %s", sm.State)
	}
	var newCustodian *string
	if toCustodianID != "" {
		newCustodian = &toCustodianID
	}
	out, err := s.transitionSample(ctx, actorID, sampleID, to, newCustodian, note, "health.lab.sample.handover")
	if err != nil {
		return nil, err
	}
	return out, nil
}

// FlagBreach records a detected chain-of-custody break (HL-6). The sample → BREACHED
// then immediately → RECOLLECT_REQUIRED. No result may be produced for a breached
// sample; a fresh collection is required. The breach + recollect are immutable
// custody events. Only verified staff of the sample's lab may flag a breach —
// a foreign actor could otherwise kill the chain of custody and park the
// patient's funds HELD (a post-collection order can no longer be cancelled).
// The actor gate runs BEFORE any state answer so a foreign actor cannot tell
// the sample exists; denials are the uniform ErrOrderNotFound.
func (s *Service) FlagBreach(ctx context.Context, actorID, sampleID, reason string) (*Sample, error) {
	sm, err := s.loadSample(ctx, sampleID)
	if err != nil {
		return nil, err
	}
	o, err := s.load(ctx, sm.OrderID)
	if err != nil {
		return nil, err
	}
	// HL-2 actor gate first — same staff set as every other custody-mutating
	// action (owner / affiliated phlebotomist / affiliated scientist).
	if ok, err := s.isLabStaff(ctx, actorID, o.LabProviderID); err != nil {
		return nil, err
	} else if !ok {
		return nil, ErrOrderNotFound
	}
	if _, err := s.transitionSample(ctx, actorID, sampleID, SampleBreached, nil, reason, "health.lab.sample.breach"); err != nil {
		return nil, err
	}
	return s.transitionSample(ctx, actorID, sampleID, SampleRecollectRequired, nil, "recollection required after breach", "health.lab.sample.recollect")
}

// Accession is the lab intake action (HL-6 gate): the sample must have an UNBROKEN
// chain and be in HANDED_OVER (or COLLECTED for a walk-in) before it is accepted.
// A BREACHED / RECOLLECT_REQUIRED sample is rejected — no result without a
// complete custody chain. On success the sample → ACCESSIONED, the order
// SAMPLE_COLLECTED/IN_TRANSIT → ACCESSIONED, then → PROCESSING.
func (s *Service) Accession(ctx context.Context, scientistID, sampleID, scannedBarcode, note string) (*Sample, error) {
	sm, err := s.loadSample(ctx, sampleID)
	if err != nil {
		return nil, err
	}
	o, err := s.load(ctx, sm.OrderID)
	if err != nil {
		return nil, err
	}
	// HL-2: only an affiliated scientist of this lab (or its owner — see
	// isLabScientist) may accession: intake is where bench work begins, and
	// HL-1 keeps clinical steps on the licensed-scientist side. Uniform
	// not-found denial — a foreign actor must not learn the sample exists.
	if ok, gerr := s.isLabScientist(ctx, scientistID, o.LabProviderID); gerr != nil {
		return nil, gerr
	} else if !ok {
		return nil, ErrOrderNotFound
	}
	// Sample↔patient integrity (EC-001/LB-005): if the accessioning scientist
	// scanned the tube, the barcode MUST match the one minted at collection — a
	// mismatch is a possible swap/mislabel and is rejected before intake.
	if err := verifyBarcodeScan(scannedBarcode, sm.BarcodeRef); err != nil {
		s.audited(scientistID, o.PatientID, "health.lab.sample.barcode_mismatch", sampleID, nil,
			map[string]any{"scanned": normalizeBarcode(scannedBarcode), "expected": sm.BarcodeRef})
		return nil, err
	}
	// HL-6: an unbroken chain is mandatory. Breach/recollect cannot be accessioned.
	if !chainIntact(sm.State) {
		return nil, fmt.Errorf("lab: cannot accession — chain of custody is broken (%s); recollection required (HL-6)", sm.State)
	}
	if sm.State == SampleAccessioned {
		return sm, nil // idempotent
	}

	tx, err := s.db.Begin(ctx)
	if err != nil {
		return nil, fmt.Errorf("lab: begin: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	// Re-read sample under lock to defend against a concurrent breach.
	locked, err := lockSample(ctx, tx, sampleID)
	if err != nil {
		return nil, err
	}
	if !chainIntact(locked.State) {
		return nil, fmt.Errorf("lab: cannot accession — chain of custody is broken (%s) (HL-6)", locked.State)
	}
	if !canTransitionSample(locked.State, SampleAccessioned) {
		return nil, fmt.Errorf("lab: illegal sample transition %s -> ACCESSIONED", locked.State)
	}
	if _, err := tx.Exec(ctx, `UPDATE lab_samples SET state=$2, custodian_id=$3 WHERE id=$1`, sampleID, string(SampleAccessioned), scientistID); err != nil {
		return nil, fmt.Errorf("lab: accession sample: %w", err)
	}
	if err := appendCustody(ctx, tx, sampleID, locked.State, SampleAccessioned, scientistID, locked.CustodianID, &scientistID, note); err != nil {
		return nil, err
	}
	// Order → ACCESSIONED → PROCESSING. Accept either SAMPLE_COLLECTED or IN_TRANSIT.
	o2, err := lockOrder(ctx, tx, o.ID)
	if err != nil {
		return nil, err
	}
	if o2.State == StateSampleCollected || o2.State == StateInTransit {
		if err := s.transitionTx(ctx, tx, scientistID, o2, StateAccessioned); err != nil {
			return nil, err
		}
		o2.State = StateAccessioned
		if err := s.transitionTx(ctx, tx, scientistID, o2, StateProcessing); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, fmt.Errorf("lab: commit accession: %w", err)
	}
	locked.State = SampleAccessioned
	locked.CustodianID = &scientistID
	s.audited(scientistID, o.PatientID, "health.lab.sample.accession", sampleID,
		map[string]any{"state": string(sm.State)}, map[string]any{"state": string(SampleAccessioned)})
	return locked, nil
}

// EnterResultInput is one validated result line entered by the scientist.
type EnterResultInput struct {
	TestID   string
	Value    string
	Unit     string
	RefRange string
	Status   ResultStatus
}

// EnterResults records scientist-entered, validated results for a PROCESSING order
// and moves it → RESULT_READY (HL-1: the licensed scientist performs the test and
// validates; Paymax only carries workflow). HL-6 backstop: results may only be
// entered when the order's sample is ACCESSIONED (unbroken chain). The clinical
// status flag drives HL-7 — if any line is critical/abnormal the order is taken
// down the ESCALATED path on release, never silently released.
func (s *Service) EnterResults(ctx context.Context, scientistID, orderID, scannedBarcode string, results []EnterResultInput) (*Order, error) {
	o, err := s.load(ctx, orderID)
	if err != nil {
		return nil, err
	}
	// HL-2 actor gate BEFORE the state check: a foreign actor must not learn
	// another patient's order state from the error it gets back. Affiliated
	// scientist of this lab (or its owner — isLabScientist; HL-1) only;
	// uniform not-found denial.
	if ok, gerr := s.isLabScientist(ctx, scientistID, o.LabProviderID); gerr != nil {
		return nil, gerr
	} else if !ok {
		return nil, ErrOrderNotFound
	}
	if o.State != StateProcessing {
		return nil, fmt.Errorf("lab: order must be PROCESSING to enter results, is %s", o.State)
	}
	if len(results) == 0 {
		return nil, errors.New("lab: at least one result required")
	}
	// HL-6: no result without an unbroken, accessioned chain of custody.
	sm, err := s.sampleByOrder(ctx, orderID)
	if err != nil || sm == nil {
		return nil, errors.New("lab: no sample for order — cannot enter results (HL-6)")
	}
	if sm.State != SampleAccessioned {
		return nil, fmt.Errorf("lab: sample not accessioned (state %s) — no result without an unbroken chain (HL-6)", sm.State)
	}
	// LR-001: results bind to the correct sample/patient. If the scientist scanned
	// the tube at result entry, its barcode MUST match this order's sample — a
	// mismatch means results are being entered against the wrong sample; reject.
	if err := verifyBarcodeScan(scannedBarcode, sm.BarcodeRef); err != nil {
		s.audited(scientistID, o.PatientID, "health.lab.result.barcode_mismatch", orderID, nil,
			map[string]any{"scanned": normalizeBarcode(scannedBarcode), "expected": sm.BarcodeRef})
		return nil, err
	}

	tx, err := s.db.Begin(ctx)
	if err != nil {
		return nil, fmt.Errorf("lab: begin: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	for _, r := range results {
		if r.Status != ResultNormal && r.Status != ResultAbnormal && r.Status != ResultCritical {
			return nil, errors.New("lab: result status must be NORMAL, ABNORMAL or CRITICAL")
		}
		var name string
		if err := tx.QueryRow(ctx, `SELECT test_name FROM lab_order_lines WHERE order_id=$1 AND test_id=$2`, orderID, r.TestID).Scan(&name); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return nil, fmt.Errorf("lab: result test %s not part of this order", r.TestID)
			}
			return nil, err
		}
		// Fail-safe interpretation backstop (LR-002/003/008, EC-002): reject a
		// wrong-unit value, and UPGRADE a mis-entered status so a critical/abnormal
		// value can never be released as NORMAL. Never downgrades the scientist.
		effStatus, unitMismatch := deriveEffectiveStatus(r.Status, name, r.Value, r.Unit, r.RefRange)
		if unitMismatch {
			return nil, fmt.Errorf("lab: result unit %q for %s disagrees with the reference-range/expected unit (possible transposition) — rejected (EC-002)", r.Unit, name)
		}
		const ins = `
			INSERT INTO lab_results (id, order_id, test_id, test_name, value, unit, ref_range, status, validated_by)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`
		if _, err := tx.Exec(ctx, ins, uuid.New().String(), orderID, r.TestID, name,
			r.Value, r.Unit, r.RefRange, string(effStatus), scientistID); err != nil {
			return nil, fmt.Errorf("lab: insert result: %w", err)
		}
		if effStatus != r.Status {
			// Attributable record that the safety backstop escalated the severity.
			s.audited(scientistID, o.PatientID, "health.lab.result.status_upgraded", orderID,
				map[string]any{"test": name, "entered": string(r.Status)},
				map[string]any{"effective": string(effStatus)})
		}
	}
	o2, err := lockOrder(ctx, tx, orderID)
	if err != nil {
		return nil, err
	}
	if err := s.transitionTx(ctx, tx, scientistID, o2, StateResultReady); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, fmt.Errorf("lab: commit results: %w", err)
	}
	s.audited(scientistID, o.PatientID, "health.lab.result.enter", orderID,
		map[string]any{"state": string(StateProcessing)}, map[string]any{"state": string(StateResultReady)})
	o.State = StateResultReady
	return o, nil
}

// Release is the scientist sign-off (HL-7) that publishes the result to the
// patient's records vault (HL-8) and releases the held payment to the lab (HL-9).
// HL-7: if any validated result is critical/abnormal the order MUST pass through
// ESCALATED first — Release escalates (notify patient + ordering clinician via the
// Notifier, never a silent flag), records the escalation, then proceeds to
// RELEASED. A normal result goes RESULT_READY → RELEASED directly.
// HL-8: on RELEASED the authoritative result is written into the records vault as
// a LAB_RESULT record (consent-gated + access-logged + signed-URL on read there);
// the vault record id is pinned onto the order.
func (s *Service) Release(ctx context.Context, scientistID, orderID string) (*Order, error) {
	o, err := s.load(ctx, orderID)
	if err != nil {
		return nil, err
	}
	// HL-2 actor gate BEFORE the state check: a foreign actor must not learn
	// another patient's order state from the error it gets back. Affiliated
	// scientist of this lab (or its owner — isLabScientist; HL-7 sign-off)
	// only; uniform not-found denial.
	if ok, gerr := s.isLabScientist(ctx, scientistID, o.LabProviderID); gerr != nil {
		return nil, gerr
	} else if !ok {
		return nil, ErrOrderNotFound
	}
	// Post-transition money-leg re-entry (ledger F2): RELEASED and CLOSED are
	// post-release states — a prior attempt committed the RELEASED transition
	// and then faulted in the escrow release leg, and canReleaseFrom alone
	// would refuse every retry, stranding the hold HELD forever. On re-entry
	// the transition is skipped (the state is already the target) and the
	// idempotent escrow resolve re-runs below — the same self-heal
	// scheduling.Transition gives vet.Cancel.
	releaseReentry := o.State == StateReleased || o.State == StateClosed
	if !canReleaseFrom(o.State) && !releaseReentry {
		return nil, fmt.Errorf("lab: order not ready for release, is %s", o.State)
	}

	results, err := s.loadResults(ctx, orderID)
	if err != nil {
		return nil, err
	}
	if len(results) == 0 {
		return nil, errors.New("lab: no results to release")
	}

	// HL-7: critical/abnormal value → human escalation BEFORE release.
	critical := false
	for _, r := range results {
		if needsEscalation(r.Status) {
			critical = true
			break
		}
	}
	if critical && o.State == StateResultReady {
		// Move to ESCALATED and fire the human escalation (patient + clinician).
		if _, err := s.transition(ctx, scientistID, orderID, StateEscalated, func(tx pgx.Tx, cur *Order) error {
			_, e := tx.Exec(ctx, `UPDATE lab_results SET escalated_at=now() WHERE order_id=$1 AND status IN ('ABNORMAL','CRITICAL') AND escalated_at IS NULL`, orderID)
			return e
		}, "health.lab.result.escalate"); err != nil {
			return nil, err
		}
		if s.notify != nil {
			// Never silent: notify patient + ordering clinician of the critical result.
			if nerr := s.notify.NotifyCriticalResult(ctx, o.PatientID, orderID, "CRITICAL"); nerr != nil {
				// escalation must be recorded even if the channel hiccups; the
				// ESCALATED state + audit entry are the durable record.
				s.audited(scientistID, o.PatientID, "health.lab.result.escalate.notify_failed", orderID, nil,
					map[string]any{"error": nerr.Error()})
			}
		}
		o.State = StateEscalated
	}

	// HL-10: gate the lab payee on KYC before releasing funds.
	payeeID, err := s.labOwner(ctx, o.LabProviderID)
	if err != nil {
		return nil, err
	}
	if s.payout != nil {
		ok, perr := s.payout.PayoutEligible(ctx, payeeID)
		if perr != nil {
			return nil, perr
		}
		if !ok {
			return nil, errors.New("lab: lab not payout-eligible — KYC tier required (HL-10)")
		}
	}

	// HL-8: write the authoritative result to the records vault (consent-gated read,
	// access-logged, signed-URL there). The record id is pinned onto the order —
	// inside the transition tx, so on a money-leg re-entry the already-pinned id
	// is reused and the vault is NOT written again (a second write would mint a
	// duplicate result record no order references).
	var recordID *string
	if releaseReentry {
		recordID = o.ResultRecordID
	} else if s.vault != nil {
		body := summariseResults(results)
		rid, verr := s.vault.Create(ctx, o.PatientID, scientistID, "PATIENT", "LAB_RESULT",
			"Laboratory result", body, nil)
		if verr != nil {
			return nil, fmt.Errorf("lab: write result to vault (HL-8): %w", verr)
		}
		recordID = &rid
	}

	// When the state already equals the target (money-leg re-entry) the guarded
	// transition — and its result_record_id/released_by side effects, which
	// committed on the first attempt — is skipped.
	out := o
	if !releaseReentry {
		out, err = s.transition(ctx, scientistID, orderID, StateReleased, func(tx pgx.Tx, cur *Order) error {
			if _, e := tx.Exec(ctx, `UPDATE lab_orders SET result_record_id=$2 WHERE id=$1`, orderID, recordID); e != nil {
				return e
			}
			_, e := tx.Exec(ctx, `UPDATE lab_results SET released_by=$2, released_at=now() WHERE order_id=$1 AND released_at IS NULL`, orderID, scientistID)
			return e
		}, "health.lab.result.release")
		if err != nil {
			return nil, err
		}
	}

	// HL-9: RELEASE the held amount to the lab payee (idempotent on the hold).
	if o.EscrowID != nil {
		if err := s.escrow.Release(ctx, *o.EscrowID, payeeID); err != nil {
			return nil, fmt.Errorf("lab: release payment (HL-9): %w", err)
		}
	}
	// Lab-order settlement point: the sign-off release realizes Spotlight's
	// commission on the completed lab test. Record realized profit into the central
	// Commission & Profit registry — best-effort + idempotent (the order id doubles
	// as source ref + idempotency key, so retries / reconciliation never
	// double-count). gross = the full order total the patient paid (the same basis
	// the lab's own escrow split settles on). A recorder failure is logged and
	// swallowed — it must NEVER fail or reverse the release above. Nil recorder ⇒
	// no-op (commission feature off).
	patientID := o.PatientID
	s.recordCommissionSafe(ctx, "Health", "Lab", "", o.TotalKobo, orderID, &patientID)
	// Terminal CLOSED once funds released (best-effort, idempotent on retry).
	if closed, cerr := s.transition(ctx, scientistID, orderID, StateClosed, nil, "health.lab.order.close"); cerr == nil {
		out = closed
	}
	out.ResultRecordID = recordID
	return out, nil
}

// Cancel moves a pre-collection order → CANCELLED → REFUNDED (HL-9). Only the
// patient who owns the order may cancel, and only before the sample enters the lab
// pipeline. The refund returns the held funds to the payer and is idempotent.
func (s *Service) Cancel(ctx context.Context, patientID, orderID, reason string) (*Order, error) {
	o, err := s.load(ctx, orderID)
	if err != nil {
		return nil, err
	}
	// Uniform denial: a foreign order is indistinguishable from a missing one.
	if o.PatientID != patientID {
		// Uniform denial: a non-owner's cancel on an existing order is
		// indistinguishable from a missing one — no existence oracle.
		return nil, ErrOrderNotFound
	}
	out := o
	switch {
	case isPreCollection(o.State):
		out, err = s.transition(ctx, patientID, orderID, StateCancelled, func(tx pgx.Tx, cur *Order) error {
			_, e := tx.Exec(ctx, `UPDATE lab_orders SET cancel_reason=$2 WHERE id=$1`, orderID, reason)
			return e
		}, "health.lab.order.cancel")
		if err != nil {
			return nil, err
		}
	case o.State == StateCancelled || o.State == StateRefunded:
		// Post-transition money-leg re-entry (ledger F2): a prior cancel
		// committed CANCELLED and then faulted in the escrow refund leg —
		// isPreCollection alone would refuse every retry and strand the hold
		// HELD forever. The cancel transition is skipped (the state is already
		// the target; cancel_reason was written in the same committed tx) and
		// the idempotent refund leg re-runs below. REFUNDED is the same replay.
	default:
		return nil, fmt.Errorf("lab: order can only be cancelled before it enters the lab pipeline, is %s", o.State)
	}
	if o.EscrowID != nil {
		if err := s.escrow.Refund(ctx, *o.EscrowID); err != nil {
			return nil, fmt.Errorf("lab: refund payment (HL-9): %w", err)
		}
	}
	if refunded, rerr := s.transition(ctx, patientID, orderID, StateRefunded, nil, "health.lab.order.refund"); rerr == nil {
		out = refunded
	}
	return out, nil
}

// ListProviderOrders is the lab-staff order list — the operational counterpart
// to AdminListOrders (admin.go), but object-level authZ'd to a verified OWNER
// of providerID rather than platform-admin RBAC (health.lab.orders). Never
// trusts the caller-supplied providerID at face value: VerifiedLabOwner
// re-checks ownership server-side even though the client only ever discovers
// its own provider id via the applications API (defence in depth against a
// forged id). hasCritical is read straight from the order's own state — an
// order in StateEscalated IS the "critical result awaiting escalation" signal,
// no separate join to lab_results needed.
// patientID is surfaced as-is, not a resolved name — this package has no
// cross-schema user-lookup today (name resolution for other lists in this app
// happens client-side against user_profiles); resolving a display name here is
// a follow-up.
func (s *Service) ListProviderOrders(ctx context.Context, ownerID, providerID string) ([]ProviderOrderSummary, error) {
	if providerID == "" {
		return nil, errors.New("lab: lab_provider_id required")
	}
	if s.prov != nil {
		ok, err := s.prov.VerifiedLabOwner(ctx, ownerID, providerID)
		if err != nil {
			return nil, err
		}
		if !ok {
			return nil, errors.New("lab: not a verified owner of this lab (HL-2)")
		}
	}
	const q = `
		SELECT o.id, o.patient_id, o.state, o.collection_method, o.created_at, sm.barcode_ref,
		       COALESCE(NULLIF(btrim(up.full_name),''), NULLIF(btrim(up.display_name),''), '')
		FROM lab_orders o
		LEFT JOIN lab_samples sm ON sm.order_id = o.id
		LEFT JOIN user_profiles up ON up.id = o.patient_id
		WHERE o.lab_provider_id = $1
		ORDER BY o.created_at DESC LIMIT 200`
	rows, err := s.db.Query(ctx, q, providerID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ProviderOrderSummary
	for rows.Next() {
		var r ProviderOrderSummary
		var state, method, full string
		if err := rows.Scan(&r.ID, &r.PatientID, &state, &method, &r.CreatedAt, &r.SampleBarcode, &full); err != nil {
			return nil, err
		}
		r.PatientName = shortAuthor(full)
		r.State = OrderState(state)
		r.CollectionMethod = CollectionMethod(method)
		r.HasCritical = r.State == StateEscalated
		lines, _ := s.loadLines(ctx, r.ID)
		names := make([]string, 0, len(lines))
		for _, l := range lines {
			names = append(names, l.TestName)
		}
		r.TestNames = names
		out = append(out, r)
	}
	return out, nil
}

// Get returns an order with object-level authZ: the patient, the owning lab, or an
// admin may read. HL-8: a patient reads only their own order/results.
func (s *Service) Get(ctx context.Context, requesterID, orderID string, isAdmin bool) (*Order, error) {
	o, err := s.load(ctx, orderID)
	if err != nil {
		return nil, err
	}
	// Deliberately swallowed: a transient owner-lookup failure leaves owner=""
	// which fails closed — authorizeOrderAccess then denies non-patient
	// readers rather than erroring differently for "order exists".
	owner, _ := s.labOwner(ctx, o.LabProviderID)
	if !authorizeOrderAccess(requesterID, o.PatientID, owner, isAdmin) {
		// Uniform denial (see Get's sibling folds): denied reads answer with
		// the same "order not found" a missing id would — no existence oracle.
		return nil, ErrOrderNotFound
	}
	o.Lines, _ = s.loadLines(ctx, orderID)
	s.decorateOrders(ctx, []*Order{o})
	return o, nil
}

// Results returns the validated result lines for an order with object-level authZ
// (HL-8: only the patient, the owning lab, or admin). The authoritative copy lives
// in the vault; this surfaces the structured lines for the in-app viewer.
func (s *Service) Results(ctx context.Context, requesterID, orderID string, isAdmin bool) ([]Result, error) {
	o, err := s.load(ctx, orderID)
	if err != nil {
		return nil, err
	}
	// Deliberately swallowed — owner="" fails closed (see Get above).
	owner, _ := s.labOwner(ctx, o.LabProviderID)
	if !authorizeOrderAccess(requesterID, o.PatientID, owner, isAdmin) {
		return nil, ErrOrderNotFound // uniform denial, see Get
	}
	return s.loadResults(ctx, orderID)
}

// CustodyTrail returns the immutable chain-of-custody log for an order's sample
// (HL-6/HL-12). Object-level authZ: patient / owning lab / admin.
func (s *Service) CustodyTrail(ctx context.Context, requesterID, orderID string, isAdmin bool) ([]CustodyEvent, error) {
	o, err := s.load(ctx, orderID)
	if err != nil {
		return nil, err
	}
	// Deliberately swallowed — owner="" fails closed (see Get above).
	owner, _ := s.labOwner(ctx, o.LabProviderID)
	if !authorizeOrderAccess(requesterID, o.PatientID, owner, isAdmin) {
		return nil, ErrOrderNotFound // uniform denial, see Get
	}
	sm, err := s.sampleByOrder(ctx, orderID)
	if err != nil || sm == nil {
		return nil, nil
	}
	return s.loadCustody(ctx, sm.ID)
}

// transition is a guarded compare-and-set of the order state with an optional
// side effect, all in one tx, plus an immutable audit entry (HL-12).
func (s *Service) transition(ctx context.Context, actorID, orderID string, to OrderState, side func(pgx.Tx, *Order) error, action string) (*Order, error) {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return nil, fmt.Errorf("lab: begin: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	o, err := lockOrder(ctx, tx, orderID)
	if err != nil {
		return nil, err
	}
	if o.State == to {
		return o, nil // idempotent re-apply
	}
	if !canTransitionOrder(o.State, to) {
		return nil, fmt.Errorf("lab: illegal transition %s -> %s", o.State, to)
	}
	if _, err := tx.Exec(ctx, `UPDATE lab_orders SET state=$2, updated_at=now() WHERE id=$1`, orderID, string(to)); err != nil {
		return nil, fmt.Errorf("lab: update state: %w", err)
	}
	if side != nil {
		if err := side(tx, o); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, fmt.Errorf("lab: commit: %w", err)
	}
	from := o.State
	o.State = to
	s.audited(actorID, o.PatientID, action, orderID,
		map[string]any{"state": string(from)}, map[string]any{"state": string(to)})
	// The order finishing ends the call: a closed, cancelled or refunded order has
	// nothing left to arrange, so its room is deleted and whoever is still in it is
	// disconnected. (transitionTx only moves pipeline states, all of which stay
	// callable.)
	s.closeCallForState(ctx, orderID, to)
	return o, nil
}

// transitionTx applies a guarded order transition inside an existing tx (used when
// the order transition is part of a larger atomic operation, e.g. accession).
func (s *Service) transitionTx(ctx context.Context, tx pgx.Tx, actorID string, o *Order, to OrderState) error {
	if o.State == to {
		return nil
	}
	if !canTransitionOrder(o.State, to) {
		return fmt.Errorf("lab: illegal transition %s -> %s", o.State, to)
	}
	if _, err := tx.Exec(ctx, `UPDATE lab_orders SET state=$2, updated_at=now() WHERE id=$1`, o.ID, string(to)); err != nil {
		return fmt.Errorf("lab: update state: %w", err)
	}
	from := o.State
	o.State = to
	s.audited(actorID, o.PatientID, "health.lab.order.transition", o.ID,
		map[string]any{"state": string(from)}, map[string]any{"state": string(to)})
	return nil
}

// transitionSample is a guarded compare-and-set of the sample state + an immutable
// custody event (HL-6/HL-12).
func (s *Service) transitionSample(ctx context.Context, actorID, sampleID string, to SampleState, newCustodian *string, note, action string) (*Sample, error) {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return nil, fmt.Errorf("lab: begin: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	sm, err := lockSample(ctx, tx, sampleID)
	if err != nil {
		return nil, err
	}
	if sm.State == to {
		return sm, nil
	}
	if !canTransitionSample(sm.State, to) {
		return nil, fmt.Errorf("lab: illegal sample transition %s -> %s", sm.State, to)
	}
	custodian := sm.CustodianID
	if newCustodian != nil {
		custodian = newCustodian
	}
	if _, err := tx.Exec(ctx, `UPDATE lab_samples SET state=$2, custodian_id=$3 WHERE id=$1`, sampleID, string(to), custodian); err != nil {
		return nil, fmt.Errorf("lab: update sample: %w", err)
	}
	if err := appendCustody(ctx, tx, sampleID, sm.State, to, actorID, sm.CustodianID, custodian, note); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, fmt.Errorf("lab: commit sample: %w", err)
	}
	from := sm.State
	sm.State = to
	sm.CustodianID = custodian
	s.audited(actorID, "", action, sampleID,
		map[string]any{"state": string(from)}, map[string]any{"state": string(to)})
	return sm, nil
}

// appendCustody writes one immutable chain-of-custody event (HL-6). Append-only —
// rows are never updated or deleted.
func appendCustody(ctx context.Context, tx pgx.Tx, sampleID string, from, to SampleState, actorID string, fromCustodian, toCustodian *string, note string) error {
	const ins = `
		INSERT INTO lab_custody_events (id, sample_id, from_state, to_state, actor_id, from_custodian, to_custodian, note)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`
	_, err := tx.Exec(ctx, ins, uuid.New().String(), sampleID, string(from), string(to), actorID, fromCustodian, toCustodian, note)
	if err != nil {
		return fmt.Errorf("lab: append custody event: %w", err)
	}
	return nil
}

func lockOrder(ctx context.Context, tx pgx.Tx, orderID string) (*Order, error) {
	var o Order
	var state, method string
	const q = `SELECT id, patient_id, lab_provider_id, state, collection_method, total_kobo, home_fee_kobo,
	                  escrow_id, delivery_ref, result_record_id, cancel_reason, idempotency_key, created_at
	           FROM lab_orders WHERE id=$1 FOR UPDATE`
	if err := tx.QueryRow(ctx, q, orderID).Scan(&o.ID, &o.PatientID, &o.LabProviderID, &state, &method,
		&o.TotalKobo, &o.HomeFeeKobo, &o.EscrowID, &o.DeliveryRef, &o.ResultRecordID, &o.CancelReason, &o.IdempotencyKey, &o.CreatedAt); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrOrderNotFound
		}
		return nil, err
	}
	o.State = OrderState(state)
	o.CollectionMethod = CollectionMethod(method)
	return &o, nil
}

func (s *Service) load(ctx context.Context, orderID string) (*Order, error) {
	var o Order
	var state, method string
	const q = `SELECT id, patient_id, lab_provider_id, state, collection_method, total_kobo, home_fee_kobo,
	                  escrow_id, delivery_ref, result_record_id, cancel_reason, idempotency_key, created_at
	           FROM lab_orders WHERE id=$1`
	if err := s.db.QueryRow(ctx, q, orderID).Scan(&o.ID, &o.PatientID, &o.LabProviderID, &state, &method,
		&o.TotalKobo, &o.HomeFeeKobo, &o.EscrowID, &o.DeliveryRef, &o.ResultRecordID, &o.CancelReason, &o.IdempotencyKey, &o.CreatedAt); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrOrderNotFound
		}
		return nil, err
	}
	o.State = OrderState(state)
	o.CollectionMethod = CollectionMethod(method)
	return &o, nil
}

// getByIdem resolves the caller's replay: the order THIS patient created under
// idemKey, or (nil, nil) when no such order exists for this patient. Scoped to
// the caller, never the stored row — keys are client-chosen, so an unscoped
// lookup would hand a stranger's order (escrow id, totals, state) to whoever
// replays their key (mirrors vet petByIdem / restaurant
// findOrderByIdempotencyKey).
func (s *Service) getByIdem(ctx context.Context, patientID, idemKey string) (*Order, error) {
	var id string
	err := s.db.QueryRow(ctx,
		`SELECT id FROM lab_orders WHERE idempotency_key=$1 AND patient_id=$2`,
		idemKey, patientID).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	o, err := s.load(ctx, id)
	if err != nil {
		return nil, err
	}
	o.Lines, _ = s.loadLines(ctx, id)
	return o, nil
}

// idemTakenByOther reports whether idemKey is already bound to an order owned
// by a DIFFERENT patient — i.e. this call is a replay of someone else's key.
// Fail closed on lookup error: a transient pool failure must not be mistaken
// for "key is free" and let a replay slip through to the money leg.
func (s *Service) idemTakenByOther(ctx context.Context, patientID, idemKey string) (bool, error) {
	var taken bool
	if err := s.db.QueryRow(ctx,
		`SELECT EXISTS(SELECT 1 FROM lab_orders WHERE idempotency_key=$1 AND patient_id<>$2)`,
		idemKey, patientID).Scan(&taken); err != nil {
		return true, fmt.Errorf("lab: resolve idempotency key: %w", err)
	}
	return taken, nil
}

func (s *Service) loadLines(ctx context.Context, orderID string) ([]OrderLine, error) {
	const q = `SELECT id, order_id, test_id, test_name, unit_price_kobo, package_id::text FROM lab_order_lines WHERE order_id=$1`
	rows, err := s.db.Query(ctx, q, orderID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []OrderLine
	for rows.Next() {
		var l OrderLine
		if err := rows.Scan(&l.ID, &l.OrderID, &l.TestID, &l.TestName, &l.UnitPriceKobo, &l.PackageID); err != nil {
			return nil, err
		}
		out = append(out, l)
	}
	return out, nil
}

func lockSample(ctx context.Context, tx pgx.Tx, sampleID string) (*Sample, error) {
	var sm Sample
	var state, method string
	const q = `SELECT id, order_id, state, collection_method, custodian_id, barcode_ref, collected_by, collected_at
	           FROM lab_samples WHERE id=$1 FOR UPDATE`
	if err := tx.QueryRow(ctx, q, sampleID).Scan(&sm.ID, &sm.OrderID, &state, &method,
		&sm.CustodianID, &sm.BarcodeRef, &sm.CollectedBy, &sm.CollectedAt); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			// Same sentinel a foreign-but-existing sample produces downstream
			// (the order check in each caller denies with ErrOrderNotFound):
			// a missing sample must not answer differently — a 409-vs-404
			// split would let any caller probe which sample IDs exist (R1).
			return nil, ErrOrderNotFound
		}
		return nil, err
	}
	sm.State = SampleState(state)
	sm.CollectionMethod = CollectionMethod(method)
	return &sm, nil
}

func (s *Service) loadSample(ctx context.Context, sampleID string) (*Sample, error) {
	var sm Sample
	var state, method string
	const q = `SELECT id, order_id, state, collection_method, custodian_id, barcode_ref, collected_by, collected_at
	           FROM lab_samples WHERE id=$1`
	if err := s.db.QueryRow(ctx, q, sampleID).Scan(&sm.ID, &sm.OrderID, &state, &method,
		&sm.CustodianID, &sm.BarcodeRef, &sm.CollectedBy, &sm.CollectedAt); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			// Missing sample == foreign sample == ErrOrderNotFound (R1) — the
			// endpoint must not be a sample-existence oracle.
			return nil, ErrOrderNotFound
		}
		return nil, err
	}
	sm.State = SampleState(state)
	sm.CollectionMethod = CollectionMethod(method)
	return &sm, nil
}

func (s *Service) sampleByOrder(ctx context.Context, orderID string) (*Sample, error) {
	var id string
	if err := s.db.QueryRow(ctx, `SELECT id FROM lab_samples WHERE order_id=$1 LIMIT 1`, orderID).Scan(&id); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	return s.loadSample(ctx, id)
}

func (s *Service) loadResults(ctx context.Context, orderID string) ([]Result, error) {
	// LR-006: return only the CURRENT version of each result — a superseded row is
	// retained for audit but never surfaced as the live result.
	const q = `SELECT id, order_id, test_id, test_name, value, unit, ref_range, status,
	                  validated_by, released_by, escalated_at, released_at, created_at,
	                  version, amended_by, amended_at, amendment_reason
	           FROM lab_results WHERE order_id=$1 AND superseded_by IS NULL ORDER BY created_at ASC`
	rows, err := s.db.Query(ctx, q, orderID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Result
	for rows.Next() {
		var r Result
		var status string
		if err := rows.Scan(&r.ID, &r.OrderID, &r.TestID, &r.TestName, &r.Value, &r.Unit, &r.RefRange,
			&status, &r.ValidatedBy, &r.ReleasedBy, &r.EscalatedAt, &r.ReleasedAt, &r.CreatedAt,
			&r.Version, &r.AmendedBy, &r.AmendedAt, &r.AmendmentReason); err != nil {
			return nil, err
		}
		r.Status = ResultStatus(status)
		out = append(out, r)
	}
	return out, nil
}

func (s *Service) loadCustody(ctx context.Context, sampleID string) ([]CustodyEvent, error) {
	const q = `SELECT id, sample_id, from_state, to_state, actor_id, from_custodian, to_custodian, note, occurred_at
	           FROM lab_custody_events WHERE sample_id=$1 ORDER BY occurred_at ASC`
	rows, err := s.db.Query(ctx, q, sampleID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []CustodyEvent
	for rows.Next() {
		var e CustodyEvent
		var from, to string
		if err := rows.Scan(&e.ID, &e.SampleID, &from, &to, &e.ActorID, &e.FromCustodian, &e.ToCustodian, &e.Note, &e.OccurredAt); err != nil {
			return nil, err
		}
		e.FromState = SampleState(from)
		e.ToState = SampleState(to)
		out = append(out, e)
	}
	return out, nil
}

// labOwner resolves the owner_user_id of a lab provider (the payout payee + authZ
// subject for the owning lab).
func (s *Service) labOwner(ctx context.Context, providerID string) (string, error) {
	var owner string
	if err := s.db.QueryRow(ctx, `SELECT owner_user_id FROM health_providers WHERE id=$1`, providerID).Scan(&owner); err != nil {
		return "", errors.New("lab: provider not found")
	}
	return owner, nil
}

func (s *Service) audited(actor, target, action, resourceID string, oldV, newV map[string]any) {
	if s.audit == nil {
		return
	}
	s.audit.LogAction(actor, target, action, "health", "lab_order", resourceID, oldV, newV, "", "", "info")
}

// summariseResults renders the validated result lines into a minimised vault body
// (HL-8: the structured detail also lives in lab_results; this is the vault copy).
func summariseResults(results []Result) string {
	var b strings.Builder
	for _, r := range results {
		fmt.Fprintf(&b, "%s: %s %s (ref %s) [%s]\n", r.TestName, r.Value, r.Unit, r.RefRange, r.Status)
	}
	return b.String()
}

// generateBarcode mints a sample barcode/accession reference.
func generateBarcode() string {
	const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
	b := make([]byte, 10)
	for i := range b {
		b[i] = alphabet[cryptox.RandUint(uint64(len(alphabet)))]
	}
	return "LAB-" + string(b)
}

// LR-006 — versioned lab-result amendment.
// A result released to the patient/clinician and later found to be wrong is not
// edited in place: it is re-issued as a NEW version. The prior row is retained
// unchanged and marked superseded; a fresh row at version+1 carries the correction.
// This mirrors the never-destructive clinical-content amendment pattern in
// health/triage/governance and keeps the full audit chain intact (HL-12).

var (
	// ErrNotAmendable — the order's result has not been released yet, so there is
	// nothing published to "amend": pre-release corrections go through result entry.
	ErrNotAmendable = errors.New("lab: only a released result can be amended (correct pre-release results via result entry)")
	// ErrResultNotFound — no current (non-superseded) result exists for the test.
	ErrResultNotFound = errors.New("lab: no current result for that test to amend")
	// ErrNoAmendmentReason — an amendment must state why the prior result was wrong.
	ErrNoAmendmentReason = errors.New("lab: an amendment reason is required")
	// ErrOrderNotFound is the uniform denial for order-scoped reads and
	// transitions: a caller without access to an EXISTING order gets this, not
	// a distinct "forbidden" — "exists but not yours" is indistinguishable
	// from "does not exist" (no existence oracle; same fold as social #602 /
	// association #606 / aicare / vet). The handler maps it to 404.
	ErrOrderNotFound = errors.New("lab: order not found")
	// ErrSampleNotFound — same shape for the sample-scoped custody routes:
	// a missing sample id is a 404, distinct from transition refusals (409).
	ErrSampleNotFound = errors.New("lab: sample not found")
)

// canAmendResult reports whether an order is in a state where a published result
// may be re-issued as a versioned correction (LR-006). Amendment applies only AFTER
// the result was released — RELEASED, or the post-release terminal CLOSED. Before
// release the result is still a working entry and is corrected in place via result
// entry, not versioned.
func canAmendResult(state OrderState) bool {
	return state == StateReleased || state == StateClosed
}

// AmendResultInput is a corrected value for a single already-released test result.
type AmendResultInput struct {
	TestID   string
	Value    string
	Unit     string
	RefRange string
	Status   ResultStatus
	Reason   string // why the prior result was wrong (audit/clinical governance)
}

// AmendResult re-issues a corrected version of an already-released lab result
// (LR-006). It is NON-DESTRUCTIVE: the prior version row is retained unchanged and
// marked superseded; a NEW row is inserted at version+1 carrying the correction.
// The fail-safe interpretation backstop is re-run on the corrected value (a wrong
// unit is rejected; a mis-entered status is UPGRADED, never downgraded — the same
// guard as result entry). If the corrected result is critical/abnormal the patient
// + ordering clinician are re-notified (HL-7, never a silent change) and the vault
// copy is refreshed (HL-8). Only staff of the lab may amend — the owner under
// the interim affiliation gate (see isLabStaff).
// The authoritative version bump (insert new + supersede prior) is one atomic tx
// with the current row locked FOR UPDATE, so concurrent amendments serialize into a
// linear version chain. The notification + vault refresh are downstream copies and
// are best-effort (recorded to audit on failure), exactly as on release.
func (s *Service) AmendResult(ctx context.Context, scientistID, orderID string, in AmendResultInput) (*Result, error) {
	if strings.TrimSpace(in.Reason) == "" {
		return nil, ErrNoAmendmentReason
	}
	if in.Status != ResultNormal && in.Status != ResultAbnormal && in.Status != ResultCritical {
		return nil, errors.New("lab: result status must be NORMAL, ABNORMAL or CRITICAL")
	}
	o, err := s.load(ctx, orderID)
	if err != nil {
		return nil, err
	}
	// HL-2 actor gate BEFORE the state probe: an affiliated scientist of this
	// lab (or its owner — isLabScientist) only. Uniform not-found
	// denial — a foreign actor must not learn the order's state or existence.
	if ok, gerr := s.isLabScientist(ctx, scientistID, o.LabProviderID); gerr != nil {
		return nil, gerr
	} else if !ok {
		return nil, ErrOrderNotFound
	}
	if !canAmendResult(o.State) {
		return nil, ErrNotAmendable
	}

	tx, err := s.db.Begin(ctx)
	if err != nil {
		return nil, fmt.Errorf("lab: begin: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	// Lock the current (non-superseded) version of the test's result so two
	// concurrent amendments serialize and the version chain stays linear.
	var priorID, testName string
	var priorVersion int
	const sel = `SELECT id, test_name, version FROM lab_results
	             WHERE order_id=$1 AND test_id=$2 AND superseded_by IS NULL
	             FOR UPDATE`
	if err := tx.QueryRow(ctx, sel, orderID, in.TestID).Scan(&priorID, &testName, &priorVersion); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrResultNotFound
		}
		return nil, err
	}

	// Fail-safe interpretation backstop on the corrected value (LR-002/003/008): a
	// wrong unit is rejected, a mis-entered status is UPGRADED. Never downgrades.
	effStatus, unitMismatch := deriveEffectiveStatus(in.Status, testName, in.Value, in.Unit, in.RefRange)
	if unitMismatch {
		return nil, fmt.Errorf("lab: amended unit %q for %s disagrees with the reference-range/expected unit (possible transposition) — rejected (EC-002)", in.Unit, testName)
	}

	newID := uuid.New().String()
	// The corrected version re-publishes the result, so it is itself released
	// immediately (released_by = the amending scientist) — the latest version the
	// patient/vault sees is always a released one.
	const ins = `
		INSERT INTO lab_results
		  (id, order_id, test_id, test_name, value, unit, ref_range, status,
		   validated_by, version, amended_by, amended_at, amendment_reason,
		   released_by, released_at)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$9,now(),$11,$9,now())`
	if _, err := tx.Exec(ctx, ins, newID, orderID, in.TestID, testName,
		in.Value, in.Unit, in.RefRange, string(effStatus),
		scientistID, priorVersion+1, in.Reason); err != nil {
		return nil, fmt.Errorf("lab: insert amended result: %w", err)
	}
	// Retain the prior version immutably; point it at the version that replaced it.
	if _, err := tx.Exec(ctx, `UPDATE lab_results SET superseded_by=$2 WHERE id=$1`, priorID, newID); err != nil {
		return nil, fmt.Errorf("lab: supersede prior result: %w", err)
	}
	if needsEscalation(effStatus) {
		if _, err := tx.Exec(ctx, `UPDATE lab_results SET escalated_at=now() WHERE id=$1`, newID); err != nil {
			return nil, fmt.Errorf("lab: mark amended escalation: %w", err)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, fmt.Errorf("lab: commit amendment: %w", err)
	}

	// Provenance (HL-12): who corrected what, from which version, and why.
	s.audited(scientistID, o.PatientID, "health.lab.result.amend", orderID,
		map[string]any{"test": testName, "prior_version": priorVersion, "prior_result_id": priorID},
		map[string]any{"version": priorVersion + 1, "result_id": newID, "status": string(effStatus), "reason": in.Reason})

	// HL-7: a corrected critical/abnormal result must re-notify the patient + ordering
	// clinician — never a silent change. Best-effort; the amendment + audit are the
	// durable record.
	if needsEscalation(effStatus) && s.notify != nil {
		if nerr := s.notify.NotifyCriticalResult(ctx, o.PatientID, orderID, "CRITICAL"); nerr != nil {
			s.audited(scientistID, o.PatientID, "health.lab.result.amend.notify_failed", orderID, nil,
				map[string]any{"error": nerr.Error()})
		}
	}

	// HL-8: refresh the patient's vault with the corrected result set as a NEW
	// versioned record (the prior vault copy is retained). Best-effort — lab_results
	// is the authoritative store; a vault hiccup is recorded, not fatal to the fix.
	if s.vault != nil {
		latest, lerr := s.loadResults(ctx, orderID)
		if lerr != nil {
			s.audited(scientistID, o.PatientID, "health.lab.result.amend.vault_failed", orderID, nil,
				map[string]any{"error": lerr.Error()})
		} else {
			title := fmt.Sprintf("Laboratory result (amended v%d)", priorVersion+1)
			if rid, verr := s.vault.Create(ctx, o.PatientID, scientistID, "PATIENT", "LAB_RESULT", title, summariseResults(latest), nil); verr != nil {
				s.audited(scientistID, o.PatientID, "health.lab.result.amend.vault_failed", orderID, nil,
					map[string]any{"error": verr.Error()})
			} else {
				_, _ = s.db.Exec(ctx, `UPDATE lab_orders SET result_record_id=$2 WHERE id=$1`, orderID, rid)
			}
		}
	}

	return &Result{
		ID:          newID,
		OrderID:     orderID,
		TestID:      in.TestID,
		TestName:    testName,
		Value:       in.Value,
		Unit:        in.Unit,
		RefRange:    in.RefRange,
		Status:      effStatus,
		ValidatedBy: scientistID,
		Version:     priorVersion + 1,
	}, nil
}
