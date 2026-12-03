// The paid single-call rails: one endpoint, twelve service keys.
//
// Every rail here debits the CAC wallet behind CAC_API_KEY, so the merchant must be billed
// BEFORE the call. Collapsing them into one entry point is what keeps that guarantee true in
// one place: a new document rail becomes a map entry plus a switch arm, not a second copy of
// "resolve price → require Idempotency-Key → post both legs → call CAC → record the ref".
// The failure mode this avoids is the rail someone adds in a hurry that forgets the debit and
// spends Spotlight's own CAC float.
//
// THREE DECISIONS WORTH DEFENDING:
//
//  1. Price comes from the table, and ONLY from the table (priceForKey, no `default`
//     fall-through). An unpriced rail answers 503 and names the admin screen. Seeding ₦17,000
//     for a charge-on-assets search because that is what a registration costs would be
//     inventing money at a merchant's expense.
//
//  2. The fee reference is derived from the caller's Idempotency-Key, not from a task id.
//     A retry after a network timeout therefore converges on the ledger entry AND on the task
//     row (FindTaskByFeeRef), so the second attempt never charges twice and never calls CAC
//     twice for a document that already came back.
//
//  3. A provider failure AFTER the debit leaves the money captured and the task 'failed'.
//     That is not negligence, it is the same discipline as the two-leg unwind in charge.go:
//     we unwind only what we can PROVE never happened, and a timeout on a CAC write is
//     provably ambiguous — refunding a filing CAC accepted would hand the merchant a free
//     filing and lose us the wallet debit. The retry path (same key) is the remedy, and an
//     admin refund is the fallback.
package business

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"

	"spotlight/backend/go-common/strutil"
	"spotlight/backend/internal/provider/cac"
)

// premiumRail is what one purchasable service needs to be dispatched.
type premiumRail struct {
	// engine selects the business_registry_tasks.engine value (and its CHECK allowlist).
	engine string
	// document marks a rail whose payload is a file: the base64 goes to the client and is
	// NEVER persisted (a status-report PDF would otherwise sit in a jsonb column forever).
	document bool
	// terminal is the status a successful call leaves the task in.
	terminal string
}

// premiumRails is the purchasable set, keyed by the same service_key values the pricing table
// uses. The registration keys (bn_registration, llc_registration, default) are deliberately
// absent: those are multi-step applications billed by PayRegistrationFee at the final submit,
// not one-call purchases.
var premiumRails = map[string]premiumRail{
	PriceKeySingleService:       {engine: EngineLookup, terminal: TaskApproved},
	PriceKeyStatusReport:        {engine: EngineLookup, document: true, terminal: TaskDelivered},
	PriceKeyGenerateTin:         {engine: EngineLookup, terminal: TaskApproved},
	PriceKeyAnnualReturnsFiling: {engine: EngineAnnual, terminal: TaskSubmitted},
	PriceKeyVRCCompany:          {engine: EngineVRC, terminal: TaskApproved},
	PriceKeyVRCAffiliates:       {engine: EngineVRC, terminal: TaskApproved},
	PriceKeyVRCShareCapital:     {engine: EngineVRC, terminal: TaskApproved},
	PriceKeyVRCShareDistrib:     {engine: EngineVRC, terminal: TaskApproved},
	PriceKeyVRCCharges:          {engine: EngineVRC, terminal: TaskApproved},
	PriceKeyVRCWindingUp:        {engine: EngineVRC, terminal: TaskApproved},
	PriceKeyVRCCertificate:      {engine: EngineVRC, document: true, terminal: TaskDelivered},
	PriceKeyVRCStatusReport:     {engine: EngineVRC, document: true, terminal: TaskDelivered},
}

