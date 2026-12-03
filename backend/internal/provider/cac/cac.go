// Package cac abstracts the Nigerian Corporate Affairs Commission (CAC) business
// registry behind a single provider-agnostic port, BusinessRegistryProvider. The
// domain (internal/business) depends ONLY on this port — no CAC HTTP/DTO detail
// ever leaks into the money-path service (iron rule: no vendor SDK in domain logic).
// Two concrete implementations are provided:
//   - httpProvider    — a real HTTP client for the CAC "VAS Validation API"
//     (https://documenter.getpostman.com/view/54596520/2sBY4VJcUc,
//     published 2026-08-05). Every request carries the credential in the
//     documented X_API_KEY header — NOT Authorization: Bearer — and every
//     validation endpoint is a POST to {base}/api/vas/validation/... . The
//     RC/BN lookup ("GET COMPANY BY RC NUMBER") is confirmed by that
//     collection and asserted in cac_vas_wire_test.go. The name-search,
//     reservation, registration and status paths are NOT in it (it is a
//     validation-only product), so those four keep their TODO(cac-vas)
//     markers and must be confirmed against the registration-side docs
//     before they are relied on.
//     Base URLs per the collection: staging https://vasapp.oasisproducts.ng,
//     production https://vasapp.cac.gov.ng (host is `vasapp`).
//   - sandboxProvider — a deterministic stub used when credentials are absent AND
//     Config.AllowSandbox is true, so dev/CI stay offline-functional. NEVER used
//     when creds are set.
//   - disabledProvider — fail-closed stub selected when credentials are absent and
//     AllowSandbox is false (production). Every call returns ErrUnavailable so a
//     misconfigured prod deployment can never fabricate "verified" CAC identities
//     that satisfy the merchant-upgrade gate.
//
// New(cfg) picks the implementation: httpProvider when a base URL AND api key are
// configured; else sandboxProvider when AllowSandbox; else disabledProvider.

package cac

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"spotlight/backend/go-common/cryptox"
	"spotlight/backend/go-common/strutil"
	"spotlight/backend/go-common/timeutil"
	"strings"
	"time"
)

// Availability is the result of a proposed-name search.
type Availability struct {
	Available   bool     `json:"available"`
	Status      string   `json:"status"` // "available" | "taken" | "restricted" | "review"
	Reason      string   `json:"reason,omitempty"`
	Suggestions []string `json:"suggestions,omitempty"`
}

// Applicant is the party reserving a proposed name.
type Applicant struct {
	FullName string
	Email    string
	Phone    string
	Address  string
}

// Reservation is a successful name reservation (CAC availability code).
type Reservation struct {
	Ref       string    `json:"ref"`
	ExpiresAt time.Time `json:"expires_at"`
}

// Proprietor is one owner/partner/director attached to a registration.
type Proprietor struct {
	FullName string
	Role     string // proprietor | partner | director | trustee | shareholder
	BVN      string // PII — forwarded to CAC only, never logged
	NIN      string // PII — forwarded to CAC only, never logged
	SharePct int
	Phone    string
	Email    string
}

// EntityType is the registrable entity classification.
type EntityType string

const (
	EntityBusinessName        EntityType = "business_name"
	EntityCompany             EntityType = "company"
	EntityIncorporatedTrustee EntityType = "incorporated_trustee"
)

// RegistrationRequest carries everything CAC needs to open a registration.
type RegistrationRequest struct {
	EntityType     EntityType
	ProposedName   string
	LineOfBusiness string
	ReservationRef string
	Address        string
	Objects        string   // nature/objects of the business
	DocumentRefs   []string // storage refs for uploaded supporting docs
	Proprietors    []Proprietor
	FeeKobo        int64 // registration fee (₦15,000 = 1_500_000 kobo), forwarded in the CAC payload
}

// Submission is the accepted-registration handle returned by CAC.
type Submission struct {
	Ref    string `json:"ref"`
	Status string `json:"status"` // submitted | under_review | registered | rejected
}

// RegistrationStatus is the polled state of a submitted registration.
type RegistrationStatus struct {
	State          string `json:"state"` // submitted | under_review | registered | rejected | failed
	RCOrBNNumber   string `json:"rc_or_bn_number,omitempty"`
	Reason         string `json:"reason,omitempty"`
	RegisteredName string `json:"registered_name,omitempty"`
	CertificateURL string `json:"certificate_url,omitempty"` // downloadable CAC certificate, when registered
}

