package kycverify

import (
	"context"
	"errors"
	"fmt"
	"log"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"spotlight/backend/go-common/fsm"
	"spotlight/backend/internal/platform/crypto"
	"spotlight/backend/internal/provider"
)

// Service is the KYC verification domain service (ADR-013). It composes:
//   - the pgx repository (sessions / checks / routing / webhook dedupe),
//   - the encrypted PII store + consent store,
//   - the capability gateway (routing + failover + breaker),
//   - the orchestrator (session state machine + tier elevation),
//
// depending on the provider PORTS only (via the Registry) — never a provider SDK.
// INVARIANTS enforced here:
//   - consent is REQUIRED before any check (RunCheck fails closed without it),
//   - every provider call is idempotent on client_ref,
//   - raw provider payloads are encrypted at rest (PIIStore) — never logged,
//   - object-level authz: a caller only reads/mutates their own session.
type Service struct {
	pool    *pgxpool.Pool
	repo    *Repository
	reg     *Registry
	pii     *PIIStore
	consent *ConsentStore
	orch    *Orchestrator

	adminAuditor AdminAuditor // durable review-decision audit (may be nil)

	seed          RoutingSeed // env seed, folded with DB rules per run
	facialDefault int

	// NIN/BVN ownership gate (FEATURE_KYC_OWNERSHIP_GATE). When ownershipGate is
	// true, a PASSED ID-number check is only honoured if the ID's registered
	// phone matches the account's verified phone (read via accountPhone). See
	// ownership.go.
	ownershipGate bool
	accountPhone  AccountPhoneSource

	identitySink IdentitySink // optional; persists verified name/DOB on a PASSED ID-number check
}

// AccountPhoneSource returns a user's account phone and whether it is verified,
// for the NIN/BVN ownership gate. kycverify depends only on this narrow port —
// never on the kyc package or a concrete profile type — mirroring TierElevator.
// It is satisfied by a thin adapter over user_profiles, wired in finance_routes.go.
type AccountPhoneSource interface {
	VerifiedPhone(ctx context.Context, userID string) (phone string, verified bool, err error)
}

// IdentitySink persists a provider-verified legal identity (full name, first/last
// name, ISO date of birth) to the user's profile after a PASSED ID-number
// data-match. kycverify depends only on this narrow port — never on the kyc
// package — mirroring TierElevator. It is satisfied by *kyc.Service, wired in
// finance_routes.go. A nil sink skips persistence (degraded/dev configuration).
type IdentitySink interface {
	SaveVerifiedIdentity(ctx context.Context, userID, fullName, firstName, lastName, dobISO string) error
}

// Deps bundles the KYC verification service dependencies.
type Deps struct {
	Pool     *pgxpool.Pool
	Registry *Registry
	Cipher   *crypto.Cipher
	Elevator TierElevator
	Seed     RoutingSeed
	// FacialThreshold seeds the default facial gate when a routing rule omits it.
	FacialThreshold int
	// OwnershipGate enables the NIN/BVN ownership gate (FEATURE_KYC_OWNERSHIP_GATE,
	// default off). When true, AccountPhoneSource MUST be wired — a nil source with
	// the gate on fails CLOSED (blocks), never open.
	OwnershipGate bool
	// AccountPhoneSource reads the caller's verified account phone for the gate.
	AccountPhoneSource AccountPhoneSource
	// IdentitySink persists the provider-verified name/DOB on a PASSED ID-number
	// check. Optional: nil skips persistence (the verification + tier grant still
	// stand).
	IdentitySink IdentitySink
	// AdminAuditor receives a DURABLE record of every admin review decision
	// (actor, target user, session, reason). Optional: nil leaves only the
	// structured log line, so production wiring should always set it.
	AdminAuditor AdminAuditor
}

// AdminAuditor is the narrow port onto the shared immutable audit sink. Its
// LogAction signature is identical to services.AuditService, which satisfies it.
type AdminAuditor interface {
	LogAction(actorUserID, targetUserID, action, module, resourceType, resourceID string, oldValues, newValues map[string]any, ipAddress, userAgent, severity string)
}

// NewService builds the KYC verification service.
func NewService(d Deps) *Service {
	repo := NewRepository(d.Pool)
	return &Service{
		pool:          d.Pool,
		repo:          repo,
		reg:           d.Registry,
		pii:           NewPIIStore(d.Pool, d.Cipher),
		consent:       NewConsentStore(d.Pool),
		orch:          NewOrchestrator(d.Pool, repo, d.Elevator),
		seed:          d.Seed,
		facialDefault: d.FacialThreshold,
		ownershipGate: d.OwnershipGate,
		accountPhone:  d.AccountPhoneSource,
		identitySink:  d.IdentitySink,
		adminAuditor:  d.AdminAuditor,
	}
}

// routingTable loads the admin-editable rules from the DB, folded over the env
// seed / ADR defaults, so provider swaps take effect without a redeploy.
func (s *Service) routingTable(ctx context.Context) RoutingTable {
	t, err := s.repo.LoadRoutingTable(ctx)
	if err != nil || t == nil {
		t = TableFromSeed(s.seed)
	}
	return withDevMockFallback(t, s.reg)
}

