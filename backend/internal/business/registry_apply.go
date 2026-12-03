// Registration applications: the multi-step BN and LLC flows.
//
// WHY A TASK AND NOT A BIG FORM POST. The documented flows are transaction-based: CAC hands
// back a transactionRef at one point and every later step is keyed by it. A client that holds
// that ref becomes able to drive someone else's application if the server trusts the body, so
// the ref lives on a row bound to a member and every task route resolves through ownedTask —
// where the user_id predicate is inside the SQL, so "not yours" and "does not exist" are the
// same 404. That is the IDOR fix, and it is also what makes a resumable form possible at all.
//
// WHERE THE MONEY IS. Nowhere in this file except SubmitApplication. The pre-submit steps
// (compliance, validation, name reservation, company/shares/affiliate/PSC drafts, stamp-duty
// references) draft an application on CAC's side and do not debit its wallet, so billing for
// them would charge twice. The brief's rule — ₦20,000 for a BN at the final submission of
// registration details, ₦100,000 for an LLC — is implemented as exactly one gate: price → post
// both ledger legs → then, and only then, the CAC call that spends money.
package business

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"spotlight/backend/internal/provider/cac"
)

// registrationServiceKeyFor binds an application engine to the price row that gates it. The
// premium/lookup engines are not application engines — they have their own path.
func registrationServiceKeyFor(engine string) (string, error) {
	switch engine {
	case EngineBN:
		return PriceKeyBN, nil
	case EngineLLC:
		return PriceKeyLLC, nil
	}
	return "", fmt.Errorf("%w: engine must be %q or %q for an application (document rails are purchases)",
		ErrValidation, EngineBN, EngineLLC)
}

// ownedTask is the single door every task route walks through. GetTask already filters by
// user_id, so there is deliberately no "if task.UserID != userID" comparison: an unscoped read
// would make the comparison the only thing standing between two members' data.
func (s *Service) ownedTask(ctx context.Context, userID, id string) (*RegistryTask, error) {
	if s.repo == nil {
		return nil, ErrNotFound
	}
	return s.repo.GetTask(ctx, userID, id)
}

// CreateApplication opens a BN or LLC draft.
//
// LP and LLP are refused HERE, before anything else: the documented API exposes them only as
// lookup entity types, so a draft that looked registrable would take a merchant's ₦100,000 at
// the submit step and then fail at CAC. The same guard sits in the provider
// (cac.ErrLPRegistrationUnsupported); this one exists so the member is told at the point they
// would have wasted the form.
func (s *Service) CreateApplication(ctx context.Context, userID, engine string, draft map[string]any) (*RegistryTask, error) {
	engine = strings.ToLower(strings.TrimSpace(engine))
	if _, err := registrationServiceKeyFor(engine); err != nil {
		return nil, err
	}
	if engine == EngineLLC {
		if t := strings.TrimSpace(stringField(draft, "companyType")); isLPFamilyWord(t) {
			return nil, lpRefusal()
		}
	}
	app, err := sanitizeDraft(draft)
	if err != nil {
		return nil, err
	}
	// Same guard ownedTask carries: without a store there is nowhere to keep a draft, and a
	// nil-pointer panic in a handler is a 500 with no explanation to the merchant. 503 is the
	// truthful code — an unwired task store is a configuration fact, exactly like a missing
	// CAC credential.
	if s.repo == nil {
		return nil, fmt.Errorf("%w: application drafts are not wired on this deployment", ErrProviderUnavailable)
	}
	task, err := s.repo.CreateTask(ctx, userID, engine, mustRegistrationKey(engine),
		map[string]any{"application": app})
	if err != nil {
		return nil, err
	}
	return task, nil
}

func mustRegistrationKey(engine string) string {
	k, _ := registrationServiceKeyFor(engine)
	return k
}

// Application reads one task the caller owns.
func (s *Service) Application(ctx context.Context, userID, id string) (*RegistryTask, error) {
	return s.ownedTask(ctx, userID, id)
}

