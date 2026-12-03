// Limited Liability Company registration — the eleven-step forward flow, the backward
// (amendment) flow, the utilities, and the document retrieval services.
//
// Path family: {origin}/api/vas/llc/... plus {origin}/api/vas/ai/memorandum-object/...
// and {origin}/api/vas/document/v1/upload/... referenced by the responses.
//
// ORDER IS LOAD-BEARING. The collection documents the flow as:
//
//	1 name-reservation → reservationCode
//	2 ai generate-objects / analyse-objects → objectsOfMem (+ minimum share capital)
//	3 POST /llc/company (reservationCode required) → transactionRef
//	4 POST /llc/shares (transactionRef) → shareCapital
//	5 POST /llc/affiliates (individual | corporate) → affiliateKey, repeatedly
//	6 POST /llc/psc → pscKey, repeatedly
//	7 POST /llc/stamp-duty/rrr → rrr, pay it, POST /llc/stamp-duty/verify
//	8 POST /llc/register?priorityService=… → THE SUBMISSION: validates everything and
//	  debits the wallet attached to CAC_API_KEY. Money must already be collected here.
//	9 GET  /llc/status/{ref} → PENDING | QUERIED | APPROVED
//	10 on QUERIED: PUT /llc/{company|shares|affiliates|psc} then PUT /llc/register
//	11 GET/POST /llc/download/{certificate|memart|status-report}, POST /llc/get-receipt
//
// The /llc/register and /llc/get-receipt bodies answer with a BARE object (no
// statusCode/success envelope), which cac.go's do() tolerates via hasEnvelopeKey.
package cac

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// CompanyType is the documented LLC company-type enum (name reservation and register
// company). Note the collection lists exactly these four: LIMITED_PARTNERSHIP and
// LIMITED_LIABILITY_PARTNERSHIP are NOT registrable through the VAS API at all, only
// searchable — see ErrLPRegistrationUnsupported.
type CompanyType string

const (
	CompanyPrivateLimitedByShares CompanyType = "PRIVATE_COMPANY_LIMITED_BY_SHARES"
	CompanyPrivateUnlimited       CompanyType = "PRIVATE_UNLIMITED_COMPANY"
	CompanyPublicLimitedByShares  CompanyType = "PUBLIC_COMPANY_LIMITED_BY_SHARES"
	CompanyPublicUnlimited        CompanyType = "PUBLIC_UNLIMITED_COMPANY"
)

// Valid reports whether t is one of the four documented company types.
func (t CompanyType) Valid() bool {
	switch t {
	case CompanyPrivateLimitedByShares, CompanyPrivateUnlimited,
		CompanyPublicLimitedByShares, CompanyPublicUnlimited:
		return true
	default:
		return false
	}
}

// ErrLPRegistrationUnsupported is the honest answer to "register an LP/LLP". The three
// collections expose LP and LLP only as lookup entity types (validation/secure
// endpoints, /api/vas/validation/company-affiliates returns rows typed
// LIMITED_LIABILITY_PARTNERSHIP) — no name-reservation, company, shares or submission
// endpoint accepts either. Fabricating a companyType would fail at CAC after the
// merchant has been charged, so the domain must refuse before taking payment.
var ErrLPRegistrationUnsupported = errors.New("cac: LP and LLP registration are not offered by the CAC VAS API — the documented company types are the four COMPANY variants; LP/LLP records can only be looked up")

// AffiliateType values the collection uses for /llc/affiliates and /llc/psc. The prose
// names directors, shareholders, secretaries and witnesses; the samples also show PSC.
// Values are forwarded upper-cased and are NOT hard-rejected: CAC's own list is wider
// than the samples, so blocking an unlisted value would break a valid application.
const (
	AffiliateDirector    = "DIRECTOR"
	AffiliateShareholder = "SHAREHOLDER"
	AffiliateSecretary   = "SECRETARY"
	AffiliateWitness     = "WITNESS"
	AffiliatePSC         = "PSC"
)

// LLCAPI is the company-registration surface.
type LLCAPI interface {
	// ReserveLLCName is "Name NameReservation". The returned reservationCode is required by
	// RegisterCompany and carries an expiryDate — the application must be submitted
	// before it lapses.
	ReserveLLCName(ctx context.Context, proposedName string, t CompanyType) (NameReservation, error)
	// GenerateObjects is "Generate Object": AI-drafted objects of memorandum from the
	// nature-of-business list.
	GenerateObjects(ctx context.Context, count int, natureOfBusiness []string) (GeneratedObjects, error)
	// AnalyseObjects is "Analyse Object": the pre-flight that reports the minimum share
	// capital the objects imply, regulatory approvals required, prohibited objects and
	// objects that do not match the principal activity.
	AnalyseObjects(ctx context.Context, objects []string, principalActivity string) (ObjectAnalysis, error)
	// NatureOfBusinessCategories is "get nature of business categories".
	NatureOfBusinessCategories(ctx context.Context) ([]BusinessCategory, error)
	// NatureOfBusiness is "get nature of business" for one category id.
	NatureOfBusiness(ctx context.Context, categoryID string) ([]string, error)
	// GetCompany is "get company" — the saved register-company draft.
	GetCompany(ctx context.Context, transactionRef string) (CompanyDraft, error)
	// RegisterCompany is "Register company" (step 3). Emits only non-empty fields.
	RegisterCompany(ctx context.Context, c CompanyRegistration) (CompanyAck, error)
	// UpdateCompany is "update company" (backward flow). Same body shape as
	// RegisterCompany with TransactionRef set; CAC applies only the keys present.
	UpdateCompany(ctx context.Context, c CompanyRegistration) error
	// RegisterShares is "register shares" (step 4). Distribution is NOT set here.
	RegisterShares(ctx context.Context, s ShareCapitalInput) (SharesAck, error)
	// GetShares is "get shares".
	GetShares(ctx context.Context, transactionRef string) (SharesSnapshot, error)
	// UpdateShares is "update shares". The collection demands pricePerShare whenever the
	// ordinary or preference share counts change, so it is a required argument.
	UpdateShares(ctx context.Context, s ShareCapitalInput) (SharesAck, error)
	// RegisterIndividual is "register affiliate - individual".
	RegisterIndividual(ctx context.Context, transactionRef string, a IndividualAffiliate) (AffiliateAck, error)
	// RegisterCorporate is "register affiliate - corporate".
	RegisterCorporate(ctx context.Context, transactionRef string, a CorporateAffiliate) (AffiliateAck, error)
	// ListAffiliates is "get affiliates".
	ListAffiliates(ctx context.Context, transactionRef string) ([]AffiliateRow, error)
	// UpdateAffiliate is "update affiliate - individual|corporate": keyed by AffiliateKey.
	UpdateAffiliate(ctx context.Context, a AffiliatePatch) error
	// DeleteAffiliate is "delete affiliate".
	DeleteAffiliate(ctx context.Context, transactionRef, affiliateKey string) (AffiliateAck, error)
	// RegisterPSC is "register psc".
	RegisterPSC(ctx context.Context, p PSC) (AffiliateAck, error)
	// ListPSCs is "get psc".
	ListPSCs(ctx context.Context, transactionRef string) ([]PSCRow, error)
	// UpdatePSC is "update psc".
	UpdatePSC(ctx context.Context, p PSC) error
	// DeletePSC is "delete psc", keyed by pscKey.
	DeletePSC(ctx context.Context, transactionRef, pscKey string) error
	// GenerateRRR is "Get rrr" — the stamp-duty payment reference. CAC refuses until the
	// application is approved for stamp duty (surfaced as ErrNotReady).
	GenerateRRR(ctx context.Context, transactionRef, phoneNumber string) (StampDuty, error)
	// VerifyRRR is "Verify stamp duty payment".
	VerifyRRR(ctx context.Context, transactionRef, rrr string) (RRRVerification, error)
	// SubmitLLCRegistration is "submit registration" (step 8). DEBITS THE CAC WALLET.
	// This is the point of no return: the merchant's fee must be collected before it.
	SubmitLLCRegistration(ctx context.Context, transactionRef string, priority bool) (LLCSubmission, error)
	// ResubmitLLCRegistration is "update registration" (PUT /llc/register) — revalidates and
	// resends an application that was queried.
	ResubmitLLCRegistration(ctx context.Context, transactionRef string) (LLCSubmission, error)
	// LLCStatus is "status check".
	LLCStatus(ctx context.Context, transactionRef string) (LLCStatus, error)
	// LLCCertificate is "download certificate".
	LLCCertificate(ctx context.Context, transactionRef string) (Document, error)
	// LLCMemart is "download MEMART".
	LLCMemart(ctx context.Context, transactionRef string) (Document, error)
	// LLCStatusReport is "download status report".
	LLCStatusReport(ctx context.Context, transactionRef string) (Document, error)
	// LLCReceipt is "get receipt" — CAC's own charge breakdown for the application.
	// Because LLC charges are NOT fixed, this is the only authoritative figure to
	// reconcile the collected merchant fee against.
	LLCReceipt(ctx context.Context, transactionRef string) (LLCReceipt, error)
}

