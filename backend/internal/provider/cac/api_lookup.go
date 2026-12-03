// The open (non-VRC) validation plane: "GET COMPANY…", TIN, premium single-service,
// status report, and the three Open Search endpoints.
//
// Billing note that shapes these signatures: the collection states the Open Search
// endpoints are billed PER ITEM returned, against the limit sent, not the rows found
// ("If a user searched for companies where 'John Doe' is an affiliate and passed a
// limit of 50 … the user would be billed for 50 items"). The provider therefore
// never defaults to a large limit: an omitted Limit sends no data_limit at all and
// takes CAC's documented default of five.
package cac

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

// LookupAPI is the open validation surface. Every method posts JSON and unwraps the
// documented envelope.
type LookupAPI interface {
	// LookupCompanyByRC is "GET COMPANY BY RC NUMBER" — no entity type needed.
	LookupCompanyByRC(ctx context.Context, rc string) (EntityRecord, error)
	// LookupCompany is "GET COMPANY": the documented primary read, and the only one of
	// the four company reads that accepts LIMITED_PARTNERSHIP / LIMITED_LIABILITY_
	// PARTNERSHIP, so it is what an LP/LLP lookup must use.
	LookupCompany(ctx context.Context, rc string, entityType VASEntityType) (EntityRecord, error)
	// LookupCompanyByName is "GET COMPANY BY NAME": confirms a name belongs to an RC.
	LookupCompanyByName(ctx context.Context, rc, entityName string) (EntityRecord, error)
	// LookupLineOfBusiness returns the registered business sectors for an entity.
	LookupLineOfBusiness(ctx context.Context, rc string, entityType VASEntityType) ([]string, error)
	// LookupTin is "GET COMPANY TIN".
	LookupTin(ctx context.Context, rc string, entityType VASEntityType) (EntityRecord, error)
	// LookupCompanyByTin is "GET COMPANY USING TIN".
	LookupCompanyByTin(ctx context.Context, tin string) (EntityRecord, error)
	// GenerateTin mints a TIN for a registered entity that has none. CAC's `data` is a
	// bare string here, not an object.
	GenerateTin(ctx context.Context, req TinRequest) (string, error)
	// SingleService is the premium one-call read: company + affiliates + share capital
	// + shareholder allocation.
	SingleService(ctx context.Context, rc string, entityType VASEntityType) (SingleServiceRecord, error)
	// StatusReport is "Download Status Report (Validation Services)" for an entity that
	// is ALREADY registered. Registration-in-progress reports use the BN engine.
	StatusReport(ctx context.Context, rc string, entityType VASEntityType) (Document, error)
	// SearchCompanies is "Open Search / Company Search".
	SearchCompanies(ctx context.Context, q CompanyQuery) ([]CompanyHit, error)
	// SearchAffiliates is "Open Search / Affiliate Search": every company an individual
	// (or corporate affiliate) is attached to, optionally narrowed by phone number.
	SearchAffiliates(ctx context.Context, q AffiliateQuery) ([]AffiliateHit, error)
	// SearchAffiliateInEntity is "Open Search / Affiliate Search Single": the same rows
	// scoped to one rc_number.
	SearchAffiliateInEntity(ctx context.Context, q AffiliateQuery) ([]AffiliateHit, error)
}

// EntityRecord is the documented company/validation payload, shared by four endpoints
// that return the same object (plus `objectives` on the VRC read and `tin` on the TIN
// read).
type EntityRecord struct {
	RCNumber         string   `json:"rc_number"`
	Name             string   `json:"entity_name"`
	Type             string   `json:"entity_type"`
	Status           string   `json:"entity_status"`
	Address          string   `json:"address"`
	RegistrationDate string   `json:"registration_date"`
	LineOfBusiness   []string `json:"line_of_business"`
	Tin              string   `json:"tin"`
	Objectives       []string `json:"objectives"`
}

// Active reports whether CAC considers the entity live. The collections only ever show
// "ACTIVE"; anything else (INACTIVE, DISSOLVED, QUERIED, blank) is not active, so the
// default is closed — a merchant upgrade must not ride on an unrecognised status.
func (e EntityRecord) Active() bool { return strings.EqualFold(strings.TrimSpace(e.Status), "ACTIVE") }

// TinRequest is "GENERATE TIN". rc_number and entity_type are required; the rest are
// optional contact detail CAC uses when it creates the record.
type TinRequest struct {
	RCNumber   string
	EntityType VASEntityType
	Address    string
	State      string
	LGA        string
	Phone      string
	Email      string
}