// ListApplications is the member's own registry history.
func (s *Service) ListApplications(ctx context.Context, userID string, limit int) ([]RegistryTask, error) {
	if s.repo == nil {
		return nil, ErrNotFound
	}
	return s.repo.ListTasks(ctx, userID, limit)
}

// serverOwnedKeys are payload paths the domain writes. A client that could set them could
// fabricate "paid" or overwrite a CAC answer, so a patch silently drops them.
var serverOwnedKeys = map[string]bool{"result": true, "feeBreakdown": true, "application": true, "steps": true}

// PatchApplication merges a partial draft (autosave, or answering a query without a call).
//
// A paid or terminal application is not editable: the fee was captured against the form as it
// stood, and letting the draft change underneath it would make business_registry_tasks.price_kobo
// and business_profile_events disagree about what was bought.
func (s *Service) PatchApplication(ctx context.Context, userID, id string, patch map[string]any) (*RegistryTask, error) {
	task, err := s.ownedTask(ctx, userID, id)
	if err != nil {
		return nil, err
	}
	if task.Paid() || task.Status == TaskSubmitted || task.Status == TaskApproved || task.Status == TaskDelivered {
		return nil, fmt.Errorf("%w: this application has been paid for and cannot be edited — answer a CAC query with the update step", ErrConflict)
	}
	app, err := sanitizeDraft(patch)
	if err != nil {
		return nil, err
	}
	merged, _ := task.Payload["application"].(map[string]any)
	if merged == nil {
		merged = map[string]any{}
	}
	for k, v := range app {
		if serverOwnedKeys[k] {
			continue
		}
		merged[k] = v
	}
	return s.repo.PatchTask(ctx, userID, id, taskPatch{
		Status:       TaskDraft,
		MergePayload: map[string]any{"application": merged},
	})
}

// StepResult is one executed CAC step.
type StepResult struct {
	Task *RegistryTask `json:"task"`
	Step string        `json:"step"`
	Data any           `json:"data,omitempty"`
	// Document is set only for the download steps. The base64 is returned once and never
	// stored: a PDF does not belong in a jsonb column.
	Document *cac.Document `json:"document,omitempty"`
}

// RunStep executes one pre-submit (or post-submit, for status/documents) step of an
// application. Money never changes hands here — see SubmitApplication.
func (s *Service) RunStep(ctx context.Context, userID, id, step string, body map[string]any) (*StepResult, error) {
	task, err := s.ownedTask(ctx, userID, id)
	if err != nil {
		return nil, err
	}
	step = strings.ToLower(strings.TrimSpace(step))
	if step == "" {
		return nil, fmt.Errorf("%w: step is required", ErrValidation)
	}
	v, err := s.vas()
	if err != nil {
		return nil, err
	}
	// The stored draft is the base; the request body overrides it for THIS call only. That is
	// how a client sends a passport photo without the server ever persisting it.
	merged, err := mergeDraft(task, body)
	if err != nil {
		return nil, err
	}
	var (
		out    any
		doc    *cac.Document
		ref    string
		runErr error
	)
	switch task.Engine {
	case EngineBN:
		out, doc, ref, runErr = s.runBNStep(ctx, v, task, step, merged)
	case EngineLLC:
		out, doc, ref, runErr = s.runLLCStep(ctx, v, task, step, merged)
	default:
		return nil, fmt.Errorf("%w: engine %q has no application steps (use the purchase endpoint)", ErrValidation, task.Engine)
	}
	if runErr != nil {
		return nil, runErr
	}
	patch := taskPatch{}
	if ref != "" {
		patch.Ref = ref
	}
	if res := stepResult(step, out, doc); len(res) > 0 {
		patch.MergePayload = map[string]any{"result": res}
	}
	if step == "validate" {
		if problems, ok := out.(map[string][]string); ok && len(problems) > 0 {
			patch.Status = TaskAwaitingQuery
		}
	}
	if patch.Status == "" && patch.Ref == "" && patch.MergePayload == nil {
		return &StepResult{Task: task, Step: step, Data: out, Document: doc}, nil
	}
	updated, err := s.repo.PatchTask(ctx, userID, id, patch)
	if err != nil {
		// The step worked; the record lagging behind is reported, not hidden.
		return nil, fmt.Errorf("business: step %s succeeded but the task did not record it: %w", step, err)
	}
	return &StepResult{Task: updated, Step: step, Data: out, Document: doc}, nil
}