// ErrNotReady is CAC's "not yet" answer — e.g. stamp duty requested before the
// application is approved for it. Retry after the status advances; it is not a failure.
var ErrNotReady = errors.New("cac: the application is not ready for this step yet")

// ---------------------------------------------------------------------------
// Name reservation
// ---------------------------------------------------------------------------

// NameReservation is the name-reservation receipt.
type NameReservation struct {
	ReservationCode string `json:"reservationCode"`
	NextStepURL     string `json:"nextStepUrl"`
	CreatedDate     string `json:"createdDate"`
	ExpiryDate      string `json:"expiryDate"`
}

// ExpiredBefore reports whether the reservation is past its CAC expiry at t. An
// unparseable or absent date reports NOT expired — the safer default, because treating an
// unknown date as expired would block a live application; the submission itself fails
// loudly at CAC if the code really has lapsed.
func (r NameReservation) ExpiredBefore(t time.Time) bool {
	d, ok := parseCACDate(r.ExpiryDate)
	if !ok {
		return false
	}
	return t.After(d)
}

// Expired is ExpiredBefore(time.Now()).
func (r NameReservation) Expired() bool { return r.ExpiredBefore(time.Now()) }

// parseCACDate reads CAC's timestamp forms: RFC3339, the fractional form with no zone
// ("2026-06-13T13:17:36.216851558"), and plain YYYY-MM-DD.
func parseCACDate(s string) (time.Time, bool) {
	s = strings.TrimSpace(s)
	if s == "" {
		return time.Time{}, false
	}
	for _, layout := range []string{time.RFC3339Nano, "2006-01-02T15:04:05.999999999", "2006-01-02T15:04:05", "2006-01-02"} {
		if t, err := time.Parse(layout, s); err == nil {
			return t, true
		}
	}
	return time.Time{}, false
}

func (c *httpProvider) ReserveLLCName(ctx context.Context, proposedName string, t CompanyType) (NameReservation, error) {
	name := strings.TrimSpace(proposedName)
	if name == "" {
		return NameReservation{}, errors.New("cac: name reservation needs a proposed name")
	}
	if !t.Valid() {
		if isPartnershipType(string(t)) {
			return NameReservation{}, fmt.Errorf("cac: %w (asked for %q)", ErrLPRegistrationUnsupported, t)
		}
		return NameReservation{}, fmt.Errorf("cac: unknown company type %q — the documented values are %s",
			t, strings.Join(companyTypes(), " | "))
	}
	var out struct {
		NameReservation struct {
			ReservationCode string `json:"reservationCode"`
			NextStepURL     string `json:"nextStepUrl"`
			CreatedDate     string `json:"createdDate"`
			ExpiryDate      string `json:"expiryDate"`
		} `json:"data"`
	}
	// The reservation body nests a second envelope: {statusCode, message, data:{…}}.
	if err := c.postVAS(ctx, llcPrefix+"/name-reservation",
		map[string]any{"proposedName": name, "companyTypes": string(t)}, &out); err != nil {
		return NameReservation{}, err
	}
	r := NameReservation(out.NameReservation)
	if strings.TrimSpace(r.ReservationCode) == "" {
		return NameReservation{}, errors.New("cac: name reservation returned no reservationCode")
	}
	return r, nil
}

// ---------------------------------------------------------------------------
// Objects of memorandum (AI assist)
// ---------------------------------------------------------------------------

// GeneratedObjects is the generate-objects payload. shareInfo.companyTypes come back
// empty on this route, so only the objects are modelled.
type GeneratedObjects struct {
	ObjectsOfMem        []string `json:"objectsOfMem"`
	MinimumShareCapital int64    `json:"minimumShareCapital"`
	MinimumCapitalWords string   `json:"minimumShareCapitalInWords"`
}

// MaxObjectsToGenerate caps the countOfObjects the generate-objects route will ask CAC to
// draft. The number comes from a client body and sizes two things this package cannot take
// back: an upstream AI generation, and — on the sandbox twin — the capacity of a make(). No
// memorandum of association carries this many objects, so the ceiling costs no real
// application, and the domain layer refuses the same range with a 422 before it gets here.
const MaxObjectsToGenerate = 25

// checkObjectCount is the shared gate for both planes of the generate-objects call.
func checkObjectCount(count int) error {
	if count <= 0 {
		return errors.New("cac: object count must be at least 1")
	}
	if count > MaxObjectsToGenerate {
		return fmt.Errorf("cac: object count %d is above the %d objects this route drafts", count, MaxObjectsToGenerate)
	}
	return nil
}

func (c *httpProvider) GenerateObjects(ctx context.Context, count int, natureOfBusiness []string) (GeneratedObjects, error) {
	if err := checkObjectCount(count); err != nil {
		return GeneratedObjects{}, err
	}
	if len(natureOfBusiness) == 0 {
		return GeneratedObjects{}, errors.New("cac: generating objects needs at least one nature-of-business value")
	}
	// Documented inner shape is data.data.{objectsOfMem,shareInfo,companyTypes}.
	var inner struct {
		Data struct {
			ObjectsOfMem []string `json:"objectsOfMem"`
			ShareInfo    struct {
				MinimumShareCapital     int64  `json:"minimumShareCapital"`
				MinimumShareCapitalText string `json:"minimumShareCapitalInWords"`
			} `json:"shareInfo"`
		} `json:"data"`
	}
	if err := c.postVAS(ctx, aiPrefix+"/generate-objects",
		map[string]any{"countOfObjects": count, "natureOfBusiness": natureOfBusiness}, &inner); err != nil {
		return GeneratedObjects{}, err
	}
	return GeneratedObjects{
		ObjectsOfMem:        inner.Data.ObjectsOfMem,
		MinimumShareCapital: inner.Data.ShareInfo.MinimumShareCapital,
		MinimumCapitalWords: inner.Data.ShareInfo.MinimumShareCapitalText,
	}, nil
}

// ShareAnalysisRow is one company-type → minimum-share-capital recommendation.
type ShareAnalysisRow struct {
	CompanyType  string `json:"companyType"`
	ShareCapital int64  `json:"shareCapital"`
	InWords      string `json:"shareCapitalInWords"`
}

// ObjectConstraint is one restricted or prohibited object with CAC's explanation.
type ObjectConstraint struct {
	Object   string   `json:"object"`
	Info     string   `json:"info"`
	Keywords []string `json:"keywords"`
}

// MinimumCapital is CAC's answer to "what share capital must this company have".
type MinimumCapital struct {
	MinimumShareCapital int64  `json:"minimumShareCapital"`
	InWords             string `json:"minimumShareCapitalInWords"`
	Message             string `json:"message"`
}

// ObjectMismatch lists objects that do not align with the principal activity.
type ObjectMismatch struct {
	Message string   `json:"message"`
	Objects []string `json:"objects"`
}

// ObjectConstraints is the documented data.shareAnalysis.objectAnalysis block. The two
// lists are kept apart because they mean different things to the applicant: a
// RESTRICTED object can still be filed, but only with the named regulator's
// approval-in-principle attached as supportingDocument; a PROHIBITED object (negative
// list) cannot be filed at all, so the domain must refuse before charging the merchant.
type ObjectConstraints struct {
	Restricted []ObjectConstraint `json:"restricted"`
	Prohibited []ObjectConstraint `json:"prohibited"`
}

// ObjectAnalysis is the analyse-objects verdict — CAC's answer to "what share capital,
// what approvals, and do my objects match my principal activity". Blocked reports the
// condition that must be resolved before submitting.
type ObjectAnalysis struct {
	CompanyTypes []ShareAnalysisRow `json:"companyTypes"`
	ShareInfo    struct {
		Data    MinimumCapital `json:"data"`
		Outlier ObjectMismatch `json:"outlier"`
	} `json:"shareInfo"`
	// Constraints is the nested objectAnalysis block. Reading the lists off the top
	// level (as an earlier draft did) always yielded empty, which silently approved
	// negative-list applications.
	Constraints ObjectConstraints `json:"objectAnalysis"`
}