// EntityVerification is a lookup of an EXISTING registered business. Field names
// follow the documented `data` object of POST /api/vas/validation/company/rc.
type EntityVerification struct {
	Found          bool     `json:"found"`
	Name           string   `json:"name,omitempty"`          // data.entity_name
	Status         string   `json:"status,omitempty"`        // data.entity_status (ACTIVE | ...)
	Type           string   `json:"type,omitempty"`          // data.entity_type (BUSINESS_NAME | BUSINESS_NAME_FIRM | COMPANY | ...)
	RegisteredAt   string   `json:"registered_at,omitempty"` // data.registration_date, e.g. "Wed Jul 26 12:32:04 GMT 2023"
	LineOfBusiness []string `json:"line_of_business,omitempty"`
}

// BusinessRegistryProvider is the port the domain depends on. Implementations
// must be safe for concurrent use, must apply timeouts, must return typed errors,
// and must NEVER panic.
type BusinessRegistryProvider interface {
	CheckNameAvailability(ctx context.Context, proposedName, lineOfBusiness string) (Availability, error)
	ReserveName(ctx context.Context, proposedName string, applicant Applicant) (Reservation, error)
	SubmitRegistration(ctx context.Context, req RegistrationRequest) (Submission, error)
	GetRegistrationStatus(ctx context.Context, ref string) (RegistrationStatus, error)
	VerifyEntity(ctx context.Context, rcOrBnNumber string) (EntityVerification, error)
	Name() string
}

// ErrUnavailable is returned by disabledProvider on every call — CAC credentials
// are absent and the sandbox fallback is not allowed (production). Callers should
// map it to 503 Service Unavailable: a missing integration is a deployment
// misconfiguration, NOT a license to fabricate registry answers.
var ErrUnavailable = errors.New("cac: provider not configured")

// ErrUnauthorized and ErrForbidden split the gateway's two refusals, which need
// different operator actions. Measured live on 2026-12-03: the staging host
// (vasapp.oasisproducts.ng) answers 401 for every credential we hold, while the
// production host (vasapp.cac.gov.ng) answers 403 "permission denied" on the
// documented company/rc path and 404 "service not found" on an invented path — the
// 401 baseline applies only when X_API_KEY is absent or empty. Because auth runs
// before the service lookup, that 403 means the credential authenticated and the
// account behind it is not entitled to the validation service.
//
//	401 → the credential is wrong for that host (get the right key, or point
//	      CAC_VAS_BASE_URL at the host that issued it).
//	403 → the key is real; CAC/Oasis must enable the requested validation service.
var (
	ErrUnauthorized = errors.New("cac: credential rejected by gateway (401) — wrong key for this host")
	ErrForbidden    = errors.New("cac: validation service not entitled for this key (403) — ask CAC/Oasis to enable it")
)

// Config is the config-driven construction input (mirrors sibling provider creds).
type Config struct {
	BaseURL        string // CAC VAS API root, e.g. https://vas.cac.gov.ng/api
	APIKey         string // Bearer / consumer key
	ConsumerSecret string // HMAC signing secret (request signature)
	Timeout        time.Duration
	// AllowSandbox permits the deterministic sandbox fallback when BaseURL/APIKey
	// are absent. MUST be false in production: the sandbox fabricates "verified"
	// entities and SBX-* refs, and a fabricated verification satisfies the
	// merchant-upgrade gate (business.Service.HasVerifiedBusiness). The zero value
	// fails closed — a caller that forgets gets disabledProvider, not sandbox.
	AllowSandbox bool
}