// runBNStep dispatches the business-name rails. BNRegister is absent on purpose: it is the
// paid submission and lives in submitBN, so no code path can reach it by step name.
func (s *Service) runBNStep(ctx context.Context, v cac.VAS, task *RegistryTask, step string,
	merged map[string]any) (any, *cac.Document, string, error) {
	switch step {
	case "compliance":
		var body bnAppBody
		if err := decodeInto(merged, &body); err != nil {
			return nil, nil, "", err
		}
		res, err := v.BNCompliance(ctx, body.ProposedName, body.LineOfBusiness, boolOr(merged, "advanceCheck", true))
		if err != nil {
			return nil, nil, "", registryError(err)
		}
		return res, nil, "", nil
	case "validate":
		var body bnAppBody
		if err := decodeInto(merged, &body); err != nil {
			return nil, nil, "", err
		}
		app, err := body.bnApplication(merged, "")
		if err != nil {
			return nil, nil, "", err
		}
		problems, err := v.BNValidate(ctx, app)
		if err != nil {
			return nil, nil, "", registryError(err)
		}
		return problems, nil, "", nil
	case "partner":
		if task.Ref == "" {
			return nil, nil, "", notSubmitted()
		}
		var body bnAppBody
		if err := decodeInto(merged, &body); err != nil {
			return nil, nil, "", err
		}
		app, err := body.bnApplication(merged, task.Ref)
		if err != nil {
			return nil, nil, "", err
		}
		ack, err := v.BNAddPartner(ctx, app)
		if err != nil {
			return nil, nil, "", partnerGuard(err)
		}
		return ack, nil, "", nil
	case "update":
		if task.Ref == "" {
			return nil, nil, "", notSubmitted()
		}
		updates := stringMap(merged, "updates")
		if len(updates) == 0 {
			return nil, nil, "", fmt.Errorf("%w: the update step needs updates {field: value} — the queried fields come from the status step", ErrValidation)
		}
		if err := v.BNUpdate(ctx, task.Ref, updates); err != nil {
			return nil, nil, "", registryError(err)
		}
		return map[string]any{"updated": len(updates)}, nil, "", nil
	case "status":
		if task.Ref == "" {
			return nil, nil, "", notSubmitted()
		}
		st, err := v.BNStatus(ctx, task.Ref)
		if err != nil {
			return nil, nil, "", registryError(err)
		}
		// BNStatus hides the identifying fields behind json:"-" (they are read from the
		// envelope), so hand the client a view that keeps them.
		return bnStatusView(st), nil, "", nil
	case "certificate":
		if task.Ref == "" {
			return nil, nil, "", notSubmitted()
		}
		d, err := v.BNCertificate(ctx, stringField(merged, "rcNumber"), task.Ref)
		if err != nil {
			return nil, nil, "", registryError(err)
		}
		return nil, &d, "", nil
	case "status_report":
		if task.Ref == "" {
			return nil, nil, "", notSubmitted()
		}
		d, err := v.BNStatusReport(ctx, stringField(merged, "rcNumber"), task.Ref)
		if err != nil {
			return nil, nil, "", registryError(err)
		}
		return nil, &d, "", nil
	}
	return nil, nil, "", unknownStep(task.Engine, step)
}