// PremiumServiceKeys lists the purchasable keys, sorted — used by the 503 message and the
// admin pricing catalog so neither can drift from the dispatch table.
func PremiumServiceKeys() []string {
	out := make([]string, 0, len(premiumRails))
	for k := range premiumRails {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// AnnualReturnYear is one year of an annual-returns filing, as the client sends it. CAC's own
// struct is snake_case; this is the member-facing shape.
type AnnualReturnYear struct {
	FinancialYear string  `json:"financialYear"`
	NetAsset      float64 `json:"netAsset,omitempty"`
	TurnOver      float64 `json:"turnOver,omitempty"`
	// File is a reference CAC already holds (an uploaded AR file id), not the bytes.
	File string `json:"file,omitempty"`
}

// PurchaseInput is the body of POST /business/registry/purchases. One shape for all twelve
// rails; each rail reads the fields it needs and validation refuses an empty subject.
type PurchaseInput struct {
	ServiceKey string `json:"serviceKey"`
	// RCNumber is the subject of every rail: an RC/BN number for the validation and annual
	// returns keys, a VRC number for the vrc_* keys.
	RCNumber   string             `json:"rcNumber"`
	EntityType string             `json:"entityType,omitempty"`
	Filings    []AnnualReturnYear `json:"filings,omitempty"`
	// generate_tin only: contact detail CAC needs to mint the record. Sent onward in-memory,
	// never written to the task row.
	Address string `json:"address,omitempty"`
	State   string `json:"state,omitempty"`
	LGA     string `json:"lga,omitempty"`
	Phone   string `json:"phone,omitempty"`
	Email   string `json:"email,omitempty"`
}

// PurchaseReceipt is what a purchase returns: the durable task, the CAC answer, and whether
// this call re-served an earlier one instead of charging again.
type PurchaseReceipt struct {
	Task     *RegistryTask `json:"task"`
	Replayed bool          `json:"replayed"`
	Data     any           `json:"data,omitempty"`
	Document *cac.Document `json:"document,omitempty"`
}

// SingleServiceView flattens cac.SingleServiceRecord for the API: the provider marks its
// Entity field json:"-" (it is synthesised from the response envelope), so returning the
// struct as-is would silently drop the company record from every response.
type SingleServiceView struct {
	Entity       cac.EntityRecord      `json:"entity"`
	Affiliates   []cac.PersonAffiliate `json:"affiliates"`
	Share        cac.SharesCapital     `json:"shareCapital"`
	Shareholders []cac.ShareAllocation `json:"shareholders"`
}

// railOutcome is one successful CAC call.
type railOutcome struct {
	data any
	doc  *cac.Document
	// ref is what CAC identifies this by — stored as provider_ref for reconciliation.
	ref string
}

// Purchase buys one premium rail for one member: price → charge → call → record.
func (s *Service) Purchase(ctx context.Context, userID, idemKey string, in PurchaseInput) (*PurchaseReceipt, error) {
	key := strings.ToLower(strings.TrimSpace(in.ServiceKey))
	rail, ok := premiumRails[key]
	if !ok {
		return nil, fmt.Errorf("%w: serviceKey %q is not purchasable (the priced services are %s)",
			ErrValidation, key, strings.Join(PremiumServiceKeys(), ", "))
	}
	if strings.TrimSpace(idemKey) == "" {
		return nil, ErrMissingIdemKey
	}
	subject := strings.ToUpper(strings.TrimSpace(in.RCNumber))
	if subject == "" {
		return nil, fmt.Errorf("%w: rcNumber is required for %s", ErrValidation, key)
	}
	filings, err := normalizeFilings(key, in.Filings)
	if err != nil {
		return nil, err
	}
	// Price before anything else: an unpriced rail must refuse before a task row exists and
	// before a debit, so a service nobody priced leaves no half-state behind.
	price, err := s.priceForKey(ctx, key)
	if err != nil {
		return nil, err
	}

	cacRef := premiumFeeRef(idemKey)
	existing, err := s.repo.FindTaskByFeeRef(ctx, userID, cacRef)
	switch {
	case err == nil && existing != nil:
		// Already charged under this key. Re-serve a completed purchase; retry the CAC call
		// only when the earlier attempt failed after the debit.
		if taskDone(existing) {
			return receiptOf(existing, true), nil
		}
		return s.runRail(ctx, userID, existing, rail, key, subject, in, filings)
	case err != nil && !errors.Is(err, ErrNotFound):
		return nil, err
	}

	task, err := s.repo.CreateTask(ctx, userID, rail.engine, key,
		map[string]any{"subject": subject, "entityType": strings.TrimSpace(in.EntityType)})
	if err != nil {
		return nil, err
	}
	// Snapshot the split on the row, then mark it paid. The refs are per-key (not per-task)
	// so a replay of the header converges on these same ledger entries.
	if err := s.post(ctx, twoLegCharge{
		UserID: userID, CACRef: cacRef, PlatformRef: premiumPlatformRef(idemKey),
		IdemKey: idemKey, Price: price, AdvisoryCap: true,
	}); err != nil {
		// Nothing was captured (refused up-front) — retire the draft so the member's history
		// does not fill with unpaid ghosts.
		_, _ = s.repo.PatchTask(ctx, userID, task.ID, taskPatch{Status: TaskCancelled, LastError: truncateErr(err)})
		return nil, err
	}
	paid, err := s.repo.PatchTask(ctx, userID, task.ID, taskPatch{
		Status: TaskPaid, Subject: subject, FeeRef: cacRef,
		PriceKobo: price.PriceKobo, PlatformFee: price.PlatformFeeKobo,
		MergePayload: map[string]any{"feeBreakdown": map[string]any{
			"totalKobo": price.PriceKobo, "platformFeeKobo": price.PlatformFeeKobo,
			"cacFeeKobo": price.CACCreditKobo(), "serviceKey": key, "priceLabel": price.Label,
			"source": "wallet",
		}},
	})
	if err != nil {
		// The money moved and the row did not record it: report the ledger ref so the charge
		// is findable, and do NOT retry the debit under a different key.
		return nil, fmt.Errorf("business: charge posted but task %s did not record %s: %w", task.ID, cacRef, err)
	}
	return s.runRail(ctx, userID, paid, rail, key, subject, in, filings)
}

// runRail calls CAC for a task that is already paid, then records the answer.
func (s *Service) runRail(ctx context.Context, userID string, task *RegistryTask, rail premiumRail,
	key, subject string, in PurchaseInput, filings []cac.YearFiling) (*PurchaseReceipt, error) {
	v, err := s.vas()
	if err != nil {
		return nil, err
	}
	out, callErr := dispatch(ctx, v, key, subject, in, filings)
	if callErr != nil {
		// Money is captured (decision 3 in the header). Mark it so the retry path finds the
		// task and the admin console sees a failed purchase instead of a mystery debit.
		_, _ = s.repo.PatchTask(ctx, userID, task.ID, taskPatch{Status: TaskFailed, LastError: truncateErr(callErr)})
		return nil, callErr
	}
	result := map[string]any{"ref": out.ref}
	if out.doc != nil {
		// URL/metadata only — never the base64 body (see premiumRail.document).
		result["document"] = map[string]any{"url": out.doc.URL, "fileName": out.doc.FileName, "mimeType": out.doc.MimeType}
	} else {
		result["data"] = out.data
	}
	updated, err := s.repo.PatchTask(ctx, userID, task.ID, taskPatch{
		Status: rail.terminal, Ref: out.ref, MergePayload: map[string]any{"result": result},
	})
	if err != nil {
		// The CAC call succeeded; losing the record is our problem, not the merchant's.
		// Return the answer with the ref so nothing is hidden behind a 500.
		return nil, fmt.Errorf("business: %s completed as %s but was not recorded: %w", key, out.ref, err)
	}
	return &PurchaseReceipt{Task: updated, Replayed: false, Data: out.data, Document: out.doc}, nil
}

// dispatch is the twelve-way map from a service key to the CAC call it buys.
func dispatch(ctx context.Context, v cac.VAS, key, subject string, in PurchaseInput,
	filings []cac.YearFiling) (railOutcome, error) {
	t := VASEntityTypeFor(in.EntityType)
	switch key {
	case PriceKeySingleService:
		rec, err := v.SingleService(ctx, subject, t)
		if err != nil {
			return railOutcome{}, registryError(err)
		}
		view := SingleServiceView{Entity: entityOfSingle(rec, subject), Affiliates: rec.Affiliates,
			Share: rec.Share, Shareholders: rec.Shareholders}
		return railOutcome{data: view, ref: subject}, nil
	case PriceKeyStatusReport:
		doc, err := v.StatusReport(ctx, subject, t)
		if err != nil {
			return railOutcome{}, registryError(err)
		}
		return railOutcome{doc: &doc, ref: subject}, nil
	case PriceKeyGenerateTin:
		tin, err := v.GenerateTin(ctx, cac.TinRequest{
			RCNumber: subject, EntityType: t,
			Address: strings.TrimSpace(in.Address), State: strings.TrimSpace(in.State),
			LGA: strings.TrimSpace(in.LGA), Phone: strings.TrimSpace(in.Phone), Email: strings.TrimSpace(in.Email),
		})
		if err != nil {
			return railOutcome{}, registryError(err)
		}
		return railOutcome{data: map[string]any{"tin": tin}, ref: strutil.FirstNonBlank(tin, subject)}, nil
	case PriceKeyAnnualReturnsFiling:
		ack, err := v.FileAnnualReturns(ctx, cac.LivePlane,
			cac.AnnualReturnFiling{RCNumber: subject, EntityType: t, Filings: filings})
		if err != nil {
			return railOutcome{}, registryError(err)
		}
		return railOutcome{data: ack, ref: filingRef(ack, subject)}, nil
	case PriceKeyVRCCompany:
		rec, err := v.VRCCompany(ctx, subject)
		return vrcOutcome(rec, subject, err)
	case PriceKeyVRCAffiliates:
		roster, err := v.VRCAffiliates(ctx, subject)
		return vrcOutcome(roster, subject, err)
	case PriceKeyVRCShareCapital:
		shares, err := v.VRCShareCapital(ctx, subject)
		return vrcOutcome(shares, subject, err)
	case PriceKeyVRCShareDistrib:
		dist, err := v.VRCShareDistribution(ctx, subject)
		return vrcOutcome(dist, subject, err)
	case PriceKeyVRCCharges:
		charges, err := v.VRCCharges(ctx, subject)
		return vrcOutcome(charges, subject, err)
	case PriceKeyVRCWindingUp:
		winding, err := v.VRCWindingUp(ctx, subject)
		return vrcOutcome(winding, subject, err)
	case PriceKeyVRCCertificate:
		doc, err := v.VRCCertificate(ctx, subject)
		if err != nil {
			return railOutcome{}, registryError(err)
		}
		return railOutcome{doc: &doc, ref: subject}, nil
	case PriceKeyVRCStatusReport:
		doc, err := v.VRCStatusReport(ctx, subject)
		if err != nil {
			return railOutcome{}, registryError(err)
		}
		return railOutcome{doc: &doc, ref: subject}, nil
	}
	// Unreachable through Purchase (the map gates the key), but a future key added to
	// premiumRails without a switch arm must fail loudly, not return a nil result.
	return railOutcome{}, fmt.Errorf("%w: %s has no CAC call wired", ErrProviderUnavailable, key)
}

// vrcOutcome wraps a VRC read that returns a value type.
func vrcOutcome[T any](rec T, subject string, err error) (railOutcome, error) {
	if err != nil {
		return railOutcome{}, registryError(err)
	}
	return railOutcome{data: rec, ref: subject}, nil
}

// entityOfSingle recovers the company record for the single-service view. The provider puts it
// in a json:"-" field, so when that field is empty the RC number at least keeps the response
// self-describing.
func entityOfSingle(rec cac.SingleServiceRecord, subject string) cac.EntityRecord {
	if strings.TrimSpace(rec.Entity.RCNumber) == "" {
		rec.Entity.RCNumber = subject
	}
	return rec.Entity
}

// filingRef picks the reference to store: the single transaction_ref when CAC returns one,
// otherwise the lowest year's ref so the value is stable across retries.
func filingRef(ack cac.FilingAck, subject string) string {
	if ack.TransactionRef != "" {
		return ack.TransactionRef
	}
	years := make([]string, 0, len(ack.References))
	for y := range ack.References {
		years = append(years, y)
	}
	sort.Strings(years)
	if len(years) > 0 && ack.References[years[0]] != "" {
		return ack.References[years[0]]
	}
	return subject
}

// normalizeFilings validates the annual-returns years. Only that key requires them; every
// other rail ignores the field.
func normalizeFilings(key string, in []AnnualReturnYear) ([]cac.YearFiling, error) {
	if key != PriceKeyAnnualReturnsFiling {
		return nil, nil
	}
	out := make([]cac.YearFiling, 0, len(in))
	for _, f := range in {
		year := strings.TrimSpace(f.FinancialYear)
		if year == "" {
			return nil, fmt.Errorf("%w: every filing needs a financialYear", ErrValidation)
		}
		out = append(out, cac.YearFiling{FinancialYear: year, NetAsset: f.NetAsset,
			TurnOver: f.TurnOver, File: strings.TrimSpace(f.File)})
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("%w: annual_returns_filing needs at least one financialYear — call the outstanding-years read first", ErrValidation)
	}
	return out, nil
}

// premiumFeeRef / premiumPlatformRef derive the ledger references from the idempotency key.
// They are deterministic BECAUSE the replay path looks the task up by the first of them.
func premiumFeeRef(idemKey string) string { return "cac_service_fee:" + strings.TrimSpace(idemKey) }

func premiumPlatformRef(idemKey string) string {
	return "cac_service_platform_fee:" + strings.TrimSpace(idemKey)
}

// taskDone reports whether a stored task already has its answer, so a replay re-serves rather
// than spending again at CAC. 'paid' and 'failed' are the two states with no answer recorded,
// and those are exactly the ones worth retrying.
func taskDone(t *RegistryTask) bool {
	switch t.Status {
	case TaskSubmitted, TaskApproved, TaskDelivered, TaskAwaitingQuery, TaskRejected:
		return true
	default:
		return false
	}
}

// receiptOf rebuilds a client-facing receipt from a stored task, so a replay returns the same
// shape it got the first time — minus any document bytes, which were never stored.
func receiptOf(t *RegistryTask, replayed bool) *PurchaseReceipt {
	out := &PurchaseReceipt{Task: t, Replayed: replayed}
	res, _ := t.Payload["result"].(map[string]any)
	if res == nil {
		return out
	}
	if doc, ok := res["document"].(map[string]any); ok {
		out.Document = &cac.Document{
			URL: metaString(doc, "url"), FileName: metaString(doc, "fileName"), MimeType: metaString(doc, "mimeType"),
		}
		return out
	}
	out.Data = res["data"]
	return out
}

// truncateErr keeps last_error a readable summary rather than an unbounded upstream dump.
func truncateErr(err error) string {
	msg := strings.TrimSpace(err.Error())
	if len([]rune(msg)) <= 500 {
		return msg
	}
	return string([]rune(msg)[:500])
}