// withDevMockFallback appends the development-only mock provider to every
// enabled chain that doesn't already list it. The seeded DB rules name
// production providers only, so without this the mock registered for
// APP_ENV=development is unreachable — one provider outage then surfaces as
// "no provider available" instead of falling through to the deterministic dev
// result. Production never registers a mock port, so its chains are unchanged.
func withDevMockFallback(t RoutingTable, reg *Registry) RoutingTable {
	if reg == nil {
		return t
	}
	for ct, rule := range t {
		if !rule.Enabled || hasProvider(rule.OrderedProviders, "mock") {
			continue
		}
		if _, ok := reg.PortFor("mock", ct); !ok {
			continue
		}
		rule.OrderedProviders = append(append([]string(nil), rule.OrderedProviders...), "mock")
		t[ct] = rule
	}
	return t
}

func hasProvider(list []string, name string) bool {
	for _, p := range list {
		if p == name {
			return true
		}
	}
	return false
}

// StartSession creates a verification session for a target CBN tier (1..3).
func (s *Service) StartSession(ctx context.Context, userID string, targetTier int) (*Session, error) {
	if userID == "" {
		return nil, ErrForbidden
	}
	if targetTier < 1 || targetTier > 3 {
		return nil, ErrInvalidTier
	}
	sess, err := s.repo.CreateSession(ctx, userID, targetTier)
	if err != nil {
		return nil, err
	}
	s.audit(ctx, "kycverify.session.started", userID, sess.ID, fmt.Sprintf("tier=%d", targetTier))
	return sess, nil
}

// GetSession returns a session, enforcing object-level authz (a user only reads
// their own session).
func (s *Service) GetSession(ctx context.Context, userID, sessionID string) (*Session, []Check, error) {
	sess, err := s.repo.GetSession(ctx, sessionID)
	if err != nil {
		return nil, nil, err
	}
	if sess.UserID != userID {
		return nil, nil, ErrForbidden
	}
	// This is the endpoint K11 polls, so it is also where a row written before the
	// resolve-on-provider-failure fix can escape: a session still at TIER_PENDING
	// whose checks are all terminal would otherwise wait forever, because
	// verification is automated (ADR-PR808) and nothing else writes that row.
	// Recompute is the same idempotent domain transition the write path uses —
	// deliberately not a SQL heuristic, since "all required groups failed" needs
	// RequiredChecks (a tier-2 member who has only done ID_NUMBER is legitimately
	// still pending). Only the waiting state is reconciled; a settled session costs
	// one read. If the reconcile fails, the stored row is served unchanged.
	if sess.Status == SessTierPending {
		if resolved, rerr := s.orch.Recompute(ctx, sessionID); rerr == nil {
			sess.Status = resolved
		} else if !errors.Is(rerr, ErrIllegalTransition) {
			log.Printf("kycverify: poll reconcile session=%s: %v", sessionID, rerr)
		}
	}
	checks, err := s.repo.ListChecksForSession(ctx, sessionID)
	if err != nil {
		return nil, nil, err
	}
	return sess, checks, nil
}

// RecordConsent appends an immutable NDPA/CBN consent record for the caller.
func (s *Service) RecordConsent(ctx context.Context, userID, scope, version, ip string) (*Consent, error) {
	if userID == "" {
		return nil, ErrForbidden
	}
	if scope == "" || version == "" {
		return nil, ErrInvalidRequest
	}
	rec, err := s.consent.Record(ctx, userID, scope, version, ip)
	if err != nil {
		return nil, err
	}
	s.audit(ctx, "kycverify.consent.recorded", userID, rec.ID, "scope="+scope)
	return rec, nil
}