// bnApplication is the DTO shared by the draft, the patch body and the provider call. The
// provider's own BNApplication has no JSON tags, so this is the wire shape and the mapping is
// explicit — one place to see which CAC field each form field becomes.
type bnAppBody struct {
	ProposedName             string    `json:"proposedName"`
	LineOfBusiness           string    `json:"lineOfBusiness"`
	BusinessCommencementDate string    `json:"businessCommencementDate"`
	Priority                 bool      `json:"priority"`
	Proprietor               bnPerson  `json:"proprietor"`
	Company                  bnCompany `json:"company"`
}

type bnPerson struct {
	Firstname      string `json:"firstname"`
	Surname        string `json:"surname"`
	OtherName      string `json:"otherName"`
	Gender         string `json:"gender"`
	DOB            string `json:"dob"`
	Nationality    string `json:"nationality"`
	Email          string `json:"email"`
	Phone          string `json:"phone"`
	State          string `json:"state"`
	LGA            string `json:"lga"`
	Postcode       string `json:"postcode"`
	StreetNumber   string `json:"streetNumber"`
	ServiceAddress string `json:"serviceAddress"`
	City           string `json:"city"`
	// Files are forwarded to CAC and dropped from the draft by sanitizeDraft, so a stored task
	// carries the marker, never the bytes.
	Passport      string `json:"passport"`
	Signature     string `json:"signature"`
	MeansOfID     string `json:"meansOfId"`
	SupportingDoc string `json:"supportingDoc"`
}

type bnCompany struct {
	Name         string `json:"name"`
	Email        string `json:"email"`
	Address      string `json:"address"`
	StreetNumber string `json:"streetNumber"`
	City         string `json:"city"`
	State        string `json:"state"`
	LGA          string `json:"lga"`
	Postcode     string `json:"postcode"`
}

func (b bnAppBody) bnApplication(merged map[string]any, transactionRef string) (cac.BNApplication, error) {
	app := cac.BNApplication{
		ProposedName:             strings.TrimSpace(b.ProposedName),
		LineOfBusiness:           strings.TrimSpace(b.LineOfBusiness),
		BusinessCommencementDate: strings.TrimSpace(b.BusinessCommencementDate),
		TransactionRef:           transactionRef,
		Priority:                 b.Priority,
		Proprietor: cac.PersonDetail{
			Firstname: b.Proprietor.Firstname, Surname: b.Proprietor.Surname, OtherName: b.Proprietor.OtherName,
			Gender: strings.ToUpper(strings.TrimSpace(b.Proprietor.Gender)), DOB: b.Proprietor.DOB,
			Nationality: b.Proprietor.Nationality, Email: b.Proprietor.Email, Phone: b.Proprietor.Phone,
			State: b.Proprietor.State, LGA: b.Proprietor.LGA, Postcode: b.Proprietor.Postcode,
			StreetNumber: b.Proprietor.StreetNumber, ServiceAddress: b.Proprietor.ServiceAddress, City: b.Proprietor.City,
			Passport: b.Proprietor.Passport, Signature: b.Proprietor.Signature,
			MeansOfID: b.Proprietor.MeansOfID, SupportingDoc: b.Proprietor.SupportingDoc,
		},
		Company: cac.CompanyDetail{
			Name: b.Company.Name, Email: b.Company.Email, Address: b.Company.Address,
			StreetNumber: b.Company.StreetNumber, City: b.Company.City, State: b.Company.State,
			LGA: b.Company.LGA, Postcode: b.Company.Postcode,
		},
	}
	// The two mandatory fields CAC's BN endpoints reject without, named in the collection as
	// the difference between lineOfBusiness and the business name.
	if app.LineOfBusiness == "" {
		return app, fmt.Errorf("%w: lineOfBusiness is required (what the business does — not its name)", ErrValidation)
	}
	if app.ProposedName == "" && transactionRef == "" {
		return app, fmt.Errorf("%w: proposedName is required", ErrValidation)
	}
	return app, nil
}

