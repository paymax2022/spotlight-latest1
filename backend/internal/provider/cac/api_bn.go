// Business Name registration (the "VAS Engine" forward flow) — sole proprietorship and
// partnership, plus the registration-side status and document endpoints.
//
// Path family: {origin}/api/vas/engine/pre/... for filing, /api/vas/portal/user/status
// /{transactionRef} for polling, /api/vas/engine/certificate[/status-report] for the
// documents. Note this collection, unlike the LLC one, uses camelCase field names
// (proposedOption1, lineOfBusiness, transactionRef) in the REQUEST body.
package cac

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
)

// BusinessNameAPI is the BN registration surface.
type BusinessNameAPI interface {
	// BNCompliance is "BN COMPLIANCE": name availability + rule check before filing.
	// advance=true sends the documented ?advanceCheck=true, which the collection calls
	// recommended; skipping it returns a shallower verdict.
	BNCompliance(ctx context.Context, proposedName, lineOfBusiness string, advance bool) (BNCompliance, error)
	// BNValidate is "BN PRE-REG VALIDATION": server-side field check, including the
	// base64 identity images. Returns a field → problems map (empty = clean).
	BNValidate(ctx context.Context, app BNApplication) (map[string][]string, error)
	// BNRegister is "BUSINESS NAME": submits a sole-proprietorship application and
	// returns the transactionRef every later call needs.
	BNRegister(ctx context.Context, app BNApplication) (BNAck, error)
	// BNAddPartner is "BUSINESS NAME PARTNERSHIP": adds one partner to an existing
	// application. CAC refuses this once review starts (403), which is surfaced as
	// ErrPartnerWindow.
	BNAddPartner(ctx context.Context, app BNApplication) (BNPartnerAck, error)
	// BNUpdate is "BN APPLICATION UPDATE": answers a query by resending ONLY the
	// queried field(s) against the transactionRef.
	BNUpdate(ctx context.Context, transactionRef string, updates map[string]string) error
	// BNStatus is "Check registration status" (GET by transactionRef).
	BNStatus(ctx context.Context, transactionRef string) (BNStatus, error)
	// BNCertificate is "Download Certificate" — approved registrations only.
	BNCertificate(ctx context.Context, rcNumber, transactionRef string) (Document, error)
	// BNStatusReport is "DOWNLOAD STATUS REPORT" for a registration-in-progress or
	// approved BN application.
	BNStatusReport(ctx context.Context, rcNumber, transactionRef string) (Document, error)
}

// ErrPartnerWindow is the documented partnership-window refusal: partners cannot be
// added while the application is under review. It is a timing state, not a permission
// problem, so it maps to 409 and is retried after CAC updates the application.
var ErrPartnerWindow = errors.New("cac: partners can no longer be added — the application is already under review")

// PersonDetail is one proprietor/partner as the BN endpoints want it: flat
// proprietor* keys, plus the base64 identity images the validation and filing calls
// require. Image fields carry the data-URL prefix CAC's samples use
// ("data:image/jpg;base64,…") — the provider forwards them verbatim and never logs them.
type PersonDetail struct {
	Firstname      string
	Surname        string
	OtherName      string
	Gender         string // MALE | FEMALE (CAC rejects other casing)
	DOB            string // YYYY-MM-DD
	Nationality    string // e.g. Nigerian
	Email          string
	Phone          string
	State          string
	LGA            string
	Postcode       string
	StreetNumber   string
	ServiceAddress string
	City           string

	Passport      string // base64 data URL
	Signature     string // base64 data URL
	MeansOfID     string // base64 data URL
	SupportingDoc string // base64 data URL
}

// CompanyDetail is the business block (company* keys).
type CompanyDetail struct {
	Name         string
	Email        string
	Address      string
	StreetNumber string
	City         string
	State        string
	LGA          string
	Postcode     string
}

