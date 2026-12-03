// Annual returns — the filing history and the filing itself.
//
// Two distinct planes cover this, and they answer different questions:
//
//	Validation plane  POST /api/vas/validation/annual-return/filing-years
//	  "which years is this entity behind on, and can it proceed?" → toBeFiled /
//	  filledYears / pendingYears / canProceed. Read-only, no money.
//
//	Annual-return plane (BN service)
//	  POST /api/vas/annual-return/financial-year        outstanding years + cost_of_filling
//	  POST /api/vas/annual-return                       FILE one or more years (debits wallet)
//	  POST /api/vas/annual-return/acknowledgement-letter  the receipt PDF, by transaction_ref
//	  POST /api/vas/sandbox/...                          the same three on the sandbox twin
//	  POST /api/vas/sandbox/test-company                 seed a test entity for the sandbox
//
// The collection states the annual-returns SERVICE is for Business Name entities:
// "This Annual Returns service is specifically for Business Name entities. It does not
// apply to Limited Liability Companies (LLC) or other entity types." The filing-years
// endpoint nevertheless documents entity_type BUSINESS_NAME *and* COMPANY, so both are
// accepted here and the BN-only restriction is enforced only on the filing calls
// (ErrAnnualReturnBNOnly) — refusing to file an LLC return is what actually costs money.
package cac

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
)

// annualPrefix is the production annual-returns root.
const annualPrefix = vasPrefix + "/annual-return"

// sandboxAnnualPrefix is its documented sandbox twin.
const sandboxAnnualPrefix = vasPrefix + "/sandbox/annual-return"

// ErrAnnualReturnBNOnly is the documented scope limit of the filing service.
var ErrAnnualReturnBNOnly = errors.New("cac: filing annual returns is a Business Name service — the collection states it does not apply to LLC or other entity types")

// Plane selects the documented PROD or SANDBOX twin of an annual-returns call.
type Plane uint8

const (
	// LivePlane is the production path (/api/vas/annual-return/…).
	LivePlane Plane = iota
	// SandboxPlane is the staging twin (/api/vas/sandbox/annual-return/…), which only
	// exists on the staging origin and only moves test data.
	SandboxPlane
)

// annualRoot resolves the prefix for a plane.
func (p Plane) annualRoot() string {
	if p == SandboxPlane {
		return sandboxAnnualPrefix
	}
	return annualPrefix
}

// String names the plane for logs and error text (never a URL — the base is config).
func (p Plane) String() string {
	if p == SandboxPlane {
		return "sandbox"
	}
	return "production"
}

// AnnualReturnsAPI is the filing surface.
type AnnualReturnsAPI interface {
	// OutstandingReturnYears is "GET ANNUAL RETURNS FILING YEAR" on the validation plane:
	// the years CAC needs before it will treat the entity as ACTIVE.
	OutstandingReturnYears(ctx context.Context, rc string, entityType VASEntityType) (OutstandingReturns, error)
	// FilingYears is "Annual Returns Financial Year": the years to file AND CAC's own
	// cost_of_filling for them. Ask before collecting money from the merchant.
	FilingYears(ctx context.Context, plane Plane, rc string, entityType VASEntityType) (FilingYears, error)
	// FileAnnualReturns is "File Annual Returns": one call, many years. CAC debits the
	// wallet behind CAC_API_KEY, so the merchant fee must already be collected.
	FileAnnualReturns(ctx context.Context, plane Plane, req AnnualReturnFiling) (FilingAck, error)
	// AcknowledgementLetter is "Acknowledgment Letter Download" by the transaction_ref
	// FileAnnualReturns returned.
	AcknowledgementLetter(ctx context.Context, plane Plane, transactionRef string) (Document, error)
	// SandboxTestCompany is "GET COMPANY TO TEST ANNUAL RETURN": seeds a test entity with
	// outstanding returns. Sandbox-plane only; it never touches a live record.
	SandboxTestCompany(ctx context.Context, in SandboxTestCompany) (string, error)
}

// OutstandingYears is the validation-plane answer.
type OutstandingReturns struct {
	// ToBeFiled are years CAC still expects, oldest first.
	ToBeFiled []int `json:"toBeFiled"`
	// FilledYears are years already on file.
	FilledYears []int `json:"filledYears"`
	// PendingYears are filed but not yet processed.
	PendingYears []int `json:"pendingYears"`
	// CanProceed is CAC's own gate: true when nothing blocks the entity's status.
	CanProceed bool `json:"canProceed"`
}

// Behind reports whether the entity owes CAC any return.
func (o OutstandingReturns) Behind() bool { return len(o.ToBeFiled) > 0 || len(o.PendingYears) > 0 }

// OldestGap is the earliest year still outstanding (0 when none) — what a "since when"
// message needs.
func (o OutstandingReturns) OldestGap() int {
	if len(o.ToBeFiled) == 0 {
		return 0
	}
	return o.ToBeFiled[0]
}