// bnStatusView keeps the fields the provider reads out of the envelope, which json:"-" would
// otherwise drop from every API response.
func bnStatusView(st cac.BNStatus) map[string]any {
	return map[string]any{
		"status": st.Raw, "transactionRef": st.TransactionRef, "rcNumber": st.RCNumber,
		"entityName": st.EntityName, "entityType": st.EntityType,
		"registrationDate": st.RegistrationDate, "tin": st.Tin,
		"partners": st.Partners, "queries": st.Queries, "partnerQueries": st.PartnerQueries,
	}
}

// SubmitResult is the answer to a paid submission.
type SubmitResult struct {
	Task     *RegistryTask `json:"task"`
	Replayed bool          `json:"replayed"`
	Data     any           `json:"data,omitempty"`
}

// SubmitApplication is THE money gate for a registration: ₦20,000 (or whatever the bn row now
// says) at the final submission of a BN, ₦100,000 (or the llc row) for an LLC.
//
// Order matters and is not negotiable: the draft is proven filable first, then affordability and
// both ledger legs commit, and only then is CAC asked to spend from the Spotlight wallet. A replay
// under the same Idempotency-Key finds the paid task and does not charge again; if the earlier
// attempt died before CAC answered, the call is retried on the same row.
//
// body overlays the stored draft for this call only, exactly as RunStep does, so the proprietor's
// photographs can reach CAC without ever being written to the row.
func (s *Service) SubmitApplication(ctx context.Context, userID, id, idemKey string, body map[string]any) (*SubmitResult, error) {
	task, err := s.ownedTask(ctx, userID, id)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(idemKey) == "" {
		return nil, ErrMissingIdemKey
	}
	key, err := registrationServiceKeyFor(task.Engine)
	if err != nil {
		return nil, err
	}
	if task.Status == TaskSubmitted || task.Status == TaskApproved || task.Status == TaskDelivered {
		return &SubmitResult{Task: task, Replayed: true}, nil
	}
	v, err := s.vas()
	if err != nil {
		return nil, err
	}
	merged, err := mergeDraft(task, body)
	if err != nil {
		return nil, err
	}
	// Ran BEFORE the debit on purpose. The stored draft carries markers where the photographs were,
	// because a jsonb row must not hold megabytes of base64; a submission that never brought the
	// files in its body would therefore pay ₦20,000 to send "[omitted:file]" to CAC as a passport.
	if task.Engine == EngineBN {
		if err := requireProprietorDocs(merged); err != nil {
			return nil, err
		}
	}
	if !task.Paid() {
		price, err := s.priceWithDefault(ctx, key)
		if err != nil {
			return nil, err
		}
		cacRef, platRef := taskFeeRefs(task.ID)
		if err := s.post(ctx, twoLegCharge{
			UserID: userID, CACRef: cacRef, PlatformRef: platRef,
			IdemKey: idemKey, Price: price, AdvisoryCap: true,
		}); err != nil {
			return nil, err
		}
		if task, err = s.repo.PatchTask(ctx, userID, id, taskPatch{
			Status: TaskPaid, FeeRef: cacRef, PriceKobo: price.PriceKobo, PlatformFee: price.PlatformFeeKobo,
			MergePayload: map[string]any{"feeBreakdown": map[string]any{
				"totalKobo": price.PriceKobo, "platformFeeKobo": price.PlatformFeeKobo,
				"registrationFeeKobo": price.CACCreditKobo(), "serviceKey": key,
				"priceLabel": price.Label, "source": "wallet",
			}},
		}); err != nil {
			return nil, fmt.Errorf("business: fee posted as %s but task %s did not record it: %w", cacRef, id, err)
		}
	}
	switch task.Engine {
	case EngineBN:
		return s.submitBN(ctx, userID, task, merged, v, key)
	case EngineLLC:
		return s.submitLLC(ctx, userID, task, merged, v, key)
	}
	return nil, unknownStep(task.Engine, "submit")
}