// New returns the HTTP provider when a base URL AND api key are configured;
// otherwise the deterministic sandbox provider when AllowSandbox is set
// (offline dev/CI); otherwise the fail-closed disabledProvider (production with
// missing credentials).
func New(cfg Config) BusinessRegistryProvider {
	if strings.TrimSpace(cfg.BaseURL) != "" && strings.TrimSpace(cfg.APIKey) != "" {
		to := cfg.Timeout
		if to == 0 {
			to = 30 * time.Second
		}
		// The documented base URL is an origin; the /api/vas/validation prefix is
		// part of every path in the collection. A base configured as ".../api" (the
		// shape an earlier field comment suggested) would produce /api/api/... and
		// 404 on every call, so the redundant suffix is trimmed here.
		base := strings.TrimRight(strings.TrimSpace(cfg.BaseURL), "/")
		base = strings.TrimSuffix(base, "/api")
		return &httpProvider{
			baseURL:        base,
			apiKey:         strings.TrimSpace(cfg.APIKey),
			consumerSecret: cfg.ConsumerSecret,
			httpClient:     &http.Client{Timeout: to},
		}
	}
	if cfg.AllowSandbox {
		return &sandboxProvider{}
	}
	log.Println("[cac] WARN: no CAC credential (CAC_API_KEY / CAC_VAS_API_KEY) or base URL (CAC_VAS_BASE_URL) configured and sandbox fallback disallowed — provider DISABLED (fail-closed); verify/name-reserve/registration return 503 until credentials are configured")
	return &disabledProvider{}
}

type httpProvider struct {
	baseURL        string
	apiKey         string
	consumerSecret string
	httpClient     *http.Client
}

func (c *httpProvider) Name() string { return "cac-vas" }

func (c *httpProvider) CheckNameAvailability(ctx context.Context, proposedName, lineOfBusiness string) (Availability, error) {
	// TODO(cac-vas): confirm path + payload against https://vas.cac.gov.ng accredited docs.
	body := map[string]any{
		"proposed_name":    proposedName,
		"line_of_business": lineOfBusiness,
	}
	var data struct {
		Available   bool     `json:"available"`
		State       string   `json:"status"` // CAC data.status, e.g. "available"|"taken"
		Reason      string   `json:"reason"`
		Suggestions []string `json:"suggestions"`
	}
	if err := c.post(ctx, "/name-search", body, &data); err != nil {
		return Availability{}, err
	}
	state := data.State
	if state == "" {
		if data.Available {
			state = "available"
		} else {
			state = "taken"
		}
	}
	return Availability{
		Available:   data.Available,
		Status:      state,
		Reason:      data.Reason,
		Suggestions: data.Suggestions,
	}, nil
}

func (c *httpProvider) ReserveName(ctx context.Context, proposedName string, applicant Applicant) (Reservation, error) {
	// TODO(cac-vas): confirm path + payload against https://vas.cac.gov.ng accredited docs.
	body := map[string]any{
		"proposed_name":     proposedName,
		"applicant_name":    applicant.FullName,
		"applicant_email":   applicant.Email,
		"applicant_phone":   applicant.Phone,
		"applicant_address": applicant.Address,
	}
	var data struct {
		Ref       string `json:"reservation_ref"`
		ExpiresAt string `json:"expires_at"`
	}
	if err := c.post(ctx, "/name-reservation", body, &data); err != nil {
		return Reservation{}, err
	}
	if data.Ref == "" {
		return Reservation{}, errors.New("cac: reserve name: empty reservation reference")
	}
	exp, _ := timeutil.ParseTime(data.ExpiresAt)
	if exp.IsZero() {
		exp = time.Now().Add(60 * 24 * time.Hour) // CAC availability codes are long-lived; refresh on confirm
	}
	return Reservation{Ref: data.Ref, ExpiresAt: exp}, nil
}

func (c *httpProvider) SubmitRegistration(ctx context.Context, req RegistrationRequest) (Submission, error) {
	// TODO(cac-vas): confirm path + payload (proprietor identity block, documents,
	// objects, reservation linkage) against https://vas.cac.gov.ng accredited docs.
	props := make([]map[string]any, 0, len(req.Proprietors))
	for _, p := range req.Proprietors {
		props = append(props, map[string]any{
			"full_name": p.FullName,
			"role":      p.Role,
			"bvn":       p.BVN, // PII — sent to CAC only, never logged
			"nin":       p.NIN, // PII — sent to CAC only, never logged
			"share_pct": p.SharePct,
			"phone":     p.Phone,
			"email":     p.Email,
		})
	}
	body := map[string]any{
		"entity_type":      string(req.EntityType),
		"proposed_name":    req.ProposedName,
		"line_of_business": req.LineOfBusiness,
		"reservation_ref":  req.ReservationRef,
		"address":          req.Address,
		"objects":          req.Objects,
		"documents":        req.DocumentRefs,
		"proprietors":      props,
		// Registration fee included in the submission payload (kobo + naira for
		// providers that expect either). TODO(cac-vas): confirm the exact fee field name.
		"registration_fee_kobo":  req.FeeKobo,
		"registration_fee_naira": req.FeeKobo / 100,
	}
	var data struct {
		Ref    string `json:"registration_ref"`
		State  string `json:"state"`
		Status string `json:"status"`
	}
	if err := c.post(ctx, "/registrations", body, &data); err != nil {
		return Submission{}, err
	}
	if data.Ref == "" {
		return Submission{}, errors.New("cac: submit registration: empty registration reference")
	}
	state := strutil.FirstNonBlank(data.State, data.Status, "submitted")
	return Submission{Ref: data.Ref, Status: normalizeState(state)}, nil
}