// RunCheck routes one check for a session:
//  1. authz: the session must belong to the caller,
//  2. CONSENT GATE (fail-closed): no consent → ErrConsentRequired,
//  3. idempotent check row on client_ref (a retry returns the stored outcome),
//  4. move the session UNVERIFIED→TIER_PENDING (guarded) on the first check,
//  5. route via the gateway (failover + breaker); persist encrypted raw payload,
//  6. guarded per-check status write + normalized result,
//  7. recompute the session via the orchestrator (may elevate the tier).
//
// The sync return is the persisted Check; a PENDING check completes later via the
// provider webhook (handler.go).
func (s *Service) RunCheck(ctx context.Context, userID, sessionID string, ct provider.KycCheckType, req provider.KycVerifyRequest) (*Check, error) {
	if userID == "" {
		return nil, ErrForbidden
	}
	if s.reg == nil {
		return nil, ErrProviderUnavailable
	}
	sess, err := s.repo.GetSession(ctx, sessionID)
	if err != nil {
		return nil, err
	}
	if sess.UserID != userID {
		return nil, ErrForbidden
	}

	// CONSENT GATE — fail closed, and SCOPE-AWARE (NDPA/CBN): biometric checks
	// require biometric consent; data checks require data-processing consent.
	has, err := s.consent.HasConsent(ctx, userID, requiredConsentScope(ct))
	if err != nil {
		return nil, err
	}
	if err := consentGate(has); err != nil {
		return nil, err
	}

	if req.ClientRef == "" {
		return nil, ErrInvalidRequest
	}

	// A higher tier must add independent evidence: refuse an ID type that already
	// passed for a lower tier, before a check row is created or a provider called.
	if ct == provider.KycIDNumber {
		if err := s.guardIDTypeReuse(ctx, userID, sess.TargetTier, req.IDType); err != nil {
			return nil, err
		}
	}

	req.UserID = userID
	req.Type = ct

	// Idempotent check row keyed by client_ref. A replay returns the stored row
	// without re-invoking the provider.
	stored, inserted, err := s.repo.InsertCheck(ctx, Check{
		SessionID: sessionID,
		UserID:    userID,
		Type:      ct,
		ClientRef: req.ClientRef,
	})
	if err != nil {
		return nil, err
	}
	if !inserted {
		if stored.UserID != userID {
			return nil, ErrForbidden
		}
		return stored, nil // idempotent replay
	}

	// First check moves the session into TIER_PENDING (guarded, idempotent).
	if sess.Status == SessUnverified && CanTransitionSession(SessUnverified, SessTierPending) {
		if err := s.repo.UpdateSessionStatus(ctx, sessionID, SessTierPending); err != nil {
			return nil, err
		}
	}

	table := s.routingTable(ctx)
	gw := NewGateway(s.reg, table)
	gr, gerr := gw.Run(ctx, ct, req)
	if gerr != nil {
		// No provider answered — record the check as FAILED (guarded) so the
		// session can resolve; never leave it dangling at INITIATED.
		reason := "no provider available"
		if errors.Is(gerr, ErrProviderTimeout) {
			reason = "providers timed out"
		}
		if terr := applyCheckTransition(stored.Status, provider.KycFailed); terr == nil {
			_ = s.repo.SetCheckStatus(ctx, stored.ID, provider.KycFailed, reason)
		}
		// Resolve the session too. Without this the row keeps the status it had
		// when the first check started (TIER_PENDING, set above) even though its
		// only check is now terminal, and the member's K11 poll waits forever on a
		// session that will never change — verification is fully automated
		// (ADR-PR808), so no human is coming to move it. Best effort: the provider
		// error is what the caller must see, and Recompute is idempotent, so the
		// next attempt re-resolves it.
		if _, rerr := s.orch.Recompute(ctx, sessionID); rerr != nil {
			log.Printf("kycverify: recompute after provider failure session=%s: %v", sessionID, rerr)
		}
		return nil, gerr
	}

	// Encrypt + store the raw provider payload (AAD = check id). Never logged.
	rawRef := ""
	if len(gr.Result.Raw) > 0 {
		ref, perr := s.pii.Put(ctx, stored.ID, userID, gr.Provider, gr.Result.Raw)
		if perr != nil {
			// Fail closed: we do not persist a result whose raw payload could not
			// be sealed (compliance — raw PII is never stored in the clear).
			return nil, perr
		}
		rawRef = ref
	}

	// NIN/BVN OWNERSHIP GATE (FEATURE_KYC_OWNERSHIP_GATE). A PASSED ID-number
	// data-match proves the ID is real, not that the caller owns it. Before the
	// status is written — upstream of both tier elevation (Recompute) and any
	// identity persistence — require the ID's registered phone to match the
	// account's verified phone. A mismatch / indeterminate state downgrades the
	// result to FAILED with a user-facing reason (masked last-4 hint on a
	// mismatch). Exempt ID types and non-PASS results are untouched. A read error
	// fails CLOSED (we never let a PASS stand when ownership could not be checked).
	ownershipProved := false
	if s.ownershipGate && ct == provider.KycIDNumber &&
		gr.Result.Status == provider.KycPassed && isPhoneBearingIDType(req.IDType) {
		phone, verified := "", false
		if s.accountPhone != nil {
			p, v, perr := s.accountPhone.VerifiedPhone(ctx, userID)
			if perr != nil {
				return nil, fmt.Errorf("kycverify: ownership gate phone lookup user=%s: %w", userID, perr)
			}
			phone, verified = p, v
		}
		before := gr.Result.Status
		gr.Result = applyOwnershipGate(gr.Result, req.IDType, phone, verified)
		if gr.Result.Status != before {
			s.audit(ctx, "kycverify.ownership.blocked", userID, stored.ID,
				fmt.Sprintf("type=%s id_type=%s", ct, req.IDType))
		}
		ownershipProved = gr.Result.Status == provider.KycPassed
	}

	if err := applyCheckTransition(stored.Status, gr.Result.Status); err != nil {
		return nil, err
	}
	stored.Provider = gr.Provider
	stored.ProviderRef = gr.Result.ProviderRef
	stored.Status = gr.Result.Status
	stored.Match = gr.Result.Match
	stored.Confidence = gr.Result.Confidence
	stored.ExtractedFields = gr.Result.ExtractedFields
	if ct == provider.KycIDNumber && req.IDType != "" {
		// Record which ID the name came from (VerifiedLegalName only trusts names
		// from ownership-checkable ID types).
		if stored.ExtractedFields == nil {
			stored.ExtractedFields = map[string]string{}
		}
		stored.ExtractedFields[idTypeField] = strings.ToLower(req.IDType)
		// Written after the provider's fields, so a provider can never set it.
		if ownershipProved {
			stored.ExtractedFields[ownershipVerifiedField] = "true"
		} else {
			delete(stored.ExtractedFields, ownershipVerifiedField)
		}
	}
	stored.Reason = gr.Result.Reason
	stored.RawPayloadRef = rawRef
	if err := s.repo.UpdateCheckResult(ctx, stored); err != nil {
		return nil, err
	}
	s.audit(ctx, "kycverify.check.completed", userID, stored.ID,
		fmt.Sprintf("type=%s provider=%s status=%s", ct, gr.Provider, stored.Status))

	// Persist the provider-verified legal identity (name + DOB) on a PASSED
	// ID-number data-match — SOURCED FROM THE PROVIDER RESPONSE, never from user
	// input (the KYC form no longer collects name/DOB). Best-effort and
	// non-fatal: a storage hiccup must not fail an otherwise-successful
	// verification, and the value self-heals on the next PASSED check. The PII
	// itself is never logged.
	if ct == provider.KycIDNumber && stored.Status == provider.KycPassed && s.identitySink != nil {
		if vi, ok := ExtractVerifiedIdentity(gr.Result.ExtractedFields); ok {
			if serr := s.identitySink.SaveVerifiedIdentity(ctx, userID, vi.FullName, vi.FirstName, vi.LastName, vi.DOB); serr != nil {
				log.Printf("kycverify: persist verified identity user=%s check=%s: %v", userID, stored.ID, serr)
			}
		}
	}

	if _, err := s.orch.Recompute(ctx, sessionID); err != nil {
		// The check itself is persisted; surface the orchestration error so the
		// caller can retry (Recompute is idempotent).
		log.Printf("kycverify: recompute session=%s: %v", sessionID, err)
		return stored, err
	}
	return s.repo.GetCheck(ctx, stored.ID)
}