func (s *Service) submitBN(ctx context.Context, userID string, task *RegistryTask,
	merged map[string]any, v cac.VAS, key string) (*SubmitResult, error) {
	var body bnAppBody
	if err := decodeInto(merged, &body); err != nil {
		return nil, err
	}
	app, err := body.bnApplication(merged, "")
	if err != nil {
		return nil, err
	}
	ack, err := v.BNRegister(ctx, app)
	if err != nil {
		_ = s.markFailed(ctx, userID, task.ID, err)
		return nil, registryError(err)
	}
	upd, err := s.repo.PatchTask(ctx, userID, task.ID, taskPatch{
		Status: TaskSubmitted, Ref: ack.TransactionRef,
		Subject: strings.ToUpper(strings.TrimSpace(app.ProposedName)),
		MergePayload: map[string]any{"result": map[string]any{
			"submit": map[string]any{"transactionRef": ack.TransactionRef, "statusUrl": ack.StatusURL,
				"message": ack.Message, "serviceKey": key},
		}},
	})
	if err != nil {
		return nil, fmt.Errorf("business: BN registered as %s but the task did not record it: %w", ack.TransactionRef, err)
	}
	return &SubmitResult{Task: upd, Data: ack}, nil
}

func (s *Service) submitLLC(ctx context.Context, userID string, task *RegistryTask,
	merged map[string]any, v cac.VAS, key string) (*SubmitResult, error) {
	if task.Ref == "" {
		// No transactionRef means the company/shares/affiliates steps never ran, so there is
		// nothing for CAC to submit. Refund-free refusal: this check is BEFORE the debit.
		return nil, fmt.Errorf("%w: run the register_company step first — an LLC submission needs CAC's transactionRef", ErrValidation)
	}
	priority := boolOr(merged, "priority", false)
	sub, err := v.SubmitLLCRegistration(ctx, task.Ref, priority)
	if err != nil {
		// LP/LLP surface here too if a draft arrived with one of the lookup-only company types.
		_ = s.markFailed(ctx, userID, task.ID, err)
		if errors.Is(err, cac.ErrLPRegistrationUnsupported) {
			return nil, lpRefusal()
		}
		return nil, registryError(err)
	}
	upd, err := s.repo.PatchTask(ctx, userID, task.ID, taskPatch{
		Status: TaskSubmitted,
		MergePayload: map[string]any{"result": map[string]any{
			"submit": map[string]any{"id": sub.ID, "serviceKey": key, "transactionRef": task.Ref},
		}},
	})
	if err != nil {
		return nil, fmt.Errorf("business: LLC submitted but the task did not record it: %w", err)
	}
	return &SubmitResult{Task: upd, Data: sub}, nil
}

// markFailed records a post-charge provider failure without masking the original error.
func (s *Service) markFailed(ctx context.Context, userID, id string, cause error) error {
	_, err := s.repo.PatchTask(ctx, userID, id, taskPatch{Status: TaskFailed, LastError: truncateErr(cause)})
	return err
}

// placeholderDocKeys are the proprietor documents a business-name filing is not accepted without.
// The other two (meansOfId, supportingDoc) are conditional on the trade and CAC says so in its own
// refusal, so demanding them here would block filings that CAC would have taken.
var placeholderDocKeys = []string{"passport", "signature"}

// documentAbsent reports a field that cannot be sent as a file: empty, not a string, or one of the
// markers sanitizeDraft left behind where the bytes were.
func documentAbsent(v any) bool {
	s, ok := v.(string)
	if !ok {
		return true
	}
	t := strings.TrimSpace(s)
	return t == "" || strings.HasPrefix(t, fileOmittedMarker) || strings.HasPrefix(t, oversizedMarker)
}

// requireProprietorDocs turns an unfillable business-name draft into a named 422 instead of a
// charge. CAC's own register endpoint takes the photographs as base64 in the body, and this app
// deliberately does not persist those bytes, so a draft read back from the row alone can only ever
// hold a placeholder.
func requireProprietorDocs(merged map[string]any) error {
	p, ok := merged["proprietor"].(map[string]any)
	if !ok {
		return fmt.Errorf("%w: proprietor is required — a business name is registered to a person", ErrValidation)
	}
	var missing []string
	for _, k := range placeholderDocKeys {
		if documentAbsent(p[k]) {
			missing = append(missing, "proprietor."+k)
		}
	}
	if len(missing) == 0 {
		return nil
	}
	return fmt.Errorf("%w: %s must be attached with the submission — the photograph is sent to CAC and never stored on the task",
		ErrValidation, strings.Join(missing, " and "))
}