func (c *httpProvider) GetRegistrationStatus(ctx context.Context, ref string) (RegistrationStatus, error) {
	// TODO(cac-vas): confirm path + response against https://vas.cac.gov.ng accredited docs.
	var data struct {
		State          string `json:"status"` // CAC data.status
		RCOrBNNumber   string `json:"rc_number"`
		Name           string `json:"company_name"`
		Reason         string `json:"reason"`
		CertificateURL string `json:"certificate_url"`
		CertificateAlt string `json:"certificate"`
	}
	if err := c.get(ctx, "/registrations/"+ref, &data); err != nil {
		return RegistrationStatus{}, err
	}
	return RegistrationStatus{
		State:          normalizeState(data.State),
		RCOrBNNumber:   data.RCOrBNNumber,
		RegisteredName: data.Name,
		Reason:         data.Reason,
		CertificateURL: strutil.FirstNonBlank(data.CertificateURL, data.CertificateAlt),
	}, nil
}

// apiPrefix is the path the collection puts in front of every validation endpoint;
// the base URL is an origin only (https://vasapp.cac.gov.ng). New() strips a stray
// "/api" off a configured base so both spellings resolve to one path.
const apiPrefix = "/api/vas/validation"

// VerifyEntity implements "GET COMPANY BY RC NUMBER":
//
//	POST {base}/api/vas/validation/company/rc   body {"rc_number":"7068861"}
//	→ {statusCode:200,status:"OK",message:"company data",success:true,
//	   data:{rc_number,entity_name,entity_type,entity_status,address,
//	         registration_date,line_of_business[]},count:0}
//
// The collection documents no GET-by-path route and no company_name/business_name
// fields, so an older client that asked GET /entities/{rc} and read company_name
// got an empty name back for a registration CAC actually confirms as ACTIVE — the
// service then stored legal_name=” and the screen showed a blank "verified" card.
//
// TODO(cac-vas): the collection also carries a paid verification-code variant
// (VRC: POST /api/vas/validation/secure/company with {"vrc": "<code>"}) for the
// sensitive views — affiliates, share capital, assets. The open RC lookup used
// here is the right call for identity confirmation; a VRC flow is not wired.
func (c *httpProvider) VerifyEntity(ctx context.Context, rcOrBnNumber string) (EntityVerification, error) {
	num := strings.TrimSpace(rcOrBnNumber)
	if num == "" {
		return EntityVerification{}, errors.New("cac: verify entity: empty RC/BN number")
	}
	body := map[string]any{"rc_number": num}
	var data struct {
		RCNumber       string   `json:"rc_number"`
		EntityName     string   `json:"entity_name"`
		EntityStatus   string   `json:"entity_status"`
		EntityType     string   `json:"entity_type"`
		Registration   string   `json:"registration_date"`
		LineOfBusiness []string `json:"line_of_business"`
		// Tolerated aliases: an earlier draft of this integration assumed these
		// names, and a staging gateway that still answers with them must not read
		// as "not registered".
		CompanyName  string `json:"company_name"`
		BusinessName string `json:"business_name"`
		Status       string `json:"status"`
	}
	if err := c.post(ctx, apiPrefix+"/company/rc", body, &data); err != nil {
		return EntityVerification{}, err
	}
	name := strutil.FirstNonBlank(data.EntityName, data.CompanyName, data.BusinessName)
	status := strutil.FirstNonBlank(data.EntityStatus, data.Status)
	return EntityVerification{
		Found:          name != "" || data.RCNumber != "",
		Name:           name,
		Status:         status,
		Type:           data.EntityType,
		RegisteredAt:   data.Registration,
		LineOfBusiness: data.LineOfBusiness,
	}, nil
}