func (c *httpProvider) OutstandingReturnYears(ctx context.Context, rc string, entityType VASEntityType) (OutstandingReturns, error) {
	body, err := rcTypeBody(rc, entityType)
	if err != nil {
		return OutstandingReturns{}, err
	}
	var out OutstandingReturns
	if err := c.postVAS(ctx, apiPrefix+"/annual-return/filing-years", body, &out); err != nil {
		return OutstandingReturns{}, err
	}
	return out, nil
}

// FilingYears is the annual-returns-plane answer: which years, and what CAC charges.
//
// The json tags are load-bearing, not decoration: this value is re-served by
// GET /api/finance/business/registry/annual-returns/years, and an untagged struct marshals as
// Go field names ("Years", "CostOfFilingNaira"), which breaks the camelCase/snake_case shape
// every other provider record in this package already keeps. TestResponseTypes_CarryJSONNames
// fails if a wire type loses a tag again.
type FilingYears struct {
	// Years are the outstanding financial years, as CAC spells them (four-digit strings).
	Years []string `json:"years"`
	// CostOfFilingNaira is CAC's own figure for filing the listed years. The JSON key is
	// misspelled "cost_of_filling" upstream and is read as spelled.
	CostOfFilingNaira int64  `json:"costOfFilingNaira"`
	RCNumber          string `json:"rcNumber"`
	EntityType        string `json:"entityType"`
}

// CostOfFilingKobo converts CAC's naira figure to the kobo the ledger uses.
func (f FilingYears) CostOfFilingKobo() int64 { return f.CostOfFilingNaira * 100 }

// UnmarshalJSON merges the two shapes the collection documents for this route:
//
//	data:{financial_year:["2024","2025"], cost_of_filling:16200}
//	data:{rc_number, entity_type, outstanding_years:["2022","2023","2024"]}
func (f *FilingYears) UnmarshalJSON(b []byte) error {
	var raw struct {
		FinancialYear    []string `json:"financial_year"`
		OutstandingYears []string `json:"outstanding_years"`
		CostOfFilling    int64    `json:"cost_of_filling"`
		RCNumber         string   `json:"rc_number"`
		EntityType       string   `json:"entity_type"`
	}
	if err := json.Unmarshal(b, &raw); err != nil {
		return err
	}
	f.Years = raw.FinancialYear
	if len(f.Years) == 0 {
		f.Years = raw.OutstandingYears
	}
	f.CostOfFilingNaira = raw.CostOfFilling
	f.RCNumber, f.EntityType = raw.RCNumber, raw.EntityType
	return nil
}

func (c *httpProvider) FilingYears(ctx context.Context, plane Plane, rc string, entityType VASEntityType) (FilingYears, error) {
	body, err := rcTypeBody(rc, entityType)
	if err != nil {
		return FilingYears{}, err
	}
	var out FilingYears
	if err := c.postVAS(ctx, plane.annualRoot()+"/financial-year", body, &out); err != nil {
		return FilingYears{}, err
	}
	return out, nil
}

// AnnualReturnFiling is the "File Annual Returns" body: one object per financial year.
type AnnualReturnFiling struct {
	RCNumber   string        `json:"rc_number"`
	EntityType VASEntityType `json:"entity_type"`
	Filings    []YearFiling  `json:"filing_data"`
}

// YearFiling is one year's return. File is a base64 PDF of the supporting financial
// document (PII-bearing; forwarded and never logged).
type YearFiling struct {
	FinancialYear string  `json:"financial_year"`
	NetAsset      float64 `json:"net_asset"`
	TurnOver      float64 `json:"turn_over"`
	File          string  `json:"file"`
}

// FilingAck is the filing receipt. Each year can carry its OWN transactionRef (the
// documented array shape), which is what AcknowledgementLetter needs — so the pairs are
// kept together rather than flattened.
type FilingAck struct {
	// References maps a financial year to the CAC transaction reference for it.
	References map[string]string `json:"references"`
	// TransactionRef is the single reference the alternate response shape returns.
	TransactionRef string `json:"transactionRef"`
	// FiledYears echoes the years accepted.
	FiledYears []string `json:"filedYears"`
	// Status is CAC's filing state, e.g. "FILED".
	Status string `json:"status"`
	// RCNumber and EntityType are echoed by the alternate shape.
	RCNumber   string `json:"rcNumber"`
	EntityType string `json:"entityType"`
}

// RefFor returns the reference to use for a given year, falling back to the single
// transactionRef the alternate response shape provides.
func (a FilingAck) RefFor(year string) string {
	if r, ok := a.References[strings.TrimSpace(year)]; ok && r != "" {
		return r
	}
	return a.TransactionRef
}