// BNApplication is the shared payload of the validate / register / add-partner calls.
type BNApplication struct {
	// ProposedName is sent as proposedOption1 (CAC's first-choice key).
	ProposedName string
	// LineOfBusiness is what the business DOES ("Content Creation", "fashion design"),
	// sent verbatim as lineOfBusiness. It is mandatory on all three calls and is NOT the
	// business name — see requireLineOfBusiness.
	LineOfBusiness           string
	BusinessCommencementDate string // YYYY-MM-DD
	Proprietor               PersonDetail
	Company                  CompanyDetail
	// TransactionRef is absent on the first submission and required on the partner call.
	TransactionRef string
	// Priority sets ?priorityService=true: faster processing at additional CAC cost.
	Priority bool
}

// requireLineOfBusiness refuses a payload with no declared activity. Substituting the
// proposed business name here (as an earlier draft did) would file a registration whose
// stated trade is nonsense, and CAC's own classification of the business — which drives
// the compliance verdict, the negative-list check and the printed certificate — would be
// built on that lie. Failing before the call costs nothing; a filed wrong application
// costs the merchant their ₦-fee and weeks.
func (a BNApplication) requireLineOfBusiness() error {
	if strings.TrimSpace(a.LineOfBusiness) == "" {
		return errors.New("cac: lineOfBusiness is required — declare the trade (e.g. \"Content Creation\"), not the business name")
	}
	return nil
}

// BNAck is the submission receipt. TransactionRef is the durable handle: without it
// nothing else — status, partner, update, certificate — can be called.
type BNAck struct {
	Message        string `json:"message"`
	TransactionRef string `json:"transactionRef"`
	StatusURL      string `json:"statusUrl"`
}

// BNPartnerAck is the add-partner receipt.
type BNPartnerAck struct {
	TransactionRef  string `json:"transactionRef"`
	ProprietorCount int    `json:"proprietorCount"`
	ProprietorID    string `json:"proprietorId"`
}

// CACQuery is one reason CAC sent an application back.
type CACQuery struct {
	Reason  string `json:"reason"`
	Comment string `json:"comment"`
}

// PartnerQuery groups CAC's per-partner queries (the queried webhook/LLC shape).
type PartnerQuery struct {
	PartnerID string     `json:"partnerId"`
	Queries   []CACQuery `json:"queries"`
}

// BNStatus is the polled application state.
//
// Status values documented for the engine: PENDING, APPROVED, QUERIED, and
// "conditional approval". The samples also show lowercase "pending", so the raw value
// is kept in Raw and the normalised one in Status.
type BNStatus struct {
	Raw              string            `json:"status"`
	TransactionRef   string            `json:"transactionRef"`
	RCNumber         string            `json:"-"`
	EntityName       string            `json:"-"`
	EntityType       string            `json:"-"`
	RegistrationDate string            `json:"-"`
	Tin              string            `json:"-"`
	Partners         []PersonAffiliate `json:"partners"`
	Queries          []CACQuery        `json:"queries"`
	PartnerQueries   []PartnerQuery    `json:"partnerQueries"`
}

// State maps the CAC status onto the registry's own state vocabulary so the existing
// business_profiles status machine can consume it. "conditional approval" is NOT
// registered — it is under review with a caveat, so it maps to under_review and keeps
// the merchant from claiming a certificate that does not exist yet.
func (s BNStatus) State() string {
	k := strings.ToLower(strings.TrimSpace(s.Raw))
	switch {
	case strings.Contains(k, "conditional"):
		return "under_review"
	case strings.Contains(k, "approv"):
		return "registered"
	case strings.Contains(k, "quer"):
		return "under_review"
	case strings.Contains(k, "reject"), strings.Contains(k, "declin"):
		return "rejected"
	case strings.Contains(k, "pending"), strings.Contains(k, "review"), strings.Contains(k, "process"):
		return "under_review"
	default:
		return normalizeState(k)
	}
}