func (c *httpProvider) post(ctx context.Context, path string, body, dst any) error {
	b, err := json.Marshal(body)
	if err != nil {
		return fmt.Errorf("cac: marshal request: %w", err)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+path, bytes.NewReader(b))
	if err != nil {
		return err
	}
	c.sign(req, b)
	req.Header.Set("Content-Type", "application/json")
	return c.do(req, dst)
}

func (c *httpProvider) get(ctx context.Context, path string, dst any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+path, nil)
	if err != nil {
		return err
	}
	c.sign(req, nil)
	return c.do(req, dst)
}

// sign applies the CAC credential and, when a consumer secret is configured, an
// HMAC-SHA256 request signature header over the raw body (hex-encoded).
//
// The credential header is written through the raw map, not Header.Set: Set()
// runs textproto canonicalisation and would put "X_api_key" on the wire, while
// the collection names the header X_API_KEY. Operators debugging a 401 should
// confirm the edge proxy forwards underscore-named headers (nginx needs
// `underscores_in_headers on`), since that drops this header silently.
//
// The HMAC signature is our own hardening, not a CAC requirement: the published
// collection documents no request signing.
func (c *httpProvider) sign(req *http.Request, body []byte) {
	req.Header["X_API_KEY"] = []string{c.apiKey}
	if c.consumerSecret != "" {
		req.Header.Set("X-Cac-Signature", cryptox.HMACSHA256Hex(c.consumerSecret, string(body)))
	}
}

// cacEnvelope is the CONFIRMED CAC VAS response envelope, e.g.:
//
//	{ "statusCode":200, "status":"OK", "message":"...", "data":{...}, "success":true, "count":1 }
//
// `data` is captured raw and unmarshaled into the caller's typed struct only when
// the call succeeded. Note `status` is a STRING ("OK"), not a boolean.
type cacEnvelope struct {
	StatusCode int             `json:"statusCode"`
	Status     string          `json:"status"`
	Message    string          `json:"message"`
	Success    bool            `json:"success"`
	Count      int             `json:"count"`
	Data       json.RawMessage `json:"data"`
}