// taskFeeRefs derives the two ledger references for one application. Task-scoped (not key-
// scoped) because an application can only ever be paid once: the row itself is the idempotency
// anchor, and task.Paid() is what a retry reads.
func taskFeeRefs(taskID string) (string, string) {
	return "cac_registration_fee:task:" + taskID, "cac_platform_fee:task:" + taskID
}

// mergeDraft layers the request body over the stored application draft.
func mergeDraft(task *RegistryTask, body map[string]any) (map[string]any, error) {
	out := map[string]any{}
	if app, ok := task.Payload["application"].(map[string]any); ok {
		for k, v := range app {
			out[k] = v
		}
	}
	for k, v := range body {
		if serverOwnedKeys[k] {
			continue
		}
		out[k] = v
	}
	return out, nil
}

// decodeInto marshals the merged draft and reads it back into a typed DTO. Round-tripping
// through JSON is what lets one map shape serve the draft store, the patch body and the
// provider call without three parallel field lists.
func decodeInto(merged map[string]any, dst any) error {
	raw, err := json.Marshal(merged)
	if err != nil {
		return fmt.Errorf("%w: draft cannot be encoded: %v", ErrValidation, err)
	}
	if err := json.Unmarshal(raw, dst); err != nil {
		return fmt.Errorf("%w: draft does not match the CAC application shape: %v", ErrValidation, err)
	}
	return nil
}

// sanitizeDraft copies a client draft for storage, dropping everything that must not live in a
// row: uploaded files (base64) and raw identity numbers.
//
// This is the module's PII boundary. The business_profile_proprietors table has bvn_masked /
// nin_masked columns and maskTail exists for exactly this reason, and the same rule applies to
// a jsonb draft — a task payload is readable by the admin console and replicated in backups, so
// storing "12345678901" would leak a BVN that the relational schema was built to hide. Files
// are dropped for size: a passport scan is megabytes, and the CAC call gets the bytes from the
// request body of the step that needs them.
func sanitizeDraft(in map[string]any) (map[string]any, error) {
	out, err := sanitizeValue(in, 0)
	if err != nil {
		return nil, err
	}
	clean, ok := out.(map[string]any)
	if !ok {
		return nil, ErrValidation
	}
	return clean, nil
}

// draftMaxDepth bounds a nested payload a client could otherwise deepen without limit.
const draftMaxDepth = 8

// draftMaxString caps any single value. Anything larger is a smuggled file, not a form field.
const draftMaxString = 8192

func sanitizeValue(v any, depth int) (any, error) {
	if depth > draftMaxDepth {
		return nil, fmt.Errorf("%w: draft nests more than %d levels deep", ErrValidation, draftMaxDepth)
	}
	switch t := v.(type) {
	case map[string]any:
		out := make(map[string]any, len(t))
		for k, val := range t {
			switch {
			case serverOwnedKeys[k]:
				continue // client-sent server keys are dropped, not an error: autosave resends what it read
			case isFileKey(k):
				out[k] = fileOmittedMarker
			case isIdentityKey(k):
				if s, ok := val.(string); ok {
					out[k] = maskTail(s)
					continue
				}
				out[k] = val
			default:
				cleaned, err := sanitizeValue(val, depth+1)
				if err != nil {
					return nil, err
				}
				out[k] = cleaned
			}
		}
		return out, nil
	case []any:
		out := make([]any, 0, len(t))
		for _, item := range t {
			cleaned, err := sanitizeValue(item, depth+1)
			if err != nil {
				return nil, err
			}
			out = append(out, cleaned)
		}
		return out, nil
	case string:
		if len(t) > draftMaxString {
			return oversizedMarker, nil
		}
		return t, nil
	default:
		return v, nil
	}
}