// RequiresApproval reports any object CAC says needs prior regulatory approval.
func (o ObjectAnalysis) RequiresApproval() bool { return len(o.Constraints.Restricted) > 0 }

// Forbidden reports any object on the negative list. Such an application cannot be
// filed at all, so the domain must stop before charging the merchant.
func (o ObjectAnalysis) Forbidden() bool { return len(o.Constraints.Prohibited) > 0 }

// MinimumShareCapital is the highest minimum CAC demands across the recommendations.
func (o ObjectAnalysis) MinimumShareCapital() int64 {
	best := o.ShareInfo.Data.MinimumShareCapital
	for _, r := range o.CompanyTypes {
		if r.ShareCapital > best {
			best = r.ShareCapital
		}
	}
	return best
}

func (c *httpProvider) AnalyseObjects(ctx context.Context, objects []string, principalActivity string) (ObjectAnalysis, error) {
	if len(objects) == 0 {
		return ObjectAnalysis{}, errors.New("cac: object analysis needs at least one object")
	}
	// Documented inner shape is data.shareAnalysis.{companyTypes,shareInfo,objectAnalysis}.
	var inner struct {
		ShareAnalysis ObjectAnalysis `json:"shareAnalysis"`
	}
	body := map[string]any{"objects": objects}
	if pa := strings.TrimSpace(principalActivity); pa != "" {
		body["principalBusinessActivity"] = pa
	}
	if err := c.postVAS(ctx, aiPrefix+"/analyse-objects", body, &inner); err != nil {
		return ObjectAnalysis{}, err
	}
	return inner.ShareAnalysis, nil
}

// ---------------------------------------------------------------------------
// Nature of business
// ---------------------------------------------------------------------------

// BusinessCategory is one nature-of-business category. The id is an opaque CAC key
// (e.g. "NKIEuD") and must be fed to NatureOfBusiness, never derived from the name.
type BusinessCategory struct {
	ID   string `json:"category_id"`
	Name string `json:"category_name"`
}

func (c *httpProvider) NatureOfBusinessCategories(ctx context.Context) ([]BusinessCategory, error) {
	var out []BusinessCategory
	if err := c.getVAS(ctx, llcPrefix+"/nob/categories", &out); err != nil {
		return nil, err
	}
	return out, nil
}

func (c *httpProvider) NatureOfBusiness(ctx context.Context, categoryID string) ([]string, error) {
	id, err := refPath(categoryID)
	if err != nil {
		return nil, fmt.Errorf("cac: nature-of-business category: %w", err)
	}
	var out []string
	if err := c.getVAS(ctx, llcPrefix+"/nob/"+id, &out); err != nil {
		return nil, err
	}
	return out, nil
}

// ---------------------------------------------------------------------------
// Company registration (forward + backward)
// ---------------------------------------------------------------------------

// AddressBlock is one LLC address. The company payload uses "street"; affiliate
// payloads use "streetInfo", so both are carried and only the relevant one is emitted.
type AddressBlock struct {
	Country    string `json:"country,omitempty"`
	State      string `json:"state,omitempty"`
	LGA        string `json:"lga,omitempty"`
	City       string `json:"city,omitempty"`
	Street     string `json:"street,omitempty"`
	StreetInfo string `json:"streetInfo,omitempty"`
}

// Empty reports whether the address carries nothing CAC could use.
func (a AddressBlock) Empty() bool {
	return strings.TrimSpace(a.State+a.LGA+a.City+a.Street+a.StreetInfo+a.Country) == ""
}

// CompanyAddress is the company's registered + head-office map.
type CompanyAddress struct {
	RegisteredAddress *AddressBlock `json:"registeredAddress,omitempty"`
	HeadOffice        *AddressBlock `json:"headOffice,omitempty"`
}

// CompanyRegistration is the register-company body, and — because every field is
// omitempty and TransactionRef is mandatory — the update-company body too. CAC applies
// only the keys present, so a partial struct is an intentional patch.
//
// Field-name caveat: the docs' key table calls the principal activity
// "principalBusinessActivity", but every working sample (register, get company, the
// submission echo) spells it "principalActivityDescription". This provider emits the
// sample spelling, which is the one proven against the API.
type CompanyRegistration struct {
	TransactionRef           string          `json:"transactionRef,omitempty"`
	ReservationCode          string          `json:"reservationCode,omitempty"`
	CompanyType              CompanyType     `json:"companyType,omitempty"`
	NatureOfBusinessCategory string          `json:"natureOfBusinessCategory,omitempty"`
	NatureOfBusiness         string          `json:"natureOfBusiness,omitempty"`
	PrincipalActivity        string          `json:"principalActivityDescription,omitempty"`
	CompanyEmail             string          `json:"companyEmail,omitempty"`
	PhoneNumber              string          `json:"phoneNumber,omitempty"`
	CompanyAddress           *CompanyAddress `json:"companyAddress,omitempty"`
	ObjectsOfMem             []string        `json:"objectsOfMem,omitempty"`
	// SupportingDocument is base64 (no data-URL prefix in the LLC samples). Required in
	// practice for objects that need regulatory approval.
	SupportingDocument string `json:"supportingDocument,omitempty"`
}

// CompanyAck is the register-company receipt.
type CompanyAck struct {
	TransactionRef string `json:"transactionRef"`
	NextStepURL    string `json:"nextStepUrl"`
}

// CompanyDraft is the saved application as /llc/company/{ref} returns it.
type CompanyDraft struct {
	TransactionRef           string         `json:"transactionRef"`
	ProposedName             string         `json:"proposedName"`
	ReservationCode          string         `json:"reservationCode"`
	CompanyType              string         `json:"companyType"`
	NatureOfBusinessCategory string         `json:"natureOfBusinessCategory"`
	NatureOfBusiness         string         `json:"natureOfBusiness"`
	PrincipalActivity        string         `json:"principalActivityDescription"`
	CompanyEmail             string         `json:"companyEmail"`
	PhoneNumber              string         `json:"phoneNumber"`
	ObjectsOfMem             []string       `json:"objectsOfMem"`
	RCNumber                 string         `json:"rcNumber"`
	EntityType               string         `json:"entityType"`
	Tin                      string         `json:"tin"`
	RegistrationDate         string         `json:"registrationDate"`
	RegistrationStatus       string         `json:"registrationStatus"`
	CompanyAddresses         []DraftAddress `json:"companyAddresses"`
}

// DraftAddress is one echoed address with its CAC type label.
type DraftAddress struct {
	Country string `json:"country"`
	State   string `json:"state"`
	LGA     string `json:"lga"`
	City    string `json:"city"`
	Street  string `json:"street"`
	Type    string `json:"type"`
}

// Submitted reports whether the draft has been sent to CAC. NOT_SUBMITTED is the
// documented pre-submission value.
func (d CompanyDraft) Submitted() bool {
	return !strings.EqualFold(strings.TrimSpace(d.RegistrationStatus), "NOT_SUBMITTED")
}

func (c *httpProvider) RegisterCompany(ctx context.Context, req CompanyRegistration) (CompanyAck, error) {
	if strings.TrimSpace(req.ReservationCode) == "" {
		return CompanyAck{}, errors.New("cac: register company needs the reservationCode from ReserveLLCName")
	}
	if req.CompanyType != "" && !req.CompanyType.Valid() {
		if isPartnershipType(string(req.CompanyType)) {
			return CompanyAck{}, fmt.Errorf("cac: %w (asked for %q)", ErrLPRegistrationUnsupported, req.CompanyType)
		}
		return CompanyAck{}, fmt.Errorf("cac: unknown company type %q", req.CompanyType)
	}
	if len(req.ObjectsOfMem) == 0 {
		return CompanyAck{}, errors.New("cac: register company needs objectsOfMem — call GenerateObjects or supply the company's own")
	}
	var ack CompanyAck
	if err := c.postVAS(ctx, llcPrefix+"/company", req, &ack); err != nil {
		return CompanyAck{}, err
	}
	if strings.TrimSpace(ack.TransactionRef) == "" {
		return CompanyAck{}, errors.New("cac: register company returned no transactionRef")
	}
	return ack, nil
}