// do executes the request, unwraps the CAC envelope, verifies success, and
// unmarshals `data` into dst. dst may be nil when the caller only needs success.
func (c *httpProvider) do(req *http.Request, dst any) error {
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("cac: http request: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	b, err := io.ReadAll(resp.Body)
	if err != nil {
		return fmt.Errorf("cac: read response: %w", err)
	}
	if resp.StatusCode >= 500 {
		return fmt.Errorf("cac: server error %d", resp.StatusCode)
	}
	if resp.StatusCode == http.StatusUnauthorized {
		return fmt.Errorf("cac: %w", ErrUnauthorized)
	}
	if resp.StatusCode == http.StatusForbidden {
		return fmt.Errorf("cac: %w", ErrForbidden)
	}

	// A "company not found" arrives as HTTP 400 with a documented body, and the
	// domain needs it as ErrNotFound (404) rather than a generic 502: a merchant
	// typing an RC that CAC does not know must be told "no such registration".
	// An HTTP 404 is NOT folded in here — see ErrNotFound's comment for why.
	notFound := resp.StatusCode == http.StatusBadRequest

	var env cacEnvelope
	if err := json.Unmarshal(b, &env); err != nil {
		return fmt.Errorf("cac: decode envelope (%d): %w", resp.StatusCode, err)
	}
	// Two endpoints (/api/vas/llc/register, /api/vas/llc/get-receipt) answer with a
	// BARE object: no statusCode, no status, no success, no data. Treat a body with no
	// envelope key at all as the payload itself, on a 2xx only.
	if !hasEnvelopeKey(b) {
		if resp.StatusCode >= 400 {
			return fmt.Errorf("cac: unexpected status %d: %s", resp.StatusCode, snippet(b))
		}
		if dst != nil {
			if err := json.Unmarshal(b, dst); err != nil {
				return fmt.Errorf("cac: decode bare body (%d): %w", resp.StatusCode, err)
			}
		}
		return nil
	}
	// The annual-returns routes answer {"status":"success", …} with NO statusCode and NO
	// success flag, which the predicate below would read as a failure. Accept the literal
	// word "success" only when nothing contradicts it: no explicit non-200 statusCode in
	// the body and a 2xx from the transport. Documented failures carry
	// {"statusCode":400,"status":"BAD_REQUEST","success":false}, so they stay failures.
	wordSuccess := env.StatusCode == 0 && !env.Success &&
		resp.StatusCode < 400 && strings.EqualFold(env.Status, "success")
	ok := env.Success || env.StatusCode == http.StatusOK || strings.EqualFold(env.Status, "OK") ||
		strings.HasPrefix(env.Status, "200") || wordSuccess
	if !ok {
		msg := strutil.FirstNonBlank(env.Message, env.Status)
		if msg == "" {
			msg = fmt.Sprintf("status %d", firstNonZero(env.StatusCode, resp.StatusCode))
		}
		if notFound || strings.Contains(strings.ToLower(msg), "not found") {
			return fmt.Errorf("cac: %w: %s", ErrNotFound, msg)
		}
		return fmt.Errorf("cac: %s", msg)
	}
	if dst != nil && len(env.Data) > 0 && string(env.Data) != "null" {
		if err := json.Unmarshal(env.Data, dst); err != nil {
			return fmt.Errorf("cac: decode data (%d): %w", resp.StatusCode, err)
		}
	}
	return nil
}

func firstNonZero(vals ...int) int {
	for _, v := range vals {
		if v != 0 {
			return v
		}
	}
	return 0
}

// VerifyWebhookSignature validates a CAC callback HMAC-SHA512 over the raw body,
// hex-encoded, with a constant-time compare. Exposed for a future webhook handler;
// rejects when the secret or signature is missing.
// TODO(cac-vas): confirm the digest + header against the accredited docs.
func (c *httpProvider) VerifyWebhookSignature(payload []byte, signature string) bool {
	if c.consumerSecret == "" || signature == "" {
		return false
	}
	return cryptox.VerifyHMACSHA512(c.consumerSecret, payload, signature)
}

func normalizeState(s string) string {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "available":
		return "available"
	case "reserved", "name_reserved":
		return "name_reserved"
	case "submitted", "accepted", "pending":
		return "submitted"
	case "under_review", "in_review", "processing", "reviewing":
		return "under_review"
	case "registered", "approved", "completed", "success", "successful":
		return "registered"
	case "rejected", "declined", "refused":
		return "rejected"
	case "failed", "error":
		return "failed"
	default:
		return strings.ToLower(strings.TrimSpace(s))
	}
}

// sandboxProvider is a deterministic, offline stub used when CAC credentials are
// absent AND Config.AllowSandbox is set, so dev/CI stay functional without the
// accredited VAS gateway (production passes AllowSandbox=false → disabledProvider).
// Its outputs
// are a pure function of the inputs — the SAME name always resolves the same way,
// and a derived ref is stable — so tests are reproducible. It NEVER performs I/O and
// NEVER panics. It is NOT used when real credentials are configured (see New).
type sandboxProvider struct{}

func (s *sandboxProvider) Name() string { return "cac-sandbox" }

// CheckNameAvailability marks names containing common blocked tokens as taken/
// restricted and everything else available, deterministically.
func (s *sandboxProvider) CheckNameAvailability(ctx context.Context, proposedName, lineOfBusiness string) (Availability, error) {
	name := strings.ToLower(strings.TrimSpace(proposedName))
	if name == "" {
		return Availability{Available: false, Status: "review", Reason: "empty name"}, nil
	}
	for _, restricted := range []string{"federal", "national", "government", "cbn", "central bank"} {
		if strings.Contains(name, restricted) {
			return Availability{Available: false, Status: "restricted", Reason: "contains a restricted term: " + restricted}, nil
		}
	}
	// Deterministic "already taken" bucket: ~1 in 4 names by hash parity.
	if hashByte(name)%4 == 0 {
		return Availability{
			Available:   false,
			Status:      "taken",
			Reason:      "a similar name already exists",
			Suggestions: []string{proposedName + " Ventures", proposedName + " Global", proposedName + " NG"},
		}, nil
	}
	return Availability{Available: true, Status: "available"}, nil
}