// ListRoutingRules returns the current routing rules for the admin console.
func (s *Service) ListRoutingRules(ctx context.Context) ([]RoutingRule, error) {
	return s.repo.ListRoutingRules(ctx)
}

// UpdateRoutingRule persists an admin edit to a routing rule.
func (s *Service) UpdateRoutingRule(ctx context.Context, actorID string, rule RoutingRule) error {
	if err := s.repo.UpsertRoutingRule(ctx, rule); err != nil {
		return err
	}
	s.audit(ctx, "kycverify.admin.routing_updated", actorID, string(rule.CheckType), fmt.Sprintf("providers=%v", rule.OrderedProviders))
	return nil
}

// consentGate is the pure fail-closed consent check: a check may only run when
// consent has been recorded. Extracted so the gate is unit-testable without a DB.
func consentGate(hasConsent bool) error {
	if !hasConsent {
		return ErrConsentRequired
	}
	return nil
}

// requiredConsentScope maps a check type to the consent scope it requires
// (NDPA/CBN purpose-binding). Biometric captures need biometric consent; data
// lookups need data-processing consent. These strings match what the mobile
// consent screen records (kyc-biometric / kyc-data-processing).
func requiredConsentScope(ct provider.KycCheckType) string {
	switch ct {
	case provider.KycIDFacial, provider.KycLiveness:
		return "kyc-biometric"
	default: // ID_NUMBER, DOCUMENT, AML
		return "kyc-data-processing"
	}
}

// audit emits a structured, log-style audit line. NEVER logs PII (BVN/NIN/
// selfies/document images). Only ids, types, statuses, provider names.
func (s *Service) audit(_ context.Context, event, userID, id, detail string) {
	log.Printf("audit kycverify event=%s user=%s id=%s detail=%s", event, userID, id, detail)
}

// Domain errors for the KYC verification gateway. The handler maps these to HTTP
// status codes (handler.go).
var (
	// ErrForbidden — object-level authz: caller does not own the resource. 403.
	ErrForbidden = errors.New("kycverify: not authorized for this resource")
	// ErrConsentRequired — a check was attempted before consent was recorded. 403.
	ErrConsentRequired = errors.New("kycverify: NDPA/CBN consent required before verification")
	// ErrNoProvider — the routing chain for a check type has no usable provider. 503.
	ErrNoProvider = errors.New("kycverify: no provider available for check type")
	// ErrProviderTimeout — every provider in the chain ran out of its time slice.
	// Distinct from ErrNoProvider so logs/reason text say "slow", not "absent". 503.
	ErrProviderTimeout = errors.New("kycverify: verification providers timed out")
	// ErrProviderUnavailable — the gateway/registry is not configured. 503.
	ErrProviderUnavailable = errors.New("kycverify: provider gateway not configured")
	// ErrInvalidTier — target tier outside the 1..3 CBN range. 400.
	ErrInvalidTier = errors.New("kycverify: target tier must be between 1 and 3")
	// ErrNotFound — no session/check row for the lookup. 404.
	ErrNotFound = errors.New("kycverify: not found")
	// ErrIllegalTransition — a guarded state transition was rejected. 409.
	ErrIllegalTransition = errors.New("kycverify: illegal state transition")
	// ErrInvalidRequest — malformed / missing required field. 400.
	ErrInvalidRequest = errors.New("kycverify: invalid request")
)