// PersonAffiliate is one director/shareholder/secretary as returned by the premium
// single-service read. The response uses `surname` (not last_name) and a free-form
// dob ("14, June 2016"), so dates stay strings.
type PersonAffiliate struct {
	FirstName       string   `json:"first_name"`
	Surname         string   `json:"surname"`
	LastName        string   `json:"last_name"`
	OtherName       string   `json:"other_name"`
	Gender          string   `json:"gender"`
	Phone           string   `json:"phone_number"`
	DOB             string   `json:"dob"`
	DateOfBirth     string   `json:"date_of_birth"`
	Nationality     string   `json:"nationality"`
	Address         string   `json:"address"`
	StreetNumber    string   `json:"street_number"`
	City            string   `json:"city"`
	LGA             string   `json:"lga"`
	State           string   `json:"state"`
	AffiliationType []string `json:"affiliation_type"`
	Type            string   `json:"type"`
	IsCorporate     bool     `json:"is_corporate"`
	CorporateName   string   `json:"corporate_name"`
	AffiliateRC     string   `json:"affiliate_rc"`
	RCNumber        string   `json:"rc_number"`
	Status          string   `json:"status"`
}

// DisplayName joins the parts CAC splits across three keys.
func (p PersonAffiliate) DisplayName() string {
	parts := make([]string, 0, 3)
	for _, s := range []string{p.FirstName, p.OtherName, p.familyName()} {
		if t := strings.TrimSpace(s); t != "" {
			parts = append(parts, t)
		}
	}
	return strings.Join(parts, " ")
}

func (p PersonAffiliate) familyName() string {
	if strings.TrimSpace(p.Surname) != "" {
		return p.Surname
	}
	return p.LastName
}

// SharesCapital is the authorised/paid-up share capital summary. `share_capital` is a
// whole-naira figure in CAC's samples (100000000 with in-words "One Million Naira"),
// so it is kept as an int64 of NAIRA and named as such — never treated as kobo.
type SharesCapital struct {
	RCNumber          string `json:"rc_number"`
	CompanyName       string `json:"company_name"`
	ShareCapitalNaira int64  `json:"share_capital"`
	ShareCapitalWords string `json:"share_capital_in_words"`
	IncorporatedOn    string `json:"date_of_incorporation"`
	CompanyStatus     string `json:"company_status"`
}

// ShareAllocation is one shareholder's holding, as returned by the premium read, the
// VRC share-distribution read, and the LLC shares stage.
type ShareAllocation struct {
	FirstName      string `json:"first_name"`
	LastName       string `json:"last_name"`
	Surname        string `json:"surname"`
	Type           string `json:"type"`
	CorporateName  string `json:"corporate_name"`
	Nationality    string `json:"nationality"`
	SharesAllotted int64  `json:"shares_allotted"`
	ShareType      string `json:"share_type"`
}

// SingleServiceRecord is "BUSINESS VALIDATION SINGLE SERVICE (PREMIUM)" — the most
// complete single-entity read, and the only non-VRC endpoint that carries affiliates
// and share data at once.
type SingleServiceRecord struct {
	Entity       EntityRecord      `json:"-"`
	Affiliates   []PersonAffiliate `json:"affiliates"`
	Share        SharesCapital     `json:"share_details"`
	Shareholders []ShareAllocation `json:"shareholder_information"`
}

// UnmarshalJSON keeps the flat entity fields and the nested premium blocks in one
// struct, because CAC returns them as one merged object.
func (r *SingleServiceRecord) UnmarshalJSON(b []byte) error {
	var flat EntityRecord
	if err := json.Unmarshal(b, &flat); err != nil {
		return err
	}
	type alias SingleServiceRecord
	var nested alias
	if err := json.Unmarshal(b, &nested); err != nil {
		return err
	}
	r.Entity = flat
	r.Affiliates = nested.Affiliates
	r.Share = nested.Share
	r.Shareholders = nested.Shareholders
	return nil
}

// CompanyQuery is the "Company Search" body. Name is required; the rest narrows.
type CompanyQuery struct {
	Name   string        `json:"-"`
	Limit  int           `json:"-"`
	Filter CompanyFilter `json:"-"`
}