func (c *httpProvider) UpdateCompany(ctx context.Context, patch CompanyRegistration) error {
	if strings.TrimSpace(patch.TransactionRef) == "" {
		return errors.New("cac: update company needs a transactionRef")
	}
	// Nothing to change is a caller bug, not a no-op PUT.
	if patch.ReservationCode != "" || len(patch.ObjectsOfMem) > 0 || patch.CompanyType != "" {
		return errors.New("cac: reservationCode, companyType and objectsOfMem cannot all be re-sent as an update patch — pass only the fields CAC queried")
	}
	if patch.CompanyEmail == "" && patch.PhoneNumber == "" && patch.CompanyAddress == nil &&
		patch.NatureOfBusiness == "" && patch.NatureOfBusinessCategory == "" && patch.PrincipalActivity == "" &&
		patch.SupportingDocument == "" {
		return errors.New("cac: update company needs at least one field to change")
	}
	return c.call(ctx, http.MethodPut, llcPrefix+"/company", nil, patch, nil)
}

func (c *httpProvider) GetCompany(ctx context.Context, transactionRef string) (CompanyDraft, error) {
	ref, err := refPath(transactionRef)
	if err != nil {
		return CompanyDraft{}, fmt.Errorf("cac: get company: %w", err)
	}
	var out CompanyDraft
	if err := c.getVAS(ctx, llcPrefix+"/company/"+ref, &out); err != nil {
		return CompanyDraft{}, err
	}
	return out, nil
}

// ---------------------------------------------------------------------------
// Share capital
// ---------------------------------------------------------------------------

// ShareCapitalInput is the register/update shares body. Numbers are plain share counts
// and naira, never kobo. UpdateShares requires PricePerShare whenever a count changes.
type ShareCapitalInput struct {
	TransactionRef        string  `json:"transactionRef,omitempty"`
	OrdinaryIssuedShare   int64   `json:"ordinaryIssuedShare,omitempty"`
	PreferenceIssuedShare int64   `json:"preferenceIssuedShare,omitempty"`
	PricePerShare         float64 `json:"pricePerShare,omitempty"`
}

// ShareClass is one ordinary/preference breakdown row.
type ShareClass struct {
	IssuedShare     float64 `json:"issuedShare"`
	IssuedShareText string  `json:"issuedShareInWords"`
	PricePerShare   float64 `json:"pricePerShare"`
	ShareDivision   float64 `json:"shareDivision"`
}

// SharesAck is the register/update shares receipt.
type SharesAck struct {
	TransactionRef    string     `json:"transactionRef"`
	ShareCapital      int64      `json:"shareCapital"`
	ShareCapitalWords string     `json:"shareCapitalInWords"`
	NextStepURL       string     `json:"nextStepUrl"`
	Ordinary          ShareClass `json:"ordinary"`
	Preference        ShareClass `json:"preference"`
}

// UnmarshalJSON flattens CAC's shareDetails.{ordinaryShare,preferenceShare} map.
func (s *SharesAck) UnmarshalJSON(b []byte) error {
	var raw struct {
		TransactionRef    string `json:"transactionRef"`
		ShareCapital      int64  `json:"shareCapital"`
		ShareCapitalWords string `json:"shareCapitalInWords"`
		NextStepURL       string `json:"nextStepUrl"`
		ShareDetails      struct {
			OrdinaryShare   ShareClass `json:"ordinaryShare"`
			PreferenceShare ShareClass `json:"preferenceShare"`
		} `json:"shareDetails"`
	}
	if err := json.Unmarshal(b, &raw); err != nil {
		return err
	}
	s.TransactionRef = raw.TransactionRef
	s.ShareCapital = raw.ShareCapital
	s.ShareCapitalWords = raw.ShareCapitalWords
	s.NextStepURL = raw.NextStepURL
	s.Ordinary = raw.ShareDetails.OrdinaryShare
	s.Preference = raw.ShareDetails.PreferenceShare
	return nil
}

// SharesSnapshot is the saved share block from /llc/shares/{ref}.
type SharesSnapshot struct {
	OrdinaryIssuedShare     int64   `json:"ordinaryIssuedShare"`
	OrdinaryShareDivision   float64 `json:"ordinaryShareDivision"`
	PreferenceIssuedShare   int64   `json:"preferenceIssuedShare"`
	PreferenceShareDivision float64 `json:"preferenceShareDivision"`
	PricePerShare           float64 `json:"pricePerShare"`
	ShareCapital            int64   `json:"shareCapital"`
	ShareCapitalWords       string  `json:"shareCapitalInWords"`
	OrdinaryIssuedWords     string  `json:"ordinaryIssuedShareInWords"`
	PreferenceIssuedWords   string  `json:"preferenceIssuedShareInWords"`
}

func (c *httpProvider) RegisterShares(ctx context.Context, in ShareCapitalInput) (SharesAck, error) {
	if strings.TrimSpace(in.TransactionRef) == "" {
		return SharesAck{}, errors.New("cac: register shares needs the company's transactionRef")
	}
	if in.OrdinaryIssuedShare <= 0 {
		return SharesAck{}, errors.New("cac: register shares needs a positive ordinaryIssuedShare")
	}
	if in.PricePerShare <= 0 {
		return SharesAck{}, errors.New("cac: register shares needs a positive pricePerShare")
	}
	var ack SharesAck
	if err := c.postVAS(ctx, llcPrefix+"/shares", in, &ack); err != nil {
		return SharesAck{}, err
	}
	return ack, nil
}

func (c *httpProvider) UpdateShares(ctx context.Context, in ShareCapitalInput) (SharesAck, error) {
	if strings.TrimSpace(in.TransactionRef) == "" {
		return SharesAck{}, errors.New("cac: update shares needs a transactionRef")
	}
	// Documented rule: any change to the ordinary or preference counts must re-send
	// pricePerShare, or CAC recomputes the capital against a zero price.
	if (in.OrdinaryIssuedShare != 0 || in.PreferenceIssuedShare != 0) && in.PricePerShare <= 0 {
		return SharesAck{}, errors.New("cac: update shares: pricePerShare must accompany a change to the share counts")
	}
	var ack SharesAck
	if err := c.call(ctx, http.MethodPut, llcPrefix+"/shares", nil, in, &ack); err != nil {
		return SharesAck{}, err
	}
	return ack, nil
}

func (c *httpProvider) GetShares(ctx context.Context, transactionRef string) (SharesSnapshot, error) {
	ref, err := refPath(transactionRef)
	if err != nil {
		return SharesSnapshot{}, fmt.Errorf("cac: get shares: %w", err)
	}
	var out SharesSnapshot
	if err := c.getVAS(ctx, llcPrefix+"/shares/"+ref, &out); err != nil {
		return SharesSnapshot{}, err
	}
	return out, nil
}

// ---------------------------------------------------------------------------
// Affiliates
// ---------------------------------------------------------------------------

// ShareAllotment is the per-affiliate distribution. Fractions appear in the docs
// (2000.00), so these are float64. The sum across shareholders must equal the
// shareCapital registered via RegisterShares — CAC queries the application otherwise.
type ShareAllotment struct {
	AllottedOrdinaryShares   float64 `json:"allottedOrdinaryShares,omitempty"`
	AllottedPreferenceShares float64 `json:"allottedPreferenceShares,omitempty"`
}

// MeansOfID is an affiliate identity document. Image may be omitted when IDType is NIN.
type MeansOfID struct {
	IDType   string `json:"idType,omitempty"`
	IDNumber string `json:"idNumber,omitempty"`
	Image    string `json:"image,omitempty"`
}

// IndividualAffiliate is the /llc/affiliates "individual" map.
type IndividualAffiliate struct {
	Surname            string          `json:"surname,omitempty"`
	Firstname          string          `json:"firstname,omitempty"`
	OtherName          string          `json:"otherName,omitempty"`
	Occupation         string          `json:"occupation,omitempty"`
	Nationality        string          `json:"nationality,omitempty"`
	DOB                string          `json:"dob,omitempty"`
	Gender             string          `json:"gender,omitempty"`
	Email              string          `json:"email,omitempty"`
	PhoneNumber        string          `json:"phoneNumber,omitempty"`
	AffiliateType      []string        `json:"affiliateType,omitempty"`
	ServiceAddress     *AddressBlock   `json:"serviceAddress,omitempty"`
	ResidentialAddress *AddressBlock   `json:"residentialAddress,omitempty"`
	MeansOfID          *MeansOfID      `json:"meansOfId,omitempty"`
	Signature          string          `json:"signature,omitempty"`
	Passport           string          `json:"passport,omitempty"`
	IsShareholder      bool            `json:"isShareholder"`
	ShareAllotment     *ShareAllotment `json:"shareAllotment,omitempty"`
}