// ReviewCase is the admin review-queue projection: a session plus its checks.
type ReviewCase struct {
	Session Session `json:"session"`
	Checks  []Check `json:"checks"`
}

// SessionStatus is the verification-session lifecycle (matches DB CHECK).
type SessionStatus string

const (
	SessUnverified   SessionStatus = "UNVERIFIED"
	SessTierPending  SessionStatus = "TIER_PENDING"
	SessTierVerified SessionStatus = "TIER_VERIFIED"
	SessTierFailed   SessionStatus = "TIER_FAILED"
	SessNeedsReview  SessionStatus = "NEEDS_REVIEW"
	SessApproved     SessionStatus = "APPROVED"
	SessRejected     SessionStatus = "REJECTED"
)

// Session is a user's attempt to reach a target CBN tier.
type Session struct {
	ID         string        `json:"id"`
	UserID     string        `json:"user_id"`
	TargetTier int           `json:"target_tier"`
	Status     SessionStatus `json:"status"`
	CreatedAt  time.Time     `json:"created_at"`
	UpdatedAt  time.Time     `json:"updated_at"`
}

// Check is the normalized result of one provider check (persisted).
type Check struct {
	ID              string                  `json:"id"`
	SessionID       string                  `json:"session_id"`
	UserID          string                  `json:"user_id"`
	Type            provider.KycCheckType   `json:"type"`
	Provider        string                  `json:"provider"`
	ProviderRef     string                  `json:"provider_ref"`
	ClientRef       string                  `json:"client_ref"`
	Status          provider.KycCheckStatus `json:"status"`
	Match           bool                    `json:"match"`
	Confidence      float64                 `json:"confidence"`
	ExtractedFields map[string]string       `json:"extracted_fields"`
	// MatchedName/MatchedDob are the provider-verified identity fields echoed to
	// the member on an ID-number data-match so the app can DISPLAY them and the
	// user's Continue affirms the returned value. The raw extracted_fields map
	// stays withheld.
	MatchedName   string    `json:"matched_name,omitempty"`
	MatchedDob    string    `json:"matched_dob,omitempty"`
	Reason        string    `json:"reason"`
	RawPayloadRef string    `json:"raw_payload_ref,omitempty"`
	CreatedAt     time.Time `json:"created_at"`
	UpdatedAt     time.Time `json:"updated_at"`
}

// Consent is an NDPA/CBN consent record captured before any check.
type Consent struct {
	ID        string    `json:"id"`
	UserID    string    `json:"user_id"`
	Scope     string    `json:"scope"`
	Version   string    `json:"version"`
	GrantedAt time.Time `json:"granted_at"`
	IP        string    `json:"ip,omitempty"`
}

// Pure webhook-pipeline decision logic (no DB, no network). The webhook handler
// applies these decisions; keeping them pure makes the dedupe rule + terminal
// mapping independently unit-testable (pure, no I/O).

// DedupeDecision is the pure outcome of the dedupe step. The handler INSERTs into
// webhook_event ON CONFLICT (provider,event_id) DO NOTHING; rowsInserted reports
// whether this delivery was new (1) or a redelivery (0).
type DedupeDecision struct {
	// Process is true only for a first-seen event (rowsInserted == 1).
	Process bool
	// AckNoOp is true for a redelivery — ACK 200 with no domain effect.
	AckNoOp bool
}

// DecideDedupe turns the INSERT … ON CONFLICT row count into a process/ack
// decision. Exactly one delivery of a given (provider,event_id) processes; every
// redelivery is a benign ACK no-op (idempotent).
func DecideDedupe(rowsInserted int64) DedupeDecision {
	if rowsInserted >= 1 {
		return DedupeDecision{Process: true}
	}
	return DedupeDecision{AckNoOp: true}
}

// TerminalDecision is the pure outcome of mapping a normalized webhook status to
// a check transition target.
type TerminalDecision struct {
	// Apply is true when the webhook carries a terminal status to persist.
	Apply bool
	// Target is the terminal check status to transition to (valid iff Apply).
	Target provider.KycCheckStatus
}

// DecideTerminal maps a normalized webhook status onto a terminal transition. A
// still-pending status (PENDING/INITIATED/empty) is a no-op (Apply=false) — the
// check stays PENDING until an authoritative terminal event arrives.
//
// Policy (ADR-PR808): verification is fully automated via Dojah/other providers;
// there is no admin review surface. A webhook REVIEW signal is therefore treated
// as a terminal FAILED, so the user can retry rather than wait on a human.
func DecideTerminal(status provider.KycCheckStatus) TerminalDecision {
	switch status {
	case provider.KycPassed, provider.KycFailed:
		return TerminalDecision{Apply: true, Target: status}
	case provider.KycReview:
		return TerminalDecision{Apply: true, Target: provider.KycFailed}
	default:
		return TerminalDecision{Apply: false}
	}
}