// CompanyFilter mirrors the documented filter_param object.
type CompanyFilter struct {
	// SearchType is PREFIX | CONTAINS | SUFFIX (how the name is matched).
	SearchType   string
	RegStartDate string
	RegEndDate   string
	EntityType   string
	Email        string
	RCNumber     string
	Address      string
}

// AffiliateQuery is the "Affiliate Search" body. FirstName and LastName are required
// by the collection; Phone narrows the result set inside filter_param.
//
// IMPORTANT, and the reason the rail is named the way it is: CAC does NOT document a
// phone-number-only lookup. Both affiliate search endpoints require first_name and
// last_name and treat phone_number as one filter among several. "Look up every
// affiliation for this phone number" is therefore only answerable as
// "name + phone filter", and the domain must collect both.
type AffiliateQuery struct {
	FirstName string
	LastName  string
	OtherName string
	// RCNumber scopes to one entity; required by SearchAffiliateInEntity only.
	RCNumber string
	Limit    int
	Filter   AffiliateFilter
}

// AffiliateFilter mirrors the documented affiliate filter_param object. Email is
// spelled `email` on the search endpoint and `affiliate_email_address` on the single
// variant; the builder sends the right one per route.
type AffiliateFilter struct {
	Phone            string
	StartYearOfBirth string
	EndYearOfBirth   string
	Gender           string
	Nationality      string
	Email            string
}

// CompanyHit is one row of the company search response. Note entity_type here reads
// "BUSINESS NAME" (a space), unlike the validation endpoints' "BUSINESS_NAME".
type CompanyHit struct {
	RCNumber       string   `json:"rc_number"`
	Name           string   `json:"entity_name"`
	Type           string   `json:"entity_type"`
	Email          string   `json:"entity_email_address"`
	Address        string   `json:"entity_address"`
	IncorporatedAt string   `json:"incorporation_date"`
	Objectives     []string `json:"objectives"`
}

// AffiliateHit is one row of either affiliate search response: a person/entity
// affiliation joined to the company it is an affiliate OF.
type AffiliateHit struct {
	FirstName        string   `json:"first_name"`
	LastName         string   `json:"last_name"`
	OtherName        string   `json:"other_name"`
	Phone            string   `json:"phone_number"`
	EntityName       string   `json:"entity_name"`
	EntityNumber     string   `json:"entity_number"`
	EntityType       string   `json:"entity_type"`
	RegistrationDate string   `json:"registration_date"`
	Address          string   `json:"address"`
	EntityStatus     string   `json:"entity_status"`
	AffiliationType  []string `json:"affiliation_type"`
	Nationality      string   `json:"nationality"`
	DateOfBirth      string   `json:"date_of_birth"`
}

// validSearchType normalises the three documented match modes, defaulting to PREFIX
// (the collection's own example) because an unset search_type is a broader query and
// broader queries are the ones that bill.
func validSearchType(s string) string {
	switch strings.ToUpper(strings.TrimSpace(s)) {
	case "CONTAINS":
		return "CONTAINS"
	case "SUFFIX":
		return "SUFFIX"
	default:
		return "PREFIX"
	}
}

// clampLimit guards the per-item billing: an unset limit sends nothing (CAC defaults
// to 5), and an oversized one is refused rather than silently charged.
func clampLimit(n int) (int, error) {
	if n <= 0 {
		return 0, nil
	}
	if n > 100 {
		return 0, fmt.Errorf("cac: data_limit %d is too high — each requested item is billed, ask for at most 100", n)
	}
	return n, nil
}

func (c *httpProvider) LookupCompanyByRC(ctx context.Context, rc string) (EntityRecord, error) {
	num := strings.TrimSpace(rc)
	if num == "" {
		return EntityRecord{}, errors.New("cac: lookup company: empty RC/BN number")
	}
	var out EntityRecord
	if err := c.postVAS(ctx, apiPrefix+"/company/rc", map[string]any{"rc_number": num}, &out); err != nil {
		return EntityRecord{}, err
	}
	return out, nil
}

func (c *httpProvider) LookupCompany(ctx context.Context, rc string, entityType VASEntityType) (EntityRecord, error) {
	body, err := rcTypeBody(rc, entityType)
	if err != nil {
		return EntityRecord{}, err
	}
	var out EntityRecord
	if err := c.postVAS(ctx, apiPrefix+"/company", body, &out); err != nil {
		return EntityRecord{}, err
	}
	return out, nil
}