// UnmarshalJSON merges the two documented shapes:
//
//	data:{annual_returns:[{year:2024, transactionRef:"VAS…"}, …]}
//	data:{rc_number, entity_type, transactionRef, filed_years:["2024"], filing_status:"FILED"}
func (a *FilingAck) UnmarshalJSON(b []byte) error {
	var raw struct {
		AnnualReturns []struct {
			Year           json.Number `json:"year"`
			TransactionRef string      `json:"transactionRef"`
		} `json:"annual_returns"`
		TransactionRef string   `json:"transactionRef"`
		FiledYears     []string `json:"filed_years"`
		FilingStatus   string   `json:"filing_status"`
		RCNumber       string   `json:"rc_number"`
		EntityType     string   `json:"entity_type"`
	}
	if err := json.Unmarshal(b, &raw); err != nil {
		return err
	}
	a.References = map[string]string{}
	for _, r := range raw.AnnualReturns {
		year := strings.TrimSpace(r.Year.String())
		if year == "" {
			continue
		}
		a.References[year] = r.TransactionRef
		a.FiledYears = append(a.FiledYears, year)
	}
	a.TransactionRef = raw.TransactionRef
	if len(raw.FiledYears) > 0 {
		a.FiledYears = raw.FiledYears
	}
	a.Status = raw.FilingStatus
	a.RCNumber, a.EntityType = raw.RCNumber, raw.EntityType
	return nil
}

func (c *httpProvider) FileAnnualReturns(ctx context.Context, plane Plane, req AnnualReturnFiling) (FilingAck, error) {
	rc := strings.TrimSpace(req.RCNumber)
	if rc == "" {
		return FilingAck{}, errors.New("cac: filing an annual return needs the rc_number")
	}
	if len(req.Filings) == 0 {
		return FilingAck{}, errors.New("cac: filing an annual return needs at least one filing_data entry")
	}
	for i, f := range req.Filings {
		y := strings.TrimSpace(f.FinancialYear)
		if _, err := strconv.Atoi(y); err != nil || len(y) != 4 {
			return FilingAck{}, fmt.Errorf("cac: filing_data[%d].financial_year must be a four-digit year, got %q", i, f.FinancialYear)
		}
		if strings.TrimSpace(f.File) == "" {
			return FilingAck{}, fmt.Errorf("cac: filing_data[%d] needs the base64 supporting document for %s", i, y)
		}
	}
	et := req.EntityType
	if et == "" {
		et = VASBusinessName
	}
	// Documented scope: the filing service is Business Name only.
	if et != VASBusinessName {
		return FilingAck{}, fmt.Errorf("cac: %w (asked for %s)", ErrAnnualReturnBNOnly, et)
	}
	if !et.Valid() {
		return FilingAck{}, fmt.Errorf("cac: %w: %q", ErrBadEntityType, et)
	}
	req.RCNumber, req.EntityType = rc, et
	var ack FilingAck
	if err := c.postVAS(ctx, plane.annualRoot(), req, &ack); err != nil {
		return FilingAck{}, err
	}
	if ack.TransactionRef == "" && len(ack.References) == 0 {
		return FilingAck{}, errors.New("cac: annual return filed but no transactionRef came back — the acknowledgement letter cannot be fetched")
	}
	return ack, nil
}

func (c *httpProvider) AcknowledgementLetter(ctx context.Context, plane Plane, transactionRef string) (Document, error) {
	ref, err := refPath(transactionRef)
	if err != nil {
		return Document{}, fmt.Errorf("cac: acknowledgement letter: %w", err)
	}
	var raw json.RawMessage
	if err := c.postVAS(ctx, plane.annualRoot()+"/acknowledgement-letter",
		map[string]any{"transaction_ref": ref}, &raw); err != nil {
		return Document{}, err
	}
	doc, err := decodeDocument(raw)
	if err != nil {
		return Document{}, err
	}
	if !doc.HasContent() {
		return Document{}, fmt.Errorf("cac: acknowledgement letter returned no file (raw %d bytes) — is the return filed and processed?", len(raw))
	}
	return doc, nil
}

// SandboxTestCompany seeds a test entity that owes annual returns, so the filing flow can
// be rehearsed without touching a real business. rc_number comes back and is what the
// sandbox filing calls are then called with.
type SandboxTestCompany struct {
	CompanyName        string        `json:"company_name"`
	CompanyEmail       string        `json:"company_email"`
	EntityType         VASEntityType `json:"entity_type"`
	RegistrationDate   string        `json:"registration_date"`
	CreateAnnualReturn bool          `json:"create_annual_return"`
}

func (c *httpProvider) SandboxTestCompany(ctx context.Context, in SandboxTestCompany) (string, error) {
	if strings.TrimSpace(in.CompanyName) == "" {
		return "", errors.New("cac: the sandbox test company needs a company_name")
	}
	if in.EntityType == "" {
		in.EntityType = VASBusinessName
	}
	if !in.EntityType.Valid() {
		return "", fmt.Errorf("cac: %w: %q", ErrBadEntityType, in.EntityType)
	}
	if strings.TrimSpace(in.RegistrationDate) == "" {
		return "", errors.New("cac: the sandbox test company needs a registration_date (YYYY-MM-DD)")
	}
	var out struct {
		RCNumber string `json:"rc_number"`
	}
	if err := c.postVAS(ctx, vasPrefix+"/sandbox/test-company", in, &out); err != nil {
		return "", err
	}
	return strings.TrimSpace(out.RCNumber), nil
}

var _ AnnualReturnsAPI = (*httpProvider)(nil)