// BNComplianceDetail is the documented inner payload of the compliance call.
type BNComplianceDetail struct {
	RecommendedActions   []RecommendedAction `json:"recommendedActions"`
	RecommendedActionRaw string              `json:"recommendedAction"`
	SuggestedNames       []string            `json:"suggestedNames"`
	SimilarNames         []string            `json:"similarNames"`
	ProposedName         string              `json:"proposedName"`
	MostSimilarName      string              `json:"mostSimilarName"`
	SimilarityScorePct   int                 `json:"similarityScorePercentage"`
	ComplianceScorePct   int                 `json:"complianceScorePercentage"`
	Success              bool                `json:"success"`
}

// RecommendedAction is one "what to do next" row from the compliance engine.
type RecommendedAction struct {
	Message  string   `json:"message"`
	Keywords []string `json:"keywords"`
}

// BNCompliance is the compliance verdict, flattened out of CAC's nested envelope, plus
// the inner message the filing decision hinges on.
//
// The tags are the shape our own clients read: this value is assembled by hand from CAC's
// envelope below, so unlike the record types in api_lookup.go it does not mirror CAC's spelling,
// and an untagged field would reach a browser as "InnerMessage".
type BNCompliance struct {
	InnerMessage    string             `json:"innerMessage"`
	InnerStatusCode string             `json:"innerStatusCode"`
	Succeeded       bool               `json:"succeeded"`
	Proceed         bool               `json:"proceed"`
	Detail          BNComplianceDetail `json:"detail"`
}

// Available reports whether filing may proceed: CAC's own inner verdict must say
// PROCEED_TO_FILING and its success flag must be set. Requiring BOTH matters — the
// outer envelope says 200/OK even when the inner verdict tells you to rename.
func (b BNCompliance) Available() bool { return b.Proceed && b.Succeeded }

func (c *httpProvider) BNCompliance(ctx context.Context, proposedName, lineOfBusiness string, advance bool) (BNCompliance, error) {
	name := strings.TrimSpace(proposedName)
	if name == "" || strings.TrimSpace(lineOfBusiness) == "" {
		return BNCompliance{}, errors.New("cac: compliance check needs both a proposed name and a line of business")
	}
	q := url.Values{}
	if advance {
		q.Set("advanceCheck", "true")
	}
	// CAC nests a second envelope inside `data` for this route:
	//   data:{statusCode:"00", status:"OK", message:"PROCEED_TO_FILING",
	//         data:{…verdict…}, success:true}
	// and the inner statusCode is a STRING, so it cannot reuse the outer cacEnvelope.
	var inner struct {
		StatusCode string             `json:"statusCode"`
		Status     string             `json:"status"`
		Message    string             `json:"message"`
		Success    bool               `json:"success"`
		Data       BNComplianceDetail `json:"data"`
	}
	if err := c.call(ctx, http.MethodPost, enginePrefix+"/pre/bn-compliance", q,
		map[string]any{"proposedName": name, "lineOfBusiness": strings.TrimSpace(lineOfBusiness)}, &inner); err != nil {
		return BNCompliance{}, err
	}
	return BNCompliance{
		InnerMessage:    inner.Message,
		InnerStatusCode: inner.StatusCode,
		Succeeded:       inner.Success,
		Proceed:         strings.EqualFold(strings.TrimSpace(inner.Message), "PROCEED_TO_FILING"),
		Detail:          inner.Data,
	}, nil
}

// BNValidate deliberately does NOT pre-refuse an incomplete application: the route's own
// job is to return CAC's per-field verdict, so an empty lineOfBusiness must come back as
// problems["lineOfBusiness"] for the form to display, not as a transport error. Only the
// calls that FILE (BNRegister, BNAddPartner) refuse locally.
func (c *httpProvider) BNValidate(ctx context.Context, app BNApplication) (map[string][]string, error) {
	body := app.body(false)
	var problems map[string][]string
	if err := c.postVAS(ctx, enginePrefix+"/pre/bn/validation", body, &problems); err != nil {
		return nil, err
	}
	if problems == nil {
		problems = map[string][]string{}
	}
	return problems, nil
}