func (c *httpProvider) LookupCompanyByName(ctx context.Context, rc, entityName string) (EntityRecord, error) {
	num, name := strings.TrimSpace(rc), strings.TrimSpace(entityName)
	if num == "" || name == "" {
		return EntityRecord{}, errors.New("cac: lookup by name needs both an RC number and an entity name")
	}
	var out EntityRecord
	if err := c.postVAS(ctx, apiPrefix+"/company/name", map[string]any{"rc_number": num, "entity_name": name}, &out); err != nil {
		return EntityRecord{}, err
	}
	return out, nil
}

func (c *httpProvider) LookupLineOfBusiness(ctx context.Context, rc string, entityType VASEntityType) ([]string, error) {
	body, err := rcTypeBody(rc, entityType)
	if err != nil {
		return nil, err
	}
	// The documented key is camelCase here — lineOfBusiness — while every other
	// endpoint answers line_of_business. Both are accepted so a spelling change on
	// CAC's side degrades to an empty list, not a parse error.
	var data struct {
		LineOfBusiness []string `json:"lineOfBusiness"`
		LegacySnake    []string `json:"line_of_business"`
	}
	if err := c.postVAS(ctx, apiPrefix+"/line-of-business", body, &data); err != nil {
		return nil, err
	}
	if len(data.LineOfBusiness) == 0 {
		return data.LegacySnake, nil
	}
	return data.LineOfBusiness, nil
}

func (c *httpProvider) LookupTin(ctx context.Context, rc string, entityType VASEntityType) (EntityRecord, error) {
	body, err := rcTypeBody(rc, entityType)
	if err != nil {
		return EntityRecord{}, err
	}
	var out EntityRecord
	if err := c.postVAS(ctx, apiPrefix+"/tin", body, &out); err != nil {
		return EntityRecord{}, err
	}
	return out, nil
}

func (c *httpProvider) LookupCompanyByTin(ctx context.Context, tin string) (EntityRecord, error) {
	t := strings.TrimSpace(tin)
	if t == "" {
		return EntityRecord{}, errors.New("cac: lookup by TIN: empty TIN")
	}
	var out EntityRecord
	if err := c.postVAS(ctx, apiPrefix+"/tin/company", map[string]any{"tin": t}, &out); err != nil {
		return EntityRecord{}, err
	}
	return out, nil
}

func (c *httpProvider) GenerateTin(ctx context.Context, req TinRequest) (string, error) {
	body, err := rcTypeBody(req.RCNumber, req.EntityType)
	if err != nil {
		return "", err
	}
	putNonEmpty(body, "address", req.Address)
	putNonEmpty(body, "state", req.State)
	putNonEmpty(body, "lga", req.LGA)
	putNonEmpty(body, "phone", req.Phone)
	putNonEmpty(body, "email", req.Email)
	// data is a bare string: "2521933528450".
	var out string
	if err := c.postVAS(ctx, apiPrefix+"/tin/generate", body, &out); err != nil {
		return "", err
	}
	return strings.TrimSpace(out), nil
}

func (c *httpProvider) SingleService(ctx context.Context, rc string, entityType VASEntityType) (SingleServiceRecord, error) {
	body, err := rcTypeBody(rc, entityType)
	if err != nil {
		return SingleServiceRecord{}, err
	}
	var out SingleServiceRecord
	if err := c.postVAS(ctx, apiPrefix+"/single-service", body, &out); err != nil {
		return SingleServiceRecord{}, err
	}
	return out, nil
}

func (c *httpProvider) StatusReport(ctx context.Context, rc string, entityType VASEntityType) (Document, error) {
	body, err := rcTypeBody(rc, entityType)
	if err != nil {
		return Document{}, err
	}
	var raw json.RawMessage
	if err := c.postVAS(ctx, apiPrefix+"/status-report", body, &raw); err != nil {
		return Document{}, err
	}
	return decodeDocument(raw)
}

func (c *httpProvider) SearchCompanies(ctx context.Context, q CompanyQuery) ([]CompanyHit, error) {
	if strings.TrimSpace(q.Name) == "" {
		return nil, errors.New("cac: company search needs a company_name")
	}
	limit, err := clampLimit(q.Limit)
	if err != nil {
		return nil, err
	}
	body := map[string]any{"company_name": strings.TrimSpace(q.Name)}
	if limit > 0 {
		body["data_limit"] = limit
	}
	if f := companyFilterBody(q.Filter); len(f) > 0 {
		body["filter_param"] = f
	}
	var out []CompanyHit
	if err := c.postVAS(ctx, openSearchPrefix+"/company", body, &out); err != nil {
		return nil, err
	}
	return out, nil
}