const (
	fileOmittedMarker = "[omitted:file]"
	oversizedMarker   = "[omitted:oversize]"
)

// fileKeys are CAC's document fields across the BN and LLC bodies. Matched on the normalised
// key, so "meansOfId", "means_of_id" and "MeansOfID" are all files.
var fileKeys = map[string]bool{
	"passport": true, "signature": true, "meansofid": true, "supportingdoc": true,
	"supportingdocument": true, "contactsignature": true, "file": true, "files": true,
	"document": true, "base64": true, "image": true, "photo": true,
}

func isFileKey(k string) bool { return fileKeys[normalizeKey(k)] }

// identityKeys never persist in the clear: only the tail is stored, and the full number is
// read from the step body and forwarded to CAC in-memory.
var identityKeyWords = []string{"bvn", "nin", "identitynumber", "identificationnumber"}

func isIdentityKey(k string) bool {
	n := normalizeKey(k)
	for _, word := range identityKeyWords {
		if strings.HasPrefix(n, word) || strings.HasSuffix(n, word) {
			return true
		}
	}
	return false
}

func normalizeKey(k string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(strings.TrimSpace(k)) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// small helpers -------------------------------------------------------------------------------

func stringField(m map[string]any, k string) string {
	if v, ok := m[k].(string); ok {
		return strings.TrimSpace(v)
	}
	return ""
}

func boolOr(m map[string]any, k string, def bool) bool {
	if v, ok := m[k].(bool); ok {
		return v
	}
	return def
}

func stringMap(m map[string]any, k string) map[string]string {
	raw, ok := m[k].(map[string]any)
	if !ok {
		return nil
	}
	out := make(map[string]string, len(raw))
	for key, v := range raw {
		if s, ok := v.(string); ok {
			out[key] = s
		}
	}
	return out
}

func notSubmitted() error {
	return fmt.Errorf("%w: the application is not submitted yet, so CAC has no transaction to answer on", ErrValidation)
}

func unknownStep(engine, step string) error {
	return fmt.Errorf("%w: %q is not a %s application step", ErrValidation, step, engine)
}

// lpRefusal is the domain-side answer to an LP/LLP request: 422 with what IS available, rather
// than a charge followed by a CAC rejection.
func lpRefusal() error {
	return fmt.Errorf("%w: %v — LP and LLP records can be looked up (the entity types are accepted on the company read), but the CAC VAS API does not offer their registration, so no amount of payment can file one",
		ErrValidation, cac.ErrLPRegistrationUnsupported)
}

// isLPFamilyWord catches a client's words for the partnership types, including the loose ones.
func isLPFamilyWord(raw string) bool {
	switch normalizeKey(raw) {
	case "lp", "limitedpartnership", "llp", "limitedliabilitypartnership":
		return true
	}
	return false
}

// partnerGuard keeps CAC's documented "partners close when review starts" refusal readable
// instead of flattening it into a 502.
func partnerGuard(err error) error {
	if errors.Is(err, cac.ErrPartnerWindow) {
		return fmt.Errorf("%w: %v", ErrConflict, err)
	}
	return registryError(err)
}

// stepResult packs one step's answer for storage in payload.result. Documents store their URL
// and name only.
func stepResult(step string, data any, doc *cac.Document) map[string]any {
	block := map[string]any{}
	if doc != nil {
		block[step] = map[string]any{"url": doc.URL, "fileName": doc.FileName, "mimeType": doc.MimeType}
		return block
	}
	if data == nil {
		return block
	}
	// Drop a document's base64 from a typed result too (the annual/VRC shapes vary).
	if d, ok := data.(cac.Document); ok {
		block[step] = map[string]any{"url": d.URL, "fileName": d.FileName, "mimeType": d.MimeType}
		return block
	}
	block[step] = data
	return block
}