// Capability routing + failover (pure). The resolver returns the ordered
// provider list for a check type; the gateway walks it, advancing to the next
// provider on adapter error or open circuit breaker. Rules are seeded from env
// and are admin-editable (kyc_routing_rule) — swapping a provider is config-only.

// RoutingRule is one admin-editable rule.
type RoutingRule struct {
	CheckType        provider.KycCheckType `json:"check_type"`
	OrderedProviders []string              `json:"ordered_providers"`
	Threshold        int                   `json:"threshold"`
	Enabled          bool                  `json:"enabled"`
}

// RoutingTable maps each check type to its rule.
type RoutingTable map[provider.KycCheckType]RoutingRule

// DefaultRoutingTable is the ADR-013 §1 default (used when the DB has no rows and
// no env override is present).
func DefaultRoutingTable() RoutingTable {
	return RoutingTable{
		provider.KycIDNumber: {CheckType: provider.KycIDNumber, OrderedProviders: []string{"dojah", "youverify", "mock"}, Threshold: 70, Enabled: true},
		provider.KycIDFacial: {CheckType: provider.KycIDFacial, OrderedProviders: []string{"dojah", "smileid", "mock"}, Threshold: 70, Enabled: true},
		provider.KycLiveness: {CheckType: provider.KycLiveness, OrderedProviders: []string{"dojah", "smileid", "mock"}, Threshold: 70, Enabled: true},
		provider.KycDocument: {CheckType: provider.KycDocument, OrderedProviders: []string{"dojah", "smileid", "mock"}, Threshold: 70, Enabled: true},
		provider.KycAML:      {CheckType: provider.KycAML, OrderedProviders: []string{"dojah", "youverify", "mock"}, Threshold: 70, Enabled: true},
	}
}

// parseOrder turns "youverify,dojah" into ["youverify","dojah"], trimming blanks.
func parseOrder(csv string) []string {
	parts := strings.Split(csv, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if s := strings.TrimSpace(p); s != "" {
			out = append(out, strings.ToLower(s))
		}
	}
	return out
}

// RoutingSeed carries the env-provided order strings (from config).
type RoutingSeed struct {
	IDNumber, IDFacial, Liveness, Document, AML string
	Threshold                                   int
}

// TableFromSeed builds a routing table from env seed strings, falling back to the
// ADR default for any check whose seed is empty.
func TableFromSeed(s RoutingSeed) RoutingTable {
	t := DefaultRoutingTable()
	th := s.Threshold
	if th <= 0 {
		th = 70
	}
	set := func(ct provider.KycCheckType, csv string) {
		if order := parseOrder(csv); len(order) > 0 {
			t[ct] = RoutingRule{CheckType: ct, OrderedProviders: order, Threshold: th, Enabled: true}
		} else {
			r := t[ct]
			r.Threshold = th
			t[ct] = r
		}
	}
	set(provider.KycIDNumber, s.IDNumber)
	set(provider.KycIDFacial, s.IDFacial)
	set(provider.KycLiveness, s.Liveness)
	set(provider.KycDocument, s.Document)
	set(provider.KycAML, s.AML)
	return t
}

// Resolve returns the ordered provider chain for a check type. Disabled rules and
// unknown types yield an empty chain (the gateway then reports no-provider).
func (t RoutingTable) Resolve(ct provider.KycCheckType) []string {
	r, ok := t[ct]
	if !ok || !r.Enabled {
		return nil
	}
	return r.OrderedProviders
}

// ThresholdFor returns the PASS/REVIEW confidence gate for a check type.
func (t RoutingTable) ThresholdFor(ct provider.KycCheckType) int {
	if r, ok := t[ct]; ok && r.Threshold > 0 {
		return r.Threshold
	}
	return 70
}

// TierElevator elevates a user's KYC tier. The kycverify package depends only on
// this narrow shape (never on the kyc package's concrete *Service / Profile type)
// so it stays decoupled and independently testable. It is satisfied by a thin
// adapter over *kyc.Service.Approve, wired in finance_routes.go (which UPDATEs
// user_profiles.kyc_tier/kyc_status + emits a kyc_events audit).
type TierElevator interface {
	ElevateTier(ctx context.Context, userID string, newTier int, actorID *string) error
}

// Orchestrator recomputes a session's status from its checks and drives the
// session state machine, elevating the user's tier ONLY when the full required
// check set for the target tier has passed (ResolveSessionStatus == TIER_VERIFIED).
// Every session write is guarded by CanTransitionSession.
type Orchestrator struct {
	pool     *pgxpool.Pool
	repo     *Repository
	elevator TierElevator
}