func (c *httpProvider) BNRegister(ctx context.Context, app BNApplication) (BNAck, error) {
	if strings.TrimSpace(app.ProposedName) == "" {
		return BNAck{}, errors.New("cac: business name registration needs a proposed name")
	}
	if err := app.requireLineOfBusiness(); err != nil {
		return BNAck{}, err
	}
	q := url.Values{}
	if app.Priority {
		q.Set("priorityService", "true")
	}
	var ack BNAck
	if err := c.call(ctx, http.MethodPost, enginePrefix+"/pre/business-name", q, app.body(false), &ack); err != nil {
		return BNAck{}, err
	}
	if strings.TrimSpace(ack.TransactionRef) == "" {
		return BNAck{}, errors.New("cac: business name submission returned no transactionRef")
	}
	return ack, nil
}

func (c *httpProvider) BNAddPartner(ctx context.Context, app BNApplication) (BNPartnerAck, error) {
	if strings.TrimSpace(app.TransactionRef) == "" {
		return BNPartnerAck{}, errors.New("cac: adding a partner needs the application's transactionRef")
	}
	if err := app.requireLineOfBusiness(); err != nil {
		return BNPartnerAck{}, err
	}
	var ack BNPartnerAck
	err := c.postVAS(ctx, enginePrefix+"/pre/business-name/partner", app.body(true), &ack)
	if err != nil {
		// Documented 403 body: "partners can not be added now as application is under
		// review." Keep it distinguishable from the entitlement 403 (ErrForbidden),
		// which means the API key lacks the service.
		if strings.Contains(strings.ToLower(err.Error()), "under review") {
			return BNPartnerAck{}, fmt.Errorf("%w: %v", ErrPartnerWindow, err)
		}
		return BNPartnerAck{}, err
	}
	return ack, nil
}

func (c *httpProvider) BNUpdate(ctx context.Context, transactionRef string, updates map[string]string) error {
	ref, err := refPath(transactionRef)
	if err != nil {
		return err
	}
	if len(updates) == 0 {
		return errors.New("cac: application update needs at least one field to change")
	}
	body := map[string]any{"transactionRef": ref}
	for k, v := range updates {
		if strings.TrimSpace(k) == "" {
			continue
		}
		body[k] = v
	}
	// data is documented as null on success, so nothing is decoded.
	return c.postVAS(ctx, enginePrefix+"/pre/query", body, nil)
}

func (c *httpProvider) BNStatus(ctx context.Context, transactionRef string) (BNStatus, error) {
	ref, err := refPath(transactionRef)
	if err != nil {
		return BNStatus{}, err
	}
	// The status payload nests the identity fields under a second `data`.
	var outer struct {
		Status         string            `json:"status"`
		TransactionRef string            `json:"transactionRef"`
		Data           json.RawMessage   `json:"data"`
		Partners       []PersonAffiliate `json:"partners"`
		Queries        []CACQuery        `json:"queries"`
		PartnerQueries []PartnerQuery    `json:"partnerQueries"`
	}
	if err := c.getVAS(ctx, portalPrefix+"/"+ref, &outer); err != nil {
		return BNStatus{}, err
	}
	st := BNStatus{Raw: outer.Status, TransactionRef: outer.TransactionRef, Partners: outer.Partners,
		Queries: outer.Queries, PartnerQueries: outer.PartnerQueries}
	if st.TransactionRef == "" {
		st.TransactionRef = ref
	}
	// `data` is an object on the success path; tolerate a bare null.
	if len(outer.Data) > 0 && string(outer.Data) != "null" {
		var detail struct {
			RCNumber         string `json:"rcNumber"`
			EntityName       string `json:"entityName"`
			EntityType       string `json:"entityType"`
			RegistrationDate string `json:"registrationDate"`
			Tin              string `json:"tin"`
		}
		if err := json.Unmarshal(outer.Data, &detail); err != nil {
			return BNStatus{}, fmt.Errorf("cac: decode registration status detail: %w", err)
		}
		st.RCNumber, st.EntityName, st.EntityType = detail.RCNumber, detail.EntityName, detail.EntityType
		st.RegistrationDate, st.Tin = detail.RegistrationDate, detail.Tin
	}
	return st, nil
}