// CorporateAffiliate is the /llc/affiliates "corporate" map.
type CorporateAffiliate struct {
	IsForeign          bool            `json:"isForeign"`
	IsGovernmentAgency bool            `json:"isGovernmentAgency"`
	RCNumber           string          `json:"rcNumber,omitempty"`
	CompanyName        string          `json:"companyName,omitempty"`
	ContactEmail       string          `json:"contactEmail,omitempty"`
	ContactPhoneNumber string          `json:"contactPhoneNumber,omitempty"`
	ContactSignature   string          `json:"contactSignature,omitempty"`
	AffiliateType      []string        `json:"affiliateType,omitempty"`
	ServiceAddress     *AddressBlock   `json:"serviceAddress,omitempty"`
	IsShareholder      bool            `json:"isShareholder"`
	ShareAllotment     *ShareAllotment `json:"shareAllotment,omitempty"`
}

// AffiliateAck is the affiliate/psc creation receipt. AffiliateKey is required for every
// later update, delete, and PSC reference.
type AffiliateAck struct {
	AffiliateKey string `json:"affiliateKey"`
	PSCKey       string `json:"pscKey"`
	NextStepURL  string `json:"nextStepUrl"`
}

// Key returns whichever identifier CAC handed back (affiliateKey for /affiliates and
// /psc POST, pscKey for DELETE).
func (a AffiliateAck) Key() string {
	if strings.TrimSpace(a.AffiliateKey) != "" {
		return a.AffiliateKey
	}
	return a.PSCKey
}

// AffiliateRow is one saved affiliate. Field spellings differ from the REQUEST bodies
// (firstName not firstname, meansOfIdType/idNumber flattened, allotedOrdinaryShares is
// misspelled by CAC and must be read as spelled) so this is a separate type on purpose.
type AffiliateRow struct {
	KeyID                string         `json:"keyId"`
	AffiliateDataType    string         `json:"affiliateDataType"`
	AffiliateType        []string       `json:"affiliateType"`
	IsShareholder        bool           `json:"isShareholder"`
	Surname              string         `json:"surname"`
	FirstName            string         `json:"firstName"`
	OtherName            string         `json:"otherName"`
	Occupation           string         `json:"occupation"`
	Nationality          string         `json:"nationality"`
	DOB                  string         `json:"dob"`
	Gender               string         `json:"gender"`
	Email                string         `json:"email"`
	PhoneNumber          string         `json:"phoneNumber"`
	MeansOfIDType        string         `json:"meansOfIdType"`
	MeansOfIDNumber      string         `json:"meansOfIdNumber"`
	MeansOfIDImage       string         `json:"meansOfIdImage"`
	Passport             string         `json:"passport"`
	Signature            string         `json:"signature"`
	IsForeign            *bool          `json:"isForeign"`
	RCNumber             string         `json:"rcNumber"`
	CompanyName          string         `json:"companyName"`
	CorporateEmail       string         `json:"corporateEmail"`
	CorporatePhoneNumber string         `json:"corporatePhoneNumber"`
	CorporateSignature   string         `json:"corporateSignature"`
	AllottedOrdinary     float64        `json:"allotedOrdinaryShares"`
	AllottedPreference   float64        `json:"allotedPreferenceShares"`
	Addresses            []DraftAddress `json:"addresses"`
}

// DisplayName renders the affiliate as a person or a company, whichever this row is.
func (a AffiliateRow) DisplayName() string {
	if strings.EqualFold(a.AffiliateDataType, "CORPORATE") {
		return pOr(a.CompanyName, a.Surname)
	}
	return strings.TrimSpace(pOr(a.FirstName, "") + " " + pOr(a.Surname, ""))
}

// Corporate reports whether this affiliate is another entity.
func (a AffiliateRow) Corporate() bool {
	return strings.EqualFold(a.AffiliateDataType, "CORPORATE")
}

// AffiliatePatch is the update-affiliate body: TransactionRef + AffiliateKey select the
// row and every other non-empty field is applied.
type AffiliatePatch struct {
	TransactionRef     string          `json:"transactionRef"`
	AffiliateKey       string          `json:"affiliateKey"`
	Surname            string          `json:"surname,omitempty"`
	Firstname          string          `json:"firstname,omitempty"`
	OtherName          string          `json:"otherName,omitempty"`
	Occupation         string          `json:"occupation,omitempty"`
	Nationality        string          `json:"nationality,omitempty"`
	DOB                string          `json:"dob,omitempty"`
	Gender             string          `json:"gender,omitempty"`
	Email              string          `json:"email,omitempty"`
	PhoneNumber        string          `json:"phoneNumber,omitempty"`
	AffiliateType      []string        `json:"affiliateType,omitempty"`
	ServiceAddress     *AddressBlock   `json:"serviceAddress,omitempty"`
	ResidentialAddress *AddressBlock   `json:"residentialAddress,omitempty"`
	MeansOfID          *MeansOfID      `json:"meansOfId,omitempty"`
	Signature          string          `json:"signature,omitempty"`
	IsForeign          *bool           `json:"isForeign,omitempty"`
	RCNumber           string          `json:"rcNumber,omitempty"`
	CompanyName        string          `json:"companyName,omitempty"`
	ContactEmail       string          `json:"contactEmail,omitempty"`
	ContactPhoneNumber string          `json:"contactPhoneNumber,omitempty"`
	ContactSignature   string          `json:"contactSignature,omitempty"`
	IsShareholder      *bool           `json:"isShareholder,omitempty"`
	ShareAllotment     *ShareAllotment `json:"shareAllotment,omitempty"`
}

func (c *httpProvider) RegisterIndividual(ctx context.Context, transactionRef string, a IndividualAffiliate) (AffiliateAck, error) {
	return c.registerAffiliate(ctx, transactionRef, "individual", a)
}

func (c *httpProvider) RegisterCorporate(ctx context.Context, transactionRef string, a CorporateAffiliate) (AffiliateAck, error) {
	if !a.IsForeign && strings.TrimSpace(a.RCNumber) == "" {
		return AffiliateAck{}, errors.New("cac: a Nigerian corporate affiliate needs its rcNumber — CAC verifies it before accepting the row")
	}
	return c.registerAffiliate(ctx, transactionRef, "corporate", a)
}

// CountryOfIncorporation is inferred from the service address, which is the only country
// the corporate payload carries.
func (a CorporateAffiliate) CountryOfIncorporation() string {
	if a.ServiceAddress == nil {
		return ""
	}
	return a.ServiceAddress.Country
}

func (c *httpProvider) registerAffiliate(ctx context.Context, transactionRef, kind string, payload any) (AffiliateAck, error) {
	if strings.TrimSpace(transactionRef) == "" {
		return AffiliateAck{}, errors.New("cac: adding an affiliate needs the company's transactionRef")
	}
	body := map[string]any{"transactionRef": transactionRef, kind: payload}
	var ack AffiliateAck
	if err := c.postVAS(ctx, llcPrefix+"/affiliates", body, &ack); err != nil {
		return AffiliateAck{}, err
	}
	if ack.Key() == "" {
		return AffiliateAck{}, fmt.Errorf("cac: %s affiliate created but returned no affiliateKey", kind)
	}
	return ack, nil
}

func (c *httpProvider) ListAffiliates(ctx context.Context, transactionRef string) ([]AffiliateRow, error) {
	ref, err := refPath(transactionRef)
	if err != nil {
		return nil, fmt.Errorf("cac: get affiliates: %w", err)
	}
	var out []AffiliateRow
	if err := c.getVAS(ctx, llcPrefix+"/affiliates/"+ref, &out); err != nil {
		return nil, err
	}
	return out, nil
}

func (c *httpProvider) UpdateAffiliate(ctx context.Context, patch AffiliatePatch) error {
	if strings.TrimSpace(patch.TransactionRef) == "" || strings.TrimSpace(patch.AffiliateKey) == "" {
		return errors.New("cac: update affiliate needs both transactionRef and affiliateKey")
	}
	return c.call(ctx, http.MethodPut, llcPrefix+"/affiliates", nil, patch, nil)
}

func (c *httpProvider) DeleteAffiliate(ctx context.Context, transactionRef, affiliateKey string) (AffiliateAck, error) {
	if strings.TrimSpace(transactionRef) == "" || strings.TrimSpace(affiliateKey) == "" {
		return AffiliateAck{}, errors.New("cac: delete affiliate needs both transactionRef and affiliateKey")
	}
	var ack AffiliateAck
	// DELETE with a JSON body: gin/net-http both allow it and CAC documents it this way.
	if err := c.call(ctx, http.MethodDelete, llcPrefix+"/affiliates", nil,
		map[string]any{"transactionRef": transactionRef, "affiliateKey": affiliateKey}, &ack); err != nil {
		return AffiliateAck{}, err
	}
	return ack, nil
}