func (s *sandboxProvider) ReserveName(ctx context.Context, proposedName string, applicant Applicant) (Reservation, error) {
	ref := "SBX-RSV-" + shortHash(proposedName+applicant.Email)
	return Reservation{Ref: ref, ExpiresAt: time.Now().Add(60 * 24 * time.Hour)}, nil
}

func (s *sandboxProvider) SubmitRegistration(ctx context.Context, req RegistrationRequest) (Submission, error) {
	ref := "SBX-REG-" + shortHash(req.ProposedName+req.ReservationRef)
	// Sandbox accepts into review; a subsequent GetRegistrationStatus resolves it.
	return Submission{Ref: ref, Status: "under_review"}, nil
}

func (s *sandboxProvider) GetRegistrationStatus(ctx context.Context, ref string) (RegistrationStatus, error) {
	// Deterministic terminal outcome so a poll eventually resolves. Refs whose hash
	// is divisible by 7 "reject"; everything else registers with a derived number.
	if hashByte(ref)%7 == 0 {
		return RegistrationStatus{State: "rejected", Reason: "sandbox: name conflict on final review"}, nil
	}
	num := "BN" + fmt.Sprintf("%07d", int(hashByte(ref))<<12|int(hashByte(ref+"x")))
	return RegistrationStatus{
		State:          "registered",
		RCOrBNNumber:   num[:9],
		CertificateURL: "https://sandbox.vas.cac.gov.ng/certificates/" + num[:9] + ".pdf",
	}, nil
}

func (s *sandboxProvider) VerifyEntity(ctx context.Context, rcOrBnNumber string) (EntityVerification, error) {
	num := strings.ToUpper(strings.TrimSpace(rcOrBnNumber))
	if num == "" {
		return EntityVerification{Found: false}, nil
	}
	// Deterministic "not found" bucket so the verify path exercises both branches.
	if hashByte(num)%5 == 0 {
		return EntityVerification{Found: false}, nil
	}
	typ := "business_name"
	if strings.HasPrefix(num, "RC") {
		typ = "company"
	}
	return EntityVerification{
		Found:        true,
		Name:         "Sandbox Enterprises " + shortHash(num),
		Status:       "active",
		Type:         typ,
		RegisteredAt: "2020-01-15",
	}, nil
}

// disabledProvider fails closed: it is selected when CAC credentials are absent
// and the sandbox fallback is not allowed (production). Every port method returns
// ErrUnavailable — the handler maps that to 503. The sandbox fabricates terminal
// "verified" identities, so production must NEVER answer registry calls with
// fabricated data; an unconfigured rail is unavailable, not imaginary.
type disabledProvider struct{}

// ProviderNameDisabled is the disabledProvider.Name() value; surfaced in startup
// logs and persisted verification_source so a disabled write path (should one
// ever exist) remains distinguishable.
const ProviderNameDisabled = "cac-disabled"

func (d *disabledProvider) Name() string { return ProviderNameDisabled }

func (d *disabledProvider) CheckNameAvailability(ctx context.Context, proposedName, lineOfBusiness string) (Availability, error) {
	return Availability{}, ErrUnavailable
}

func (d *disabledProvider) ReserveName(ctx context.Context, proposedName string, applicant Applicant) (Reservation, error) {
	return Reservation{}, ErrUnavailable
}

func (d *disabledProvider) SubmitRegistration(ctx context.Context, req RegistrationRequest) (Submission, error) {
	return Submission{}, ErrUnavailable
}

func (d *disabledProvider) GetRegistrationStatus(ctx context.Context, ref string) (RegistrationStatus, error) {
	return RegistrationStatus{}, ErrUnavailable
}

func (d *disabledProvider) VerifyEntity(ctx context.Context, rcOrBnNumber string) (EntityVerification, error) {
	return EntityVerification{}, ErrUnavailable
}

func hashByte(s string) byte {
	h := sha256.Sum256([]byte(s))
	return h[0]
}

func shortHash(s string) string {
	return strings.ToUpper(cryptox.SHA256Hex(s)[:8])
}