// NewOrchestrator builds the orchestrator. elevator may be nil (tier elevation
// is then skipped and logged — the session still resolves to TIER_VERIFIED, but
// the profile is not upgraded; this is only a degraded/dev configuration).
func NewOrchestrator(pool *pgxpool.Pool, repo *Repository, elevator TierElevator) *Orchestrator {
	return &Orchestrator{pool: pool, repo: repo, elevator: elevator}
}

// Recompute reloads the session's status-by-type, resolves the new session
// status, applies the guarded transition, and (only on TIER_VERIFIED) elevates
// the user's tier. Idempotent: a session already at the resolved status is a
// no-op. Returns the resolved status.
func (o *Orchestrator) Recompute(ctx context.Context, sessionID string) (SessionStatus, error) {
	sess, err := o.repo.GetSession(ctx, sessionID)
	if err != nil {
		return "", err
	}
	byType, err := o.repo.StatusByType(ctx, sessionID)
	if err != nil {
		return "", err
	}

	resolved := ResolveSessionStatus(sess.TargetTier, byType)

	// No change → nothing to persist (idempotent replay).
	if resolved == sess.Status {
		return resolved, nil
	}

	// A retried check that now passes resolves a failed session straight to
	// TIER_VERIFIED, which the graph only expresses as a retry hop
	// (TIER_FAILED → TIER_PENDING) followed by the pass. Write the hop first;
	// without it a member who mistyped once can never recover on that session —
	// every later attempt answered 409 illegal state transition.
	if hop, ok := retryHopBefore(sess.Status, resolved); ok {
		if err := o.repo.UpdateSessionStatus(ctx, sessionID, hop); err != nil {
			return "", err
		}
		o.audit(ctx, "kycverify.session.transition", sess.UserID, sessionID, string(hop))
		sess.Status = hop
	}

	// An unexpected edge is a hard error, never a silent skip — illegal
	// orchestration is caught, not swallowed.
	if !CanTransitionSession(sess.Status, resolved) {
		return "", fmt.Errorf("%w: session %s→%s", ErrIllegalTransition, sess.Status, resolved)
	}

	if err := o.repo.UpdateSessionStatus(ctx, sessionID, resolved); err != nil {
		return "", err
	}
	o.audit(ctx, "kycverify.session.transition", sess.UserID, sessionID, string(resolved))

	// Tier elevation happens ONLY here and ONLY on TIER_VERIFIED.
	if resolved == SessTierVerified {
		if err := o.elevate(ctx, sess.UserID, sess.TargetTier, nil); err != nil {
			// The profile UPDATE is idempotent and self-heals — surface the
			// error so the caller retries rather than claiming verified.
			return resolved, fmt.Errorf("kycverify: tier elevation for user=%s tier=%d: %w", sess.UserID, sess.TargetTier, err)
		}
	}
	return resolved, nil
}

// elevate raises the user's tier via the injected elevator, guarded by a nil
// check. It is only ever called from a TIER_VERIFIED branch above.
func (o *Orchestrator) elevate(ctx context.Context, userID string, tier int, actorID *string) error {
	if o.elevator == nil {
		log.Printf("kycverify: tier elevator not configured — user=%s reached tier %d but profile NOT upgraded", userID, tier)
		return nil
	}
	if err := o.elevator.ElevateTier(ctx, userID, tier, actorID); err != nil {
		return err
	}
	o.audit(ctx, "kycverify.tier.elevated", userID, "", fmt.Sprintf("tier=%d", tier))
	return nil
}

// applyCheckTransition guards a per-check status change before persisting. Used by
// the webhook + admin review paths. A same-status write is idempotent; an illegal
// edge is ErrIllegalTransition.
func applyCheckTransition(from, to provider.KycCheckStatus) error {
	if !CanTransitionCheck(from, to) {
		return fmt.Errorf("%w: check %s→%s", ErrIllegalTransition, from, to)
	}
	return nil
}

// audit emits a structured, log-style audit line. Never logs PII.
func (o *Orchestrator) audit(_ context.Context, event, userID, id, detail string) {
	log.Printf("audit kycverify event=%s user=%s id=%s detail=%s", event, userID, id, detail)
}

// Guarded state machines (pure logic — no DB/network, unit-tested). Illegal
// transitions are structurally blocked; a tier never elevates without its full
// required check set passing.

// checkTransitions is the allowed per-check status graph.
//
//	INITIATED → PENDING → PASSED | FAILED | REVIEW  (terminal)
var checkTransitions = fsm.Table[provider.KycCheckStatus]{
	provider.KycInitiated: fsm.Set(provider.KycPending, provider.KycPassed, provider.KycFailed, provider.KycReview),
	provider.KycPending:   fsm.Set(provider.KycPassed, provider.KycFailed, provider.KycReview),
	provider.KycPassed:    nil,                                             // terminal
	provider.KycFailed:    nil,                                             // terminal
	provider.KycReview:    fsm.Set(provider.KycPassed, provider.KycFailed), // admin resolves a review
}