// ---------------------------------------------------------------------------
// Persons with significant control
// ---------------------------------------------------------------------------

// LegalOwner ties a controlled share percentage to an affiliate key.
type LegalOwner struct {
	AffiliateKey string  `json:"affiliateKey"`
	SharePercent float64 `json:"sharePercent"`
}

// ControlDetails is one of directShareDetails / inDirectShareDetails. CAC's own key
// spelling for the indirect map is "inDirectShareDetails" (capital D) on POST and
// "indirectShareDetails" on PUT, so both are emitted on create to cover the mismatch.
type ControlDetails struct {
	SharePercent float64      `json:"sharePercent,omitempty"`
	LegalOwners  []LegalOwner `json:"legalOwners,omitempty"`
}

// PEPDetails is required when IsPEP is true.
type PEPDetails struct {
	ReasonForPEP string `json:"reasonForPep,omitempty"`
	PEPType      string `json:"pepType,omitempty"`
	RoleOfPEP    string `json:"roleOfPep,omitempty"`
	OfficeOfPEP  string `json:"officeOfPep,omitempty"`
}

// PLCDetails is required when a PSC affiliate is a listed company.
type PLCDetails struct {
	StockExchangeID string `json:"stockExchangeId,omitempty"`
	IdentifierCode  string `json:"identifierCode,omitempty"`
	TickerCode      string `json:"tickerCode,omitempty"`
}

// StateOwnedDetails is required when a PSC affiliate is state-owned.
type StateOwnedDetails struct {
	ModeOfFormation string `json:"modeOfFormation,omitempty"`
	NameOfLaw       string `json:"nameOfLaw,omitempty"`
	DateOfEnactment string `json:"dateOfEnactment,omitempty"`
}

// PSCAffiliateDetails is required when IsPSCAffiliated is true.
type PSCAffiliateDetails struct {
	EntityName            string             `json:"entityName,omitempty"`
	EntityNumber          string             `json:"entityNumber,omitempty"`
	IsAffiliatePLC        bool               `json:"isAffiliatePlc"`
	PLCDetails            *PLCDetails        `json:"plcDetails,omitempty"`
	IsAffiliateStateOwned bool               `json:"isAffiliateStateOwned"`
	StateAffiliateDetails *StateOwnedDetails `json:"stateAffiliateDetails,omitempty"`
	CanChangeDirectors    bool               `json:"canChangeDirectors"`
	HasSignificantControl bool               `json:"hasSignificantControlOfCompany"`
}

// PSC is the register/update-psc body: a person (same fields as an individual
// affiliate) plus the control, PEP and affiliation blocks.
type PSC struct {
	TransactionRef string `json:"transactionRef,omitempty"`
	// AffiliateKey references an existing affiliate. Omit it to register a new person as
	// a PSC in one call, in which case the personal fields below are required.
	AffiliateKey       string          `json:"affiliateKey,omitempty"`
	Surname            string          `json:"surname,omitempty"`
	Firstname          string          `json:"firstname,omitempty"`
	OtherName          string          `json:"otherName,omitempty"`
	Occupation         string          `json:"occupation,omitempty"`
	Nationality        string          `json:"nationality,omitempty"`
	DOB                string          `json:"dob,omitempty"`
	Gender             string          `json:"gender,omitempty"`
	Email              string          `json:"email,omitempty"`
	PhoneNumber        string          `json:"phoneNumber,omitempty"`
	AffiliateType      []string        `json:"affiliateType,omitempty"`
	ServiceAddress     *AddressBlock   `json:"serviceAddress,omitempty"`
	ResidentialAddress *AddressBlock   `json:"residentialAddress,omitempty"`
	MeansOfID          *MeansOfID      `json:"meansOfId,omitempty"`
	Signature          string          `json:"signature,omitempty"`
	Passport           string          `json:"passport,omitempty"`
	OwnsDirectShares   bool            `json:"ownsDirectShares"`
	DirectShareDetails *ControlDetails `json:"directShareDetails,omitempty"`
	// Indirect map: "inDirectShareDetails" on create (CAC's spelling), plus the
	// normalised key for the update route.
	OwnsIndirectShares    bool                 `json:"ownsIndirectShares"`
	InDirectDetails       *ControlDetails      `json:"inDirectShareDetails,omitempty"`
	IndirectDetailsAlt    *ControlDetails      `json:"indirectShareDetails,omitempty"`
	IsPEP                 bool                 `json:"isPep"`
	PEPDetails            *PEPDetails          `json:"pepDetails,omitempty"`
	IsPSCAffiliated       bool                 `json:"isPscAffiliated"`
	PSCAffiliate          *PSCAffiliateDetails `json:"pscAffiliateDetails,omitempty"`
	CanChangeDirectors    bool                 `json:"canChangeDirectors,omitempty"`
	HasSignificantControl bool                 `json:"hasSignificantControlOfCompany,omitempty"`
}

// PSCRow is one saved PSC as /llc/psc/{ref} returns it — flat, with the share and PEP
// fields hoisted to the top level (directSharePercent, pepReason), which is why it is a
// separate type from PSC.
type PSCRow struct {
	KeyID                 string            `json:"keyId"`
	AffiliateType         []string          `json:"affiliateType"`
	Surname               string            `json:"surname"`
	FirstName             string            `json:"firstName"`
	OtherName             string            `json:"otherName"`
	Occupation            string            `json:"occupation"`
	Nationality           string            `json:"nationality"`
	DOB                   string            `json:"dob"`
	Gender                string            `json:"gender"`
	Email                 string            `json:"email"`
	PhoneNumber           string            `json:"phoneNumber"`
	MeansOfIDType         string            `json:"meansOfIdType"`
	MeansOfIDNumber       string            `json:"meansOfIdNumber"`
	MeansOfIDImage        string            `json:"meansOfIdImage"`
	Passport              string            `json:"passport"`
	Signature             string            `json:"signature"`
	OwnsDirectShares      bool              `json:"ownsDirectShares"`
	DirectSharePercent    string            `json:"directSharePercent"`
	DirectLegalOwners     map[string]string `json:"directLegalOwners"`
	OwnsIndirectShares    bool              `json:"ownsIndirectShares"`
	IndirectSharePercent  string            `json:"indirectSharePercent"`
	IndirectLegalOwners   map[string]string `json:"indirectLegalOwners"`
	IsPEP                 bool              `json:"isPep"`
	PEPReason             string            `json:"pepReason"`
	PEPType               string            `json:"pepType"`
	PEPRole               string            `json:"pepRole"`
	PEPOffice             string            `json:"pepOffice"`
	IsPSCAffiliated       bool              `json:"isPscAffiliated"`
	PSCEntityName         string            `json:"pscEntityName"`
	PSCEntityNumber       string            `json:"pscEntityNumber"`
	IsAffiliatePLC        bool              `json:"isAffiliatePlc"`
	PLCStockExchangeID    string            `json:"plcStockExchangeId"`
	PLCIdentifierCode     string            `json:"plcIdentifierCode"`
	PLCTickerCode         string            `json:"plcTickerCode"`
	IsStateOwned          bool              `json:"isStateOwned"`
	StateFormationMode    string            `json:"stateFormationMode"`
	StateLawName          string            `json:"stateLawName"`
	StateEnactmentDate    string            `json:"stateEnactmentDate"`
	CanChangeDirectors    *bool             `json:"canChangeDirectors"`
	HasSignificantControl *bool             `json:"hasSignificantControl"`
	Addresses             []DraftAddress    `json:"addresses"`
}

// DisplayName renders the PSC.
func (p PSCRow) DisplayName() string {
	return strings.TrimSpace(p.FirstName + " " + p.Surname)
}

func (c *httpProvider) RegisterPSC(ctx context.Context, p PSC) (AffiliateAck, error) {
	if strings.TrimSpace(p.TransactionRef) == "" {
		return AffiliateAck{}, errors.New("cac: registering a PSC needs the company's transactionRef")
	}
	if strings.TrimSpace(p.AffiliateKey) == "" && (strings.TrimSpace(p.Surname) == "" || strings.TrimSpace(p.Firstname) == "") {
		return AffiliateAck{}, errors.New("cac: a new PSC needs either an existing affiliateKey or the person's surname and firstname")
	}
	if err := checkPSCConsistency(p); err != nil {
		return AffiliateAck{}, err
	}
	var ack AffiliateAck
	if err := c.postVAS(ctx, llcPrefix+"/psc", p, &ack); err != nil {
		return AffiliateAck{}, err
	}
	if ack.Key() == "" {
		return AffiliateAck{}, errors.New("cac: PSC created but no affiliateKey came back")
	}
	return ack, nil
}