func (c *httpProvider) SearchAffiliates(ctx context.Context, q AffiliateQuery) ([]AffiliateHit, error) {
	body, err := c.affiliateSearchBody(q, false)
	if err != nil {
		return nil, err
	}
	var out []AffiliateHit
	if err := c.postVAS(ctx, openSearchPrefix+"/affiliate", body, &out); err != nil {
		return nil, err
	}
	return out, nil
}

func (c *httpProvider) SearchAffiliateInEntity(ctx context.Context, q AffiliateQuery) ([]AffiliateHit, error) {
	body, err := c.affiliateSearchBody(q, true)
	if err != nil {
		return nil, err
	}
	var out []AffiliateHit
	if err := c.postVAS(ctx, openSearchPrefix+"/affiliate/single", body, &out); err != nil {
		return nil, err
	}
	return out, nil
}

// affiliateSearchBody builds the documented body for both affiliate endpoints. The
// single variant takes rc_number at the TOP level and spells the email filter
// affiliate_email_address; the list variant takes no rc_number and spells it email.
func (c *httpProvider) affiliateSearchBody(q AffiliateQuery, single bool) (map[string]any, error) {
	first, last := strings.TrimSpace(q.FirstName), strings.TrimSpace(q.LastName)
	if first == "" || last == "" {
		return nil, errors.New("cac: affiliate search requires first_name and last_name — CAC documents no phone-only lookup")
	}
	limit, err := clampLimit(q.Limit)
	if err != nil {
		return nil, err
	}
	body := map[string]any{"first_name": first, "last_name": last}
	if limit > 0 {
		body["data_limit"] = limit
	}
	if single {
		rc := strings.TrimSpace(q.RCNumber)
		if rc == "" {
			return nil, errors.New("cac: affiliate search in a single entity needs an rc_number")
		}
		body["rc_number"] = rc
	}
	f := map[string]any{}
	putNonEmpty(f, "phone_number", q.Filter.Phone)
	putNonEmpty(f, "start_year_of_birth", q.Filter.StartYearOfBirth)
	putNonEmpty(f, "end_year_of_birth", q.Filter.EndYearOfBirth)
	putNonEmpty(f, "gender", strings.ToUpper(q.Filter.Gender))
	putNonEmpty(f, "nationality", strings.ToUpper(q.Filter.Nationality))
	putNonEmpty(f, "other_name", q.OtherName)
	if single {
		putNonEmpty(f, "affiliate_email_address", q.Filter.Email)
	} else {
		putNonEmpty(f, "email", q.Filter.Email)
	}
	if len(f) > 0 {
		body["filter_param"] = f
	}
	return body, nil
}

func companyFilterBody(f CompanyFilter) map[string]any {
	out := map[string]any{"search_type": validSearchType(f.SearchType)}
	putNonEmpty(out, "reg_start_date", f.RegStartDate)
	putNonEmpty(out, "reg_end_date", f.RegEndDate)
	putNonEmpty(out, "entity_type", strings.ToUpper(strings.TrimSpace(f.EntityType)))
	putNonEmpty(out, "entity_email", f.Email)
	putNonEmpty(out, "rc_number", f.RCNumber)
	putNonEmpty(out, "entity_address", f.Address)
	return out
}

// rcTypeBody is the shared {"rc_number","entity_type"} pair that four validation
// endpoints require, with both fields mandatory and the enum checked locally.
func rcTypeBody(rc string, entityType VASEntityType) (map[string]any, error) {
	num := strings.TrimSpace(rc)
	if num == "" {
		return nil, errors.New("cac: empty RC/BN number")
	}
	if !entityType.Valid() {
		return nil, fmt.Errorf("%w: %q", ErrBadEntityType, entityType)
	}
	return map[string]any{"rc_number": num, "entity_type": string(entityType)}, nil
}

func putNonEmpty(m map[string]any, key, val string) {
	if strings.TrimSpace(val) != "" {
		m[key] = strings.TrimSpace(val)
	}
}

// compile-time proof that the HTTP provider satisfies the open lookup surface.
var _ LookupAPI = (*httpProvider)(nil)

// statusOf is shared by the BN/LLC status rails to normalise CAC's casing.
func statusOf(s string) string { return strings.ToUpper(strings.TrimSpace(s)) }