// CanTransitionCheck reports whether a check may move from → to.
func CanTransitionCheck(from, to provider.KycCheckStatus) bool {
	if from == to {
		return true // idempotent re-write of the same terminal status
	}
	return checkTransitions[from][to]
}

// sessionTransitions is the allowed session status graph.
var sessionTransitions = fsm.Table[SessionStatus]{
	SessUnverified:   fsm.Set(SessTierPending),
	SessTierPending:  fsm.Set(SessTierVerified, SessTierFailed, SessNeedsReview),
	SessNeedsReview:  fsm.Set(SessApproved, SessRejected, SessTierVerified, SessTierFailed),
	SessTierFailed:   fsm.Set(SessTierPending), // retry
	SessRejected:     fsm.Set(SessTierPending), // retry after rejection
	SessTierVerified: nil,                      // terminal (for this target tier)
	SessApproved:     nil,
}

// retryHopBefore names the intermediate status a session has to be written to
// before it can reach `resolved`. The graph treats a retry as TIER_FAILED →
// TIER_PENDING, so a check that fails and is then re-run successfully resolves
// to TIER_VERIFIED through that hop rather than in one jump.
func retryHopBefore(from, resolved SessionStatus) (SessionStatus, bool) {
	if resolved != SessTierVerified {
		return "", false
	}
	switch from {
	case SessTierFailed, SessRejected:
		return SessTierPending, true
	default:
		return "", false
	}
}

// CanTransitionSession reports whether a session may move from → to.
func CanTransitionSession(from, to SessionStatus) bool {
	if from == to {
		return true
	}
	return sessionTransitions[from][to]
}

// RequiredChecks returns the check groups a target tier needs. Each inner group
// is an OR-set: at least one check in the group must PASS. All groups must be
// satisfied for the tier (§3 CBN model).
//
//	Tier 1: ID_NUMBER
//	Tier 2: Tier 1 + (ID_FACIAL OR LIVENESS)
//	Tier 3: Tier 2 + DOCUMENT + AML
func RequiredChecks(targetTier int) [][]provider.KycCheckType {
	switch targetTier {
	case 1:
		return [][]provider.KycCheckType{{provider.KycIDNumber}}
	case 2:
		return [][]provider.KycCheckType{
			{provider.KycIDNumber},
			{provider.KycIDFacial, provider.KycLiveness},
		}
	case 3:
		return [][]provider.KycCheckType{
			{provider.KycIDNumber},
			{provider.KycIDFacial, provider.KycLiveness},
			{provider.KycDocument},
			{provider.KycAML},
		}
	default:
		return nil
	}
}

// ResolveSessionStatus computes the session status from the current check
// statuses for a target tier. Precedence:
//   - any relevant check in REVIEW → NEEDS_REVIEW (human decides)
//   - every required group has a PASSED check → TIER_VERIFIED
//   - a required group is impossible (all its checks FAILED, none pending/review)
//     → TIER_FAILED
//   - otherwise → TIER_PENDING
//
// statusByType is the best-known status per check type in the session.
func ResolveSessionStatus(targetTier int, statusByType map[provider.KycCheckType]provider.KycCheckStatus) SessionStatus {
	groups := RequiredChecks(targetTier)
	if len(groups) == 0 {
		return SessUnverified
	}

	// Legacy rows may still carry REVIEW from before the automated policy
	// landed (ADR-PR808). Treat them as failed so the user retries fresh
	// instead of waiting for a human who no longer exists.
	for _, g := range groups {
		for _, ct := range g {
			if statusByType[ct] == provider.KycReview {
				return SessTierFailed
			}
		}
	}

	allGroupsPassed := true
	anyGroupImpossible := false
	for _, g := range groups {
		groupPassed := false
		groupCanStillPass := false
		for _, ct := range g {
			switch statusByType[ct] {
			case provider.KycPassed:
				groupPassed = true
			case provider.KycInitiated, provider.KycPending, "":
				groupCanStillPass = true
			}
		}
		if !groupPassed {
			allGroupsPassed = false
			if !groupCanStillPass {
				anyGroupImpossible = true // every option in the group failed
			}
		}
	}

	switch {
	case allGroupsPassed:
		return SessTierVerified
	case anyGroupImpossible:
		return SessTierFailed
	default:
		return SessTierPending
	}
}

// GateFacial applies the confidence threshold to a facial/document result:
// at/above threshold with a match → PASSED; anything else → FAILED (the user
// can retry).
//
// Policy (ADR-PR808): verification is fully automated via Dojah; there is no
// admin review surface, so a positive-but-low score is no longer parked in
// REVIEW — it is a hard FAIL that the user retries from scratch.
func GateFacial(match bool, confidence float64, threshold int) provider.KycCheckStatus {
	if match && confidence >= float64(threshold) {
		return provider.KycPassed
	}
	return provider.KycFailed
}

// OpenReviewCaseID is retained for the per-user admin snapshot API shape, but
// always returns no case now that verification is fully automated and there
// are no admin review cases to link to (ADR-PR808).
func (s *Service) OpenReviewCaseID(_ context.Context, _ string) (string, bool, error) {
	return "", false, nil
}