// checkPSCConsistency enforces the documented conditional requirements before the call,
// so a half-filled PSC form fails locally with a named field instead of as an opaque
// CAC query weeks later.
func checkPSCConsistency(p PSC) error {
	if p.OwnsDirectShares && p.DirectShareDetails == nil {
		return errors.New("cac: ownsDirectShares is true so directShareDetails is required")
	}
	if p.OwnsIndirectShares && p.InDirectDetails == nil && p.IndirectDetailsAlt == nil {
		return errors.New("cac: ownsIndirectShares is true so the indirect share details map is required")
	}
	if !p.OwnsDirectShares && !p.OwnsIndirectShares {
		return errors.New("cac: a PSC must control shares directly or indirectly — set ownsDirectShares or ownsIndirectShares")
	}
	if p.IsPEP && (p.PEPDetails == nil || p.PEPDetails.ReasonForPEP == "") {
		return errors.New("cac: isPep is true so pepDetails (reason, type, role, office) is required")
	}
	if p.IsPSCAffiliated && (p.PSCAffiliate == nil || p.PSCAffiliate.EntityName == "") {
		return errors.New("cac: isPscAffiliated is true so pscAffiliateDetails is required")
	}
	if p.IsPSCAffiliated && p.PSCAffiliate != nil {
		if p.PSCAffiliate.IsAffiliatePLC && p.PSCAffiliate.PLCDetails == nil {
			return errors.New("cac: the affiliated entity is a PLC so plcDetails is required")
		}
		if p.PSCAffiliate.IsAffiliateStateOwned && p.PSCAffiliate.StateAffiliateDetails == nil {
			return errors.New("cac: the affiliated entity is state-owned so stateAffiliateDetails is required")
		}
	}
	return nil
}

func (c *httpProvider) UpdatePSC(ctx context.Context, p PSC) error {
	if strings.TrimSpace(p.TransactionRef) == "" || strings.TrimSpace(p.AffiliateKey) == "" {
		return errors.New("cac: update psc needs both transactionRef and the PSC's affiliateKey")
	}
	if err := checkPSCConsistency(p); err != nil {
		return err
	}
	return c.call(ctx, http.MethodPut, llcPrefix+"/psc", nil, p, nil)
}

func (c *httpProvider) ListPSCs(ctx context.Context, transactionRef string) ([]PSCRow, error) {
	ref, err := refPath(transactionRef)
	if err != nil {
		return nil, fmt.Errorf("cac: get psc: %w", err)
	}
	var out []PSCRow
	if err := c.getVAS(ctx, llcPrefix+"/psc/"+ref, &out); err != nil {
		return nil, err
	}
	return out, nil
}

func (c *httpProvider) DeletePSC(ctx context.Context, transactionRef, pscKey string) error {
	if strings.TrimSpace(transactionRef) == "" || strings.TrimSpace(pscKey) == "" {
		return errors.New("cac: delete psc needs both transactionRef and pscKey")
	}
	return c.call(ctx, http.MethodDelete, llcPrefix+"/psc", nil,
		map[string]any{"transactionRef": transactionRef, "pscKey": pscKey}, nil)
}

// ---------------------------------------------------------------------------
// Stamp duty
// ---------------------------------------------------------------------------

// StampDuty is the RRR the merchant must pay to the stamp-duty portal. Payment happens
// on paymentUrl, outside this app; the fee CAC charges is NOT the merchant's registration
// fee and is not collected by us.
type StampDuty struct {
	PaymentURL     string `json:"paymentUrl"`
	RRR            string `json:"rrr"`
	TransactionRef string `json:"transactionRef"`
}

// RRRVerification is the stamp-duty verification echo. A blank crpAuthz/responseUrl with
// a known merchantId is the documented success shape; the payment state itself must be
// re-read through LLCStatus.
type RRRVerification struct {
	MerchantID  string `json:"merchantId"`
	RRR         string `json:"rrr"`
	CRPAuthz    string `json:"crpAuthz"`
	ResponseURL string `json:"responseUrl"`
	GatewayURL  string `json:"gatewayUrl"`
}

func (c *httpProvider) GenerateRRR(ctx context.Context, transactionRef, phoneNumber string) (StampDuty, error) {
	if strings.TrimSpace(transactionRef) == "" || strings.TrimSpace(phoneNumber) == "" {
		return StampDuty{}, errors.New("cac: stamp duty needs both the transactionRef and the payer's phoneNumber")
	}
	var out StampDuty
	err := c.postVAS(ctx, llcPrefix+"/stamp-duty/rrr",
		map[string]any{"transactionRef": transactionRef, "phoneNumber": phoneNumber}, &out)
	if err != nil {
		// Documented 400: "unable to process stamp duty payment, application not yet
		// approved for stamp duty payment" — a timing state, so retry after approval.
		if strings.Contains(strings.ToLower(err.Error()), "not yet approved") {
			return StampDuty{}, fmt.Errorf("%w: stamp duty (%v)", ErrNotReady, err)
		}
		return StampDuty{}, err
	}
	if strings.TrimSpace(out.RRR) == "" {
		return StampDuty{}, errors.New("cac: stamp duty returned no rrr")
	}
	return out, nil
}

func (c *httpProvider) VerifyRRR(ctx context.Context, transactionRef, rrr string) (RRRVerification, error) {
	if strings.TrimSpace(transactionRef) == "" || strings.TrimSpace(rrr) == "" {
		return RRRVerification{}, errors.New("cac: stamp duty verification needs both transactionRef and rrr")
	}
	var out RRRVerification
	if err := c.postVAS(ctx, llcPrefix+"/stamp-duty/verify",
		map[string]any{"transactionRef": transactionRef, "rrr": rrr}, &out); err != nil {
		return RRRVerification{}, err
	}
	return out, nil
}

// ---------------------------------------------------------------------------
// LLCSubmission, status and documents
// ---------------------------------------------------------------------------

// LLCSubmission is the bare /llc/register echo: the stored application, immediately before
// and after CAC accepts it. Because this body has no envelope, do() decodes it straight
// into this type.
type LLCSubmission struct {
	ID           string           `json:"id"`
	Registration SubmissionRecord `json:"registration"`
	Shares       SubmissionShares `json:"shares"`
	Affiliates   []AffiliateRow   `json:"affiliates"`
	PSCs         []PSCRow         `json:"psc"`
}

// SubmissionRecord is the registration block of the bare /llc/register body.
type SubmissionRecord struct {
	TransactionRef           string         `json:"transactionRef"`
	ProposedName             string         `json:"proposedName"`
	ReservationCode          string         `json:"reservationCode"`
	NatureOfBusinessCategory string         `json:"natureOfBusinessCategory"`
	NatureOfBusiness         string         `json:"natureOfBusiness"`
	PrincipalActivity        string         `json:"principalActivityDescription"`
	CompanyEmail             string         `json:"companyEmail"`
	PhoneNumber              string         `json:"phoneNumber"`
	ObjectsOfMem             []string       `json:"objectsOfMem"`
	RequestID                string         `json:"requestId"`
	CompanyType              string         `json:"companyType"`
	Address                  []DraftAddress `json:"address"`
}

// SubmissionShares is the shares block of the bare /llc/register body. CAC uses
// priceShareDivision here and pricePerShare on /llc/shares/{ref}; both are carried.
type SubmissionShares struct {
	Type                    string  `json:"type"`
	PreferenceIssuedShare   float64 `json:"preferenceIssuedShare"`
	OrdinaryIssuedShare     float64 `json:"ordinaryIssuedShare"`
	OrdinaryShareDivision   float64 `json:"ordinaryShareDivision"`
	PreferenceShareDivision float64 `json:"preferenceShareDivision"`
	PricePerShare           float64 `json:"priceShareDivision"`
	ShareCapital            float64 `json:"shareCapital"`
	ShareCapitalWords       string  `json:"shareCapitalInWords"`
	PreferenceWords         string  `json:"preferenceIssuedShareInWords"`
	OrdinaryWords           string  `json:"ordinaryIssuedShareInWords"`
	RequestID               string  `json:"requestId"`
}