func (c *httpProvider) BNCertificate(ctx context.Context, rcNumber, transactionRef string) (Document, error) {
	return c.engineDocument(ctx, "certificate", "certificate", rcNumber, transactionRef)
}

func (c *httpProvider) BNStatusReport(ctx context.Context, rcNumber, transactionRef string) (Document, error) {
	return c.engineDocument(ctx, "status report", "certificate/status-report", rcNumber, transactionRef)
}

// engineDocument posts to {origin}/api/vas/engine/{subPath}: the certificate is
// /engine/certificate and the registration-in-progress status report is
// /engine/certificate/status-report (NOT /engine/status-report).
func (c *httpProvider) engineDocument(ctx context.Context, label, subPath, rcNumber, transactionRef string) (Document, error) {
	rc := strings.TrimSpace(rcNumber)
	if rc == "" {
		return Document{}, fmt.Errorf("cac: %s download needs the rcNumber CAC assigned on approval", label)
	}
	if _, err := refPath(transactionRef); err != nil {
		return Document{}, fmt.Errorf("cac: %s download: %w", label, err)
	}
	var raw json.RawMessage
	if err := c.postVAS(ctx, enginePrefix+"/"+subPath,
		map[string]any{"rcNumber": rc, "transactionRef": strings.TrimSpace(transactionRef)}, &raw); err != nil {
		return Document{}, err
	}
	doc, err := decodeDocument(raw)
	if err != nil {
		return Document{}, err
	}
	if !doc.HasContent() {
		return Document{}, fmt.Errorf("cac: %s download returned no file (raw %d bytes) — is the application APPROVED?", label, len(raw))
	}
	return doc, nil
}

// body renders the documented BN request payload. CAC requires the proprietor keys to
// all be present (the samples send "" for an unused middle name), so every field is
// emitted; only transactionRef is conditional, and the partner call demands it.
func (a BNApplication) body(partner bool) map[string]any {
	p, co := a.Proprietor, a.Company
	out := map[string]any{
		"proposedOption1":          a.ProposedName,
		"lineOfBusiness":           a.LineOfBusiness,
		"businessCommencementDate": a.BusinessCommencementDate,
		"proprietorFirstname":      p.Firstname,
		"proprietorSurname":        p.Surname,
		"proprietorOthername":      p.OtherName,
		"proprietorGender":         strings.ToUpper(strings.TrimSpace(p.Gender)),
		"proprietorDob":            p.DOB,
		"proprietorNationality":    p.Nationality,
		"proprietorEmail":          p.Email,
		"proprietorPhonenumber":    p.Phone,
		"proprietorState":          p.State,
		"proprietorLga":            p.LGA,
		"proprietorPostcode":       p.Postcode,
		"proprietorStreetNumber":   p.StreetNumber,
		"proprietorServiceAddress": p.ServiceAddress,
		"proprietorCity":           p.City,
		"companyEmail":             co.Email,
		"companyCity":              pOr(co.City, p.City),
		"companyState":             pOr(co.State, p.State),
		"companyAddress":           co.Address,
		"companyStreetNumber":      co.StreetNumber,
		"passport":                 p.Passport,
		"signature":                p.Signature,
		"meansOfId":                p.MeansOfID,
	}
	if strings.TrimSpace(co.LGA) != "" {
		out["companyLga"] = co.LGA
	}
	if strings.TrimSpace(co.Postcode) != "" {
		out["companyPostcode"] = co.Postcode
	}
	if strings.TrimSpace(p.SupportingDoc) != "" {
		out["supportingDoc"] = p.SupportingDoc
	}
	if ref := strings.TrimSpace(a.TransactionRef); ref != "" {
		out["transactionRef"] = ref
	} else if partner {
		// Never send an empty transactionRef to the partner route: CAC would either
		// create an orphan application or reject with a message that reads like a data
		// error. BNAddPartner refuses earlier, so this branch is defensive only.
		out["transactionRef"] = ""
	}
	return out
}

// pOr returns the first non-blank string.
func pOr(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}

var _ BusinessNameAPI = (*httpProvider)(nil)