func (c *httpProvider) SubmitLLCRegistration(ctx context.Context, transactionRef string, priority bool) (LLCSubmission, error) {
	ref, err := refPath(transactionRef)
	if err != nil {
		return LLCSubmission{}, fmt.Errorf("cac: submit registration: %w", err)
	}
	q := url.Values{}
	if priority {
		q.Set("priorityService", "true")
	}
	var sub LLCSubmission
	// BARE body — no envelope. do() handles it because hasEnvelopeKey(b) is false.
	if err := c.call(ctx, http.MethodPost, llcPrefix+"/register", q, map[string]any{"transactionRef": ref}, &sub); err != nil {
		return LLCSubmission{}, err
	}
	if strings.TrimSpace(sub.Registration.TransactionRef) == "" && strings.TrimSpace(sub.ID) == "" {
		return LLCSubmission{}, errors.New("cac: submission returned an unreadable body — nothing was sent to CAC")
	}
	return sub, nil
}

func (c *httpProvider) ResubmitLLCRegistration(ctx context.Context, transactionRef string) (LLCSubmission, error) {
	ref, err := refPath(transactionRef)
	if err != nil {
		return LLCSubmission{}, fmt.Errorf("cac: resubmit registration: %w", err)
	}
	var sub LLCSubmission
	if err := c.call(ctx, http.MethodPut, llcPrefix+"/register", nil, map[string]any{"transactionRef": ref}, &sub); err != nil {
		return LLCSubmission{}, err
	}
	return sub, nil
}

// LLCStatus is the polled application state.
//
// CAC's `data` field is POLYMORPHIC: an OBJECT (the entity record) while PENDING and an
// ARRAY of {reason,comment} when QUERIED. Affiliates follows the same rule. Both are
// decoded from RawMessage so neither shape errors.
type LLCStatus struct {
	Raw            string         `json:"status"`
	TransactionRef string         `json:"transactionRef"`
	Queries        []CACQuery     `json:"-"`
	Entity         EntityRecord   `json:"-"`
	Affiliates     []AffiliateRow `json:"-"`
}

// State maps to the registry state vocabulary, same rule as BNStatus.State.
func (s LLCStatus) State() string {
	k := strings.ToLower(strings.TrimSpace(s.Raw))
	switch {
	case strings.Contains(k, "approv"):
		return "registered"
	case strings.Contains(k, "quer"):
		return "under_review"
	case strings.Contains(k, "reject"), strings.Contains(k, "declin"):
		return "rejected"
	default:
		return normalizeState(k)
	}
}

func (c *httpProvider) LLCStatus(ctx context.Context, transactionRef string) (LLCStatus, error) {
	ref, err := refPath(transactionRef)
	if err != nil {
		return LLCStatus{}, fmt.Errorf("cac: status check: %w", err)
	}
	var raw struct {
		Status         string          `json:"status"`
		TransactionRef string          `json:"transactionRef"`
		Data           json.RawMessage `json:"data"`
		Affiliates     json.RawMessage `json:"affiliates"`
	}
	if err := c.getVAS(ctx, llcPrefix+"/status/"+ref, &raw); err != nil {
		return LLCStatus{}, err
	}
	st := LLCStatus{Raw: raw.Status, TransactionRef: raw.TransactionRef}
	if st.TransactionRef == "" {
		st.TransactionRef = ref
	}
	if err := decodePolymorphicStatusData(raw.Data, &st); err != nil {
		return LLCStatus{}, err
	}
	if len(raw.Affiliates) > 0 && string(raw.Affiliates) != "null" {
		// QUERIED: [{partnerId, queries:[…]}]; PENDING: null or affiliate rows.
		var partnerQueries []PartnerQuery
		if err := json.Unmarshal(raw.Affiliates, &partnerQueries); err == nil && len(partnerQueries) > 0 && partnerQueries[0].PartnerID != "" {
			for _, pq := range partnerQueries {
				for _, q := range pq.Queries {
					q.Reason = pq.PartnerID + "." + q.Reason
					st.Queries = append(st.Queries, q)
				}
			}
		} else {
			var rows []AffiliateRow
			if err := json.Unmarshal(raw.Affiliates, &rows); err == nil {
				st.Affiliates = rows
			}
		}
	}
	return st, nil
}

// decodePolymorphicStatusData reads data as an object first, then as a query array.
func decodePolymorphicStatusData(b json.RawMessage, st *LLCStatus) error {
	if len(b) == 0 || string(b) == "null" {
		return nil
	}
	var entity EntityRecord
	if err := json.Unmarshal(b, &entity); err == nil {
		st.Entity = entity
		return nil
	}
	var queries []CACQuery
	if err := json.Unmarshal(b, &queries); err == nil {
		st.Queries = queries
		return nil
	}
	return fmt.Errorf("cac: unreadable status payload (%d bytes)", len(b))
}

func (c *httpProvider) LLCCertificate(ctx context.Context, transactionRef string) (Document, error) {
	return c.llcDocument(ctx, "certificate", transactionRef)
}

func (c *httpProvider) LLCMemart(ctx context.Context, transactionRef string) (Document, error) {
	return c.llcDocument(ctx, "memart", transactionRef)
}

func (c *httpProvider) LLCStatusReport(ctx context.Context, transactionRef string) (Document, error) {
	return c.llcDocument(ctx, "status-report", transactionRef)
}

func (c *httpProvider) llcDocument(ctx context.Context, kind, transactionRef string) (Document, error) {
	ref, err := refPath(transactionRef)
	if err != nil {
		return Document{}, fmt.Errorf("cac: %s download: %w", kind, err)
	}
	var raw json.RawMessage
	if err := c.postVAS(ctx, llcPrefix+"/download/"+kind, map[string]any{"transactionRef": ref}, &raw); err != nil {
		return Document{}, err
	}
	doc, err := decodeDocument(raw)
	if err != nil {
		return Document{}, err
	}
	if !doc.HasContent() {
		return Document{}, fmt.Errorf("cac: %s download returned no file (raw %d bytes) — the application must be APPROVED first", kind, len(raw))
	}
	return doc, nil
}

// LLCReceipt is CAC's charge breakdown for one application. Amounts arrive as STRINGS
// ("70800") and are naira, not kobo, so they parse through MustNairaKobo rather than
// being trusted as integers.
type LLCReceipt struct {
	Status            string            `json:"status"`
	TotalDebits       string            `json:"totalDebits"`
	TotalCredits      string            `json:"totalCredits"`
	ApplicationCharge string            `json:"applicationCharge"`
	Transactions      []ReceiptLineItem `json:"transactions"`
}

// ReceiptLineItem is one wallet movement.
type ReceiptLineItem struct {
	PaymentReference string `json:"paymentReference"`
	Amount           string `json:"amount"`
	TransactionType  string `json:"transactionType"`
	Date             string `json:"date"`
}

// TotalDebitsKobo is what CAC actually took from the platform wallet, in kobo.
func (r LLCReceipt) TotalDebitsKobo() int64 { return nairaStringToKobo(r.TotalDebits) }

// ApplicationChargeKobo is CAC's application charge, in kobo.
func (r LLCReceipt) ApplicationChargeKobo() int64 { return nairaStringToKobo(r.ApplicationCharge) }

func (c *httpProvider) LLCReceipt(ctx context.Context, transactionRef string) (LLCReceipt, error) {
	ref, err := refPath(transactionRef)
	if err != nil {
		return LLCReceipt{}, fmt.Errorf("cac: get receipt: %w", err)
	}
	var out LLCReceipt
	// BARE body again ({status,totalDebits,…} with no envelope).
	if err := c.postVAS(ctx, llcPrefix+"/get-receipt", map[string]any{"transactionRef": ref}, &out); err != nil {
		return LLCReceipt{}, err
	}
	return out, nil
}

// nairaStringToKobo converts CAC's decimal-naira strings to integer kobo. A malformed
// value yields 0 rather than an error: the receipt is reporting, not charging, so a bad
// string must never break a read path.
func nairaStringToKobo(s string) int64 {
	s = strings.TrimSpace(strings.ReplaceAll(s, ",", ""))
	if s == "" {
		return 0
	}
	f, err := strconv.ParseFloat(s, 64)
	if err != nil {
		return 0
	}
	return int64(f*100 + 0.5)
}

func companyTypes() []string {
	return []string{string(CompanyPrivateLimitedByShares), string(CompanyPrivateUnlimited),
		string(CompanyPublicLimitedByShares), string(CompanyPublicUnlimited)}
}

func isPartnershipType(s string) bool {
	u := strings.ToUpper(strings.ReplaceAll(strings.ReplaceAll(s, " ", ""), "-", "_"))
	return strings.Contains(u, "PARTNER") || u == "LP" || u == "LLP"
}

var _ LLCAPI = (*httpProvider)(nil)
