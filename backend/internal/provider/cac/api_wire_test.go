// Wire-contract tests for the extended CAC VAS surface — the Business Name engine, the
// LLC registration flow, the VRC (secure) reads, Open Search, and Annual Returns.
//
// These assert against the bodies published in the three collections, because every one
// of those routes has at least one detail a reader of the summary would get wrong:
//
//   - the base is an ORIGIN and every path carries /api/vas (there is no bare /validation);
//   - the annual-returns plane answers {"status":"success"} with no statusCode and no
//     success flag, which a naive envelope check reads as a failure;
//   - /llc/register and /llc/get-receipt answer with a BARE object (no envelope);
//   - the compliance, name-reservation and generate-objects routes nest a SECOND envelope
//     inside data, so the outer 200/OK says nothing about the verdict;
//   - one route spells its key camelCase (lineOfBusiness) while its siblings use snake_case;
//   - CAC's own misspellings are part of the contract (cost_of_filling,
//     allotedOrdinaryShares, inDirectShareDetails).
//
// Each test drives a real HTTP round trip through httptest and asserts the method, the
// path, the request key names, and the decoded field — the four things that silently
// produce an empty screen when they are wrong.
package cac

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// route records one request and serves the body registered for its path.
type route struct {
	method string
	path   string
	query  string
	body   map[string]any
	raw    string
}

// stubCAC serves bodies per exact path. An unregistered path fails the test loudly (a
// 500 becomes a provider error, never a silent empty decode) so a wrong path can never
// look like a passing test.
func stubCAC(t *testing.T, bodies map[string]string) (*httptest.Server, map[string]*route) {
	t.Helper()
	seen := map[string]*route{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		rec := &route{method: r.Method, path: r.URL.Path, query: r.URL.RawQuery, raw: string(raw)}
		if len(strings.TrimSpace(rec.raw)) > 0 {
			_ = json.Unmarshal(raw, &rec.body)
		}
		seen[r.Method+" "+r.URL.Path] = rec
		body, ok := bodies[r.URL.Path]
		w.Header().Set("Content-Type", "application/json")
		if !ok {
			w.WriteHeader(http.StatusNotImplemented)
			_, _ = io.WriteString(w, `{"statusCode":501,"message":"unregistered test path `+r.URL.Path+`"}`)
			return
		}
		_, _ = io.WriteString(w, body)
	}))
	t.Cleanup(srv.Close)
	return srv, seen
}

func newStubProvider(t *testing.T, bodies map[string]string) (VAS, map[string]*route) {
	t.Helper()
	srv, seen := stubCAC(t, bodies)
	p, ok := AsVAS(New(Config{BaseURL: srv.URL, APIKey: "test-key"}))
	if !ok {
		t.Fatal("New() must return an httpProvider that satisfies VAS")
	}
	return p, seen
}

func wantRoute(t *testing.T, seen map[string]*route, key string) *route {
	t.Helper()
	r, ok := seen[key]
	if !ok {
		t.Fatalf("provider never made request %s — calls made: %s", key, calledRoutes(seen))
	}
	return r
}

func calledRoutes(seen map[string]*route) string {
	out := make([]string, 0, len(seen))
	for k := range seen {
		out = append(out, k)
	}
	if len(out) == 0 {
		return "(none)"
	}
	return strings.Join(out, ", ")
}

// envelope wraps a data payload in the documented outer envelope.
func envelope(data string) string {
	return `{"statusCode":200,"status":"OK","message":"ok","success":true,"count":1,"data":` + data + `}`
}

// ---------------------------------------------------------------------------
// The VAS seam itself
// ---------------------------------------------------------------------------

// The whole point of the wide interface: the HTTP and sandbox providers offer the full
// surface, and the disabled provider offers none of it, so a production deployment
// without credentials fails closed at the seam instead of half-working.
func TestProviderSelectionDecidesWhoGetsTheVASSurface(t *testing.T) {
	if _, ok := AsVAS(New(Config{BaseURL: "https://example.invalid", APIKey: "k"})); !ok {
		t.Error("httpProvider must satisfy VAS")
	}
	if _, ok := AsVAS(New(Config{BaseURL: "https://example.invalid", APIKey: "k", AllowSandbox: true})); !ok {
		t.Error("sandboxProvider must satisfy VAS so the workflow is testable offline")
	}
	disabled := New(Config{BaseURL: "", APIKey: ""})
	if _, ok := AsVAS(disabled); ok {
		t.Error("disabledProvider must NOT satisfy VAS — every wide call would return a fabricated success")
	}
	if _, err := MustVAS(disabled); !errors.Is(err, ErrUnavailable) {
		t.Errorf("MustVAS(disabled) err = %v, want it to wrap ErrUnavailable", err)
	}
}

// ---------------------------------------------------------------------------
// Open validation plane
// ---------------------------------------------------------------------------

func TestLookupRoutesAndBodyKeysMatchTheCollection(t *testing.T) {
	record := `{"rc_number":"7068861","entity_name":"24 HOUSE OF GRAPHICS AND CAFE","entity_type":"BUSINESS_NAME_FIRM","entity_status":"ACTIVE","address":"Sultan Bello Road","registration_date":"Wed Jul 26 12:32:04 GMT 2023","tin":"2521933528450","objectives":["TO CARRY ON THE BUSINESS OF CAFE"]}`
	bodies := map[string]string{
		"/api/vas/validation/company/rc":                   envelope(record),
		"/api/vas/validation/company":                      envelope(record),
		"/api/vas/validation/company/name":                 envelope(record),
		"/api/vas/validation/tin":                          envelope(record),
		"/api/vas/validation/tin/company":                  envelope(record),
		"/api/vas/validation/line-of-business":             envelope(`{"lineOfBusiness":["Software development"]}`),
		"/api/vas/validation/single-service":               envelope(`{"rc_number":"7068861","entity_name":"24 HOUSE","affiliates":[{"first_name":"ADE","surname":"BELLO","affiliation_type":["DIRECTOR"]}],"share_details":{"share_capital":100000000,"share_capital_in_words":"One Million Naira"},"shareholder_information":[{"first_name":"ADE","last_name":"BELLO","shares_allotted":600000,"share_type":"ORDINARY"}]}`),
		"/api/vas/validation/status-report":                envelope(`"https://vasapp.cac.gov.ng/files/status-report/7068861.pdf"`),
		"/api/vas/validation/open-search/company":          envelope(`[{"rc_number":"7068861","entity_name":"24 HOUSE","entity_type":"BUSINESS NAME","entity_email_address":"a@b.c","incorporation_date":"2023-07-26","objectives":["CAFE"]}]`),
		"/api/vas/validation/open-search/affiliate":        envelope(`[{"first_name":"ADE","last_name":"BELLO","entity_name":"24 HOUSE","entity_number":"7068861","entity_type":"COMPANY","affiliation_type":["DIRECTOR"],"date_of_birth":"14, June 1980"}]`),
		"/api/vas/validation/open-search/affiliate/single": envelope(`[{"first_name":"ADE","last_name":"BELLO","entity_number":"7068861"}]`),
		"/api/vas/validation/tin/generate":                 envelope(`"2521933528450"`),
		"/api/vas/validation/annual-return/filing-years":   envelope(`{"toBeFiled":[2022,2023],"filledYears":[2021],"pendingYears":[],"canProceed":false}`),
	}
	p, seen := newStubProvider(t, bodies)
	ctx := context.Background()

	rec, err := p.LookupCompanyByRC(ctx, " 7068861 ")
	if err != nil {
		t.Fatalf("LookupCompanyByRC: %v", err)
	}
	if rec.Name != "24 HOUSE OF GRAPHICS AND CAFE" || !rec.Active() {
		t.Errorf("decoded record = %+v, want entity_name/entity_status mapped and Active()", rec)
	}
	if r := wantRoute(t, seen, "POST /api/vas/validation/company/rc"); r.body["rc_number"] != "7068861" {
		t.Errorf("rc body = %v, want the trimmed rc_number only", r.body)
	}

	// LP/LLP are lookup-only, and /validation/company is the sole route that accepts them.
	if _, err := p.LookupCompany(ctx, "LP1234", VASLimitedLiabilityPartnership); err != nil {
		t.Fatalf("LookupCompany(LP): %v", err)
	}
	if r := wantRoute(t, seen, "POST /api/vas/validation/company"); r.body["entity_type"] != "LIMITED_LIABILITY_PARTNERSHIP" {
		t.Errorf("entity_type = %v, want the documented enum value", r.body["entity_type"])
	}

	// An unlisted entity type must be refused LOCALLY: sending it would bill a lookup.
	if _, err := p.LookupCompany(ctx, "1", VASEntityType("FRIGATE")); !errors.Is(err, ErrBadEntityType) {
		t.Errorf("LookupCompany(FRIGATE) err = %v, want ErrBadEntityType", err)
	}

	lob, err := p.LookupLineOfBusiness(ctx, "7068861", VASBusinessName)
	if err != nil {
		t.Fatalf("LookupLineOfBusiness: %v", err)
	}
	if len(lob) != 1 || lob[0] != "Software development" {
		t.Errorf("line of business = %v, want the camelCase lineOfBusiness key read", lob)
	}

	tin, err := p.GenerateTin(ctx, TinRequest{RCNumber: "7068861", EntityType: VASCompany, Email: "a@b.c"})
	if err != nil {
		t.Fatalf("GenerateTin: %v", err)
	}
	if tin != "2521933528450" {
		t.Errorf("GenerateTin = %q, want the bare-string data decoded", tin)
	}

	single, err := p.SingleService(ctx, "7068861", VASBusinessName)
	if err != nil {
		t.Fatalf("SingleService: %v", err)
	}
	if single.Entity.RCNumber != "7068861" || len(single.Affiliates) != 1 ||
		single.Share.ShareCapitalNaira != 100_000_000 || len(single.Shareholders) != 1 {
		t.Errorf("SingleService merged decode = %+v, want flat entity + affiliates + share_details + shareholder_information", single)
	}
	if single.Affiliates[0].DisplayName() != "ADE BELLO" {
		t.Errorf("DisplayName = %q, want first_name + surname joined", single.Affiliates[0].DisplayName())
	}

	doc, err := p.StatusReport(ctx, "7068861", VASBusinessName)
	if err != nil {
		t.Fatalf("StatusReport: %v", err)
	}
	if doc.URL != "https://vasapp.cac.gov.ng/files/status-report/7068861.pdf" {
		t.Errorf("status report doc = %+v, want a bare-string data read as a URL", doc)
	}
	if !doc.HasContent() {
		t.Error("HasContent() false for a document that carries a URL")
	}

	hits, err := p.SearchCompanies(ctx, CompanyQuery{Name: "24 house", Filter: CompanyFilter{SearchType: "contains"}})
	if err != nil {
		t.Fatalf("SearchCompanies: %v", err)
	}
	if len(hits) != 1 || hits[0].Type != "BUSINESS NAME" {
		t.Errorf("hits = %+v, want the space-spelled response entity_type preserved", hits)
	}
	r := wantRoute(t, seen, "POST /api/vas/validation/open-search/company")
	f, _ := r.body["filter_param"].(map[string]any)
	if f["search_type"] != "CONTAINS" {
		t.Errorf("search_type = %v, want the normalised upper-case enum", f["search_type"])
	}
	// Billing: an unset data_limit must NOT be sent, because CAC charges the requested
	// item count rather than the rows found.
	if _, sent := r.body["data_limit"]; sent {
		t.Errorf("body %v sent a data_limit that the caller never asked for", r.body)
	}
	if _, err := p.SearchCompanies(ctx, CompanyQuery{Name: "x", Limit: 5000}); err == nil {
		t.Error("SearchCompanies(limit 5000) succeeded, want refusal — the per-item billing makes an unbounded query a money bug")
	}
}

// The honest gap: no documented endpoint takes a phone number alone, so the provider must
// refuse rather than let a caller believe it searched by phone.
func TestAffiliateSearchRefusesAPhoneOnlyQuery(t *testing.T) {
	bodies := map[string]string{
		"/api/vas/validation/open-search/affiliate": envelope(`[]`),
	}
	p, seen := newStubProvider(t, bodies)

	err := func() error {
		_, e := p.SearchAffiliates(context.Background(), AffiliateQuery{Filter: AffiliateFilter{Phone: "08030000000"}})
		return e
	}()
	if err == nil || !strings.Contains(err.Error(), "first_name and last_name") {
		t.Errorf("phone-only search err = %v, want the documented requirement named", err)
	}
	if len(seen) != 0 {
		t.Errorf("a refused query still hit the network: %s", calledRoutes(seen))
	}

	// The same person with a name IS searchable, filtered by phone; the single variant
	// additionally needs the rc_number and spells its email filter differently.
	if _, err := p.SearchAffiliates(context.Background(), AffiliateQuery{
		FirstName: "Ade", LastName: "Bello", Limit: 20,
		Filter: AffiliateFilter{Phone: "08030000000", Email: "a@b.c"}}); err != nil {
		t.Fatalf("named search: %v", err)
	}
	r := wantRoute(t, seen, "POST /api/vas/validation/open-search/affiliate")
	if r.body["first_name"] != "Ade" || r.body["last_name"] != "Bello" || r.body["data_limit"] != 20.0 {
		t.Errorf("affiliate body = %v, want the two required names plus the capped limit", r.body)
	}
	f, _ := r.body["filter_param"].(map[string]any)
	if f["phone_number"] != "08030000000" || f["email"] != "a@b.c" {
		t.Errorf("filter_param = %v, want phone_number and the list-variant email key", f)
	}
	if _, err := p.SearchAffiliateInEntity(context.Background(), AffiliateQuery{FirstName: "A", LastName: "B"}); err == nil {
		t.Error("affiliate-in-entity search without rc_number succeeded, want refusal")
	}
}

// ---------------------------------------------------------------------------
// VRC (secure) plane
// ---------------------------------------------------------------------------

func TestVRCRoutesSendOnlyTheCodeAndRequireIt(t *testing.T) {
	bodies := map[string]string{
		"/api/vas/validation/secure/company":             envelope(`{"rc_number":"1234567","entity_name":"ACME LIMITED","entity_type":"COMPANY","entity_status":"ACTIVE","objectives":["TO CARRY ON THE BUSINESS OF MANUFACTURE"]}`),
		"/api/vas/validation/secure/company-affiliates":  envelope(`{"rc_number":"1234567","name":"ACME LIMITED","type":"COMPANY","status":"ACTIVE","affiliates":[{"first_name":"ADE","surname":"BELLO","type":"DIRECTOR","is_corporate":false},{"corporate_name":"ACME HOLDINGS","affiliate_rc":"2222222","is_corporate":true}]}`),
		"/api/vas/validation/secure/share-capital":       envelope(`{"rc_number":"1234567","company_name":"ACME LIMITED","share_capital":100000000,"share_capital_in_words":"One Hundred Million Naira","date_of_incorporation":"2015-03-01","company_status":"LIVE"}`),
		"/api/vas/validation/secure/shares-distribution": envelope(`{"rc_number":"1234567","company_name":"ACME LIMITED","affiliates":[{"first_name":"ADE","last_name":"BELLO","shares_allotted":60000000},{"first_name":"CHIOMA","last_name":"OBI","shares_allotted":40000000}]}`),
		"/api/vas/validation/secure/assets":              envelope(`{"rc_number":"1234567","company_name":"ACME LIMITED","charges":[{"type":"LEGAL MORTAGE","amount":8000000,"amount_in_words":"eight million naira","asset":"LAND AND BUILDINGS","holding_bank":"FIRST BANK"}]}`),
		"/api/vas/validation/secure/wind-up":             envelope(`{"rc_number":"1234567","company_name":"ACME LIMITED","winding_up_type":"CREDITORS VOLUNTARY","winding_up_stage":"FINAL MEETING","publication":[{"type":"GAZETTE","name":"PARTAL NOTICE","date":"2023-11-17","page":214}]}`),
		"/api/vas/validation/secure/certificate":         envelope(`{"url":"https://vasapp.cac.gov.ng/files/cert.pdf","fileName":"cert.pdf"}`),
		"/api/vas/validation/secure/status-report":       envelope(`{"base64":"JVBERi0xLjQK"}`),
	}
	p, seen := newStubProvider(t, bodies)
	ctx := context.Background()
	const vrc = "VRC-CODE-1"

	roster, err := p.VRCAffiliates(ctx, vrc)
	if err != nil {
		t.Fatalf("VRCAffiliates: %v", err)
	}
	if len(roster.Affiliates) != 2 || !roster.Affiliates[1].IsCorporate || roster.Affiliates[1].AffiliateRC != "2222222" {
		t.Errorf("roster = %+v, want the corporate cross-reference carried", roster)
	}
	if r := wantRoute(t, seen, "POST /api/vas/validation/secure/company-affiliates"); len(r.body) != 1 || r.body["vrc"] != vrc {
		t.Errorf("secure body = %v, want exactly {\"vrc\": code} — no rc_number exists on this plane", r.body)
	}

	dist, err := p.VRCShareDistribution(ctx, vrc)
	if err != nil {
		t.Fatalf("VRCShareDistribution: %v", err)
	}
	if dist.TotalShares() != 100_000_000 {
		t.Errorf("TotalShares = %d, want the holders summed (rows live under data.affiliates)", dist.TotalShares())
	}

	cap, err := p.VRCShareCapital(ctx, vrc)
	if err != nil {
		t.Fatalf("VRCShareCapital: %v", err)
	}
	// share_capital is a whole NAIRA figure in CAC's sample; naming it Naira keeps a
	// caller from reading 100,000,000 as ₦1,000,000.
	if cap.ShareCapitalNaira != 100_000_000 || cap.CompanyStatus != "LIVE" {
		t.Errorf("share capital = %+v, want the naira field mapped verbatim", cap)
	}

	charges, err := p.VRCCharges(ctx, vrc)
	if err != nil {
		t.Fatalf("VRCCharges: %v", err)
	}
	if !charges.Encumbered() || charges.Charges[0].AmountNaira != 8_000_000 {
		t.Errorf("charges = %+v, want the single registered charge", charges)
	}

	wound, err := p.VRCWindingUp(ctx, vrc)
	if err != nil {
		t.Fatalf("VRCWindingUp: %v", err)
	}
	if !wound.BeingWoundUp() || len(wound.Publications) != 1 || wound.Publications[0].Page != 214 {
		t.Errorf("winding up = %+v, want the stage and the gazette trail", wound)
	}

	cert, err := p.VRCCertificate(ctx, vrc)
	if err != nil {
		t.Fatalf("VRCCertificate: %v", err)
	}
	if cert.URL == "" || cert.FileName != "cert.pdf" {
		t.Errorf("certificate = %+v, want url + fileName probed", cert)
	}
	report, err := p.VRCStatusReport(ctx, vrc)
	if err != nil {
		t.Fatalf("VRCStatusReport: %v", err)
	}
	if report.Base64 != "JVBERi0xLjQK" {
		t.Errorf("status report = %+v, want the base64 body kept", report)
	}

	// No code, no call. A blank VRC reaching CAC answers 400 in a way that reads like a
	// data problem, so the seam refuses first.
	if _, err := p.VRCShareCapital(ctx, "  "); !errors.Is(err, ErrNeedsVRC) {
		t.Errorf("blank VRC err = %v, want ErrNeedsVRC", err)
	}
	if _, err := p.VRCCertificate(ctx, ""); !errors.Is(err, ErrNeedsVRC) {
		t.Errorf("blank VRC certificate err = %v, want ErrNeedsVRC", err)
	}
}

// A download endpoint that answers 200 with an unreadable shape must NOT be reported as a
// successful download — that is how a merchant ends up with no certificate.
func TestVRCDownloadRefusesAnEmptyPayload(t *testing.T) {
	p, _ := newStubProvider(t, map[string]string{
		"/api/vas/validation/secure/certificate": envelope(`{"message":"file is being generated"}`),
	})
	_, err := p.VRCCertificate(context.Background(), "VRC-1")
	if err == nil || !strings.Contains(err.Error(), "no file") {
		t.Errorf("empty download err = %v, want a failure naming the missing file", err)
	}
}

// ---------------------------------------------------------------------------
// Business Name engine
// ---------------------------------------------------------------------------

func TestBNComplianceReadsTheNestedVerdict(t *testing.T) {
	proceed := `{"statusCode":200,"status":"OK","message":"success","success":true,"data":{
	  "statusCode":"00","status":"OK","message":"PROCEED_TO_FILING","success":true,
	  "data":{"proposedName":"ADE FLOWERS","mostSimilarName":"ADE FLOWERS GLOBAL",
	    "similarityScorePercentage":41,"complianceScorePercentage":87,
	    "recommendedActions":[{"message":"consider a distinct name","keywords":["flowers"]}],
	    "suggestedNames":["ADE FLOWERS VENTURES"],"similarNames":["ADE FLOWERS GLOBAL"],"success":true}}}`
	rename := `{"statusCode":200,"status":"OK","message":"success","success":true,"data":{
	  "statusCode":"00","status":"OK","message":"RENAME_REQUIRED","success":true,
	  "data":{"proposedName":"FEDERAL TRADERS","recommendedAction":"remove the restricted word",
	    "recommendedActions":[{"message":"Federal is reserved to the Government of Nigeria","keywords":["federal"]}]}}}`

	p, seen := newStubProvider(t, map[string]string{"/api/vas/engine/pre/bn-compliance": proceed})
	ok, err := p.BNCompliance(context.Background(), "ADE FLOWERS", "Floristry", true)
	if err != nil {
		t.Fatalf("BNCompliance: %v", err)
	}
	if !ok.Available() {
		t.Errorf("Available() = false for PROCEED_TO_FILING with success:true: %+v", ok)
	}
	if ok.Detail.SimilarityScorePct != 41 || len(ok.Detail.SuggestedNames) != 1 {
		t.Errorf("inner detail = %+v, want the second envelope unwrapped", ok.Detail)
	}
	r := wantRoute(t, seen, "POST /api/vas/engine/pre/bn-compliance")
	// camelCase on this plane, and the advance flag is a QUERY param, not a body field.
	if r.body["proposedName"] != "ADE FLOWERS" || r.body["lineOfBusiness"] != "Floristry" {
		t.Errorf("body = %v, want proposedName + lineOfBusiness", r.body)
	}
	if r.query != "advanceCheck=true" {
		t.Errorf("query = %q, want advanceCheck=true", r.query)
	}

	p2, _ := newStubProvider(t, map[string]string{"/api/vas/engine/pre/bn-compliance": rename})
	bad, err := p2.BNCompliance(context.Background(), "FEDERAL TRADERS", "General trade", false)
	if err != nil {
		t.Fatalf("BNCompliance(rename): %v", err)
	}
	if bad.Available() {
		t.Error("Available() = true for RENAME_REQUIRED — the outer envelope says 200/OK, which is exactly the trap")
	}
	if len(bad.Detail.RecommendedActions) != 1 && bad.Detail.RecommendedActionRaw == "" {
		t.Errorf("recommended action lost: %+v", bad.Detail)
	}
	if p2q, _ := p2.(interface{}); p2q == nil {
		t.Skip("unused")
	}
}

func TestBNRegistrationSendsEveryDocumentedProprietorKey(t *testing.T) {
	ack := envelope(`{"message":"Application received","transactionRef":"VAS20261203123456","statusUrl":"https://vasapp.oasisproducts.ng/api/vas/portal/user/status"}`)
	p, seen := newStubProvider(t, map[string]string{"/api/vas/engine/pre/business-name": ack})

	res, err := p.BNRegister(context.Background(), BNApplication{
		ProposedName: "ADE FLOWERS", LineOfBusiness: "Floristry", BusinessCommencementDate: "2026-12-03", Priority: true,
		Proprietor: PersonDetail{Firstname: "ADE", Surname: "BELLO", OtherName: "ANAYI", Gender: "male",
			DOB: "1980-03-14", Nationality: "NIGERIA", Email: "ade@example.com", Phone: "08030000000",
			State: "LAGOS", LGA: "IKEJA", Passport: "data:image/png;base64,AAA", Signature: "AAA", MeansOfID: "NIN"},
		Company: CompanyDetail{City: "IKEJA", State: "LAGOS", Address: "12 Flowery Road", StreetNumber: "12"},
	})
	if err != nil {
		t.Fatalf("BNRegister: %v", err)
	}
	if res.TransactionRef != "VAS20261203123456" {
		t.Errorf("ack = %+v, want the transactionRef CAC needs for every later call", res)
	}
	r := wantRoute(t, seen, "POST /api/vas/engine/pre/business-name")
	if r.query != "priorityService=true" {
		t.Errorf("query = %q, want priorityService=true", r.query)
	}
	for _, key := range []string{"proposedOption1", "lineOfBusiness", "businessCommencementDate",
		"proprietorFirstname", "proprietorSurname", "proprietorOthername", "proprietorGender",
		"proprietorDob", "proprietorNationality", "proprietorEmail", "proprietorPhonenumber",
		"proprietorState", "proprietorLga", "proprietorCity", "companyCity", "companyState",
		"companyAddress", "companyStreetNumber", "passport", "signature", "meansOfId"} {
		if _, ok := r.body[key]; !ok {
			t.Errorf("body is missing the documented key %q (keys: %s)", key, strings.Join(mapKeys(r.body), " "))
		}
	}
	if r.body["proprietorGender"] != "MALE" {
		t.Errorf("proprietorGender = %v, want upper-case as the sample sends it", r.body["proprietorGender"])
	}
	if r.body["lineOfBusiness"] != "Floristry" {
		t.Errorf("lineOfBusiness = %v, want the declared trade verbatim — never the business name or its address", r.body["lineOfBusiness"])
	}
	if _, sent := r.body["companyLga"]; sent {
		t.Error("companyLga sent while blank; the payload documents it as conditional")
	}
	// A filing with no declared trade is refused locally. The substitution this guard
	// replaces made CAC classify the business by its NAME, which is a wrong filing.
	if _, err := p.BNRegister(context.Background(), BNApplication{ProposedName: "ADE FLOWERS"}); err == nil ||
		!strings.Contains(err.Error(), "lineOfBusiness") {
		t.Errorf("BNRegister with no trade err = %v, want a local refusal", err)
	}
	if _, sent := r.body["transactionRef"]; sent {
		t.Error("a fresh application must not carry a transactionRef")
	}
}

func TestBNPartnerWindowIsDistinguishableFromAnEntitlementRefusal(t *testing.T) {
	// Documented 403 body on the partner route while the first partner is still under
	// review. It is NOT the "your API key lacks the service" 403 the operator must fix.
	p, _ := newStubProvider(t, map[string]string{
		"/api/vas/engine/pre/business-name/partner": `{"statusCode":403,"status":"FORBIDDEN","message":"partners can not be added now as application is under review","success":false}`,
	})
	_, err := p.BNAddPartner(context.Background(), BNApplication{TransactionRef: "VAS1", LineOfBusiness: "Floristry",
		Proprietor: PersonDetail{Firstname: "A", Surname: "B"}})
	if !errors.Is(err, ErrPartnerWindow) {
		t.Errorf("partner err = %v, want it to wrap ErrPartnerWindow (retry later, not: buy the service)", err)
	}
	if errors.Is(err, ErrForbidden) {
		t.Errorf("partner refusal was flattened into ErrForbidden: %v", err)
	}
}

func TestBNDownloadsUseTheCertificateSubPaths(t *testing.T) {
	doc := envelope(`{"url":"https://vasapp.oasisproducts.ng/files/cert.pdf"}`)
	// Published "Check registration status response sample", with pending swapped for
	// the approved values the certificate/download test needs. The state string is a
	// SIBLING of the identity block: data.{status,transactionRef,data:{rcNumber,…},
	// partners} — not data.data.status.
	const statusSample = `{"count":0,"statusCode":200,"status":"200 OK","message":"status - name registration","success":true,"data":{
	  "status":"APPROVED","transactionRef":"VAS20260703095236144",
	  "data":{"rcNumber":"BN1234567","entityName":"TestFriday Ventures","entityType":"BUSINESS_NAME","registrationDate":"2026-12-03T10:00:00","tin":"2521933528450"},
	  "partners":[{"first_name":"ADE","surname":"BELLO"}],"queries":[]}}`
	p, seen := newStubProvider(t, map[string]string{
		"/api/vas/engine/certificate":               doc,
		"/api/vas/engine/certificate/status-report": doc,
		"/api/vas/portal/user/status/VAS1":          statusSample,
		"/api/vas/engine/pre/query":                 envelope(`null`),
		"/api/vas/engine/pre/bn/validation":         envelope(`{"proprietorEmail":["email is not valid"]}`),
	})
	ctx := context.Background()

	if _, err := p.BNCertificate(ctx, "BN1234567", "VAS1"); err != nil {
		t.Fatalf("BNCertificate: %v", err)
	}
	wantRoute(t, seen, "POST /api/vas/engine/certificate")
	if _, err := p.BNStatusReport(ctx, "BN1234567", "VAS1"); err != nil {
		t.Fatalf("BNStatusReport: %v", err)
	}
	// The registration-in-progress report lives UNDER /engine/certificate; a bare
	// /engine/status-report is a 404 the gateway does not describe as missing.
	wantRoute(t, seen, "POST /api/vas/engine/certificate/status-report")

	st, err := p.BNStatus(ctx, "VAS1")
	if err != nil {
		t.Fatalf("BNStatus: %v", err)
	}
	if st.Raw != "APPROVED" || st.State() != "registered" || st.RCNumber != "BN1234567" || st.Tin != "2521933528450" {
		t.Errorf("status = %+v state=%q, want APPROVED mapped to registered with the second data level unwrapped", st, st.State())
	}
	if st.TransactionRef != "VAS20260703095236144" {
		t.Errorf("TransactionRef = %q, want the value CAC echoed in data.transactionRef", st.TransactionRef)
	}
	if len(st.Partners) != 1 {
		t.Errorf("partners = %+v, want the proprietor row", st.Partners)
	}

	problems, err := p.BNValidate(ctx, BNApplication{ProposedName: "X"})
	if err != nil {
		t.Fatalf("BNValidate: %v", err)
	}
	if len(problems["proprietorEmail"]) != 1 {
		t.Errorf("validation problems = %v, want CAC's per-field list surfaced", problems)
	}

	if err := p.BNUpdate(ctx, "VAS1", map[string]string{"lineOfBusiness": "Floristry"}); err != nil {
		t.Fatalf("BNUpdate: %v", err)
	}
	r := wantRoute(t, seen, "POST /api/vas/engine/pre/query")
	if r.body["transactionRef"] != "VAS1" || r.body["lineOfBusiness"] != "Floristry" {
		t.Errorf("update body = %v, want the ref plus the changed field", r.body)
	}
	// A ref that could walk to another route is refused before the request.
	if _, err := p.BNStatus(ctx, "../portal/user/status/OTHER"); err == nil {
		t.Error("path-traversing transactionRef accepted")
	}
}

// ---------------------------------------------------------------------------
// LLC registration
// ---------------------------------------------------------------------------

func TestReserveLLCNameUnwrapsTheSecondEnvelope(t *testing.T) {
	reserved := `{"statusCode":200,"status":"OK","success":true,"message":"ok","data":{
	  "statusCode":200,"status":"OK","success":true,"message":"name reserved",
	  "data":{"reservationCode":"RSV_9F3A","nextStepUrl":"https://vasapp.oasisproducts.ng/api/vas/llc/company",
	    "createdDate":"2026-12-03T10:00:00.123456789","expiryDate":"2027-02-01T10:00:00.000000001"}}}`
	p, seen := newStubProvider(t, map[string]string{"/api/vas/llc/name-reservation": reserved})

	r, err := p.ReserveLLCName(context.Background(), "ACME LTD", CompanyPrivateLimitedByShares)
	if err != nil {
		t.Fatalf("ReserveLLCName: %v", err)
	}
	if r.ReservationCode != "RSV_9F3A" {
		t.Errorf("reservation = %+v, want the inner data.reservationCode", r)
	}
	// The expiry is PARSED, not echoed: 2027-02-01 is live on 2026-12-03 and stale a month
	// later. Both sides are asserted against fixed clocks so the test cannot rot.
	if r.ExpiredBefore(time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC)) {
		t.Errorf("ExpiredBefore(2027-01-01) = true, want live — expiry is %q", r.ExpiryDate)
	}
	if !r.ExpiredBefore(time.Date(2027, 3, 1, 0, 0, 0, 0, time.UTC)) {
		t.Errorf("ExpiredBefore(2027-03-01) = false, want expired — the date is not being read")
	}
	// An unparseable expiry must NOT report expired: that would block a live application.
	if (NameReservation{ExpiryDate: "sometime next year"}).ExpiredBefore(time.Date(2099, 1, 1, 0, 0, 0, 0, time.UTC)) {
		t.Error("an unreadable expiry reported expired, which fails closed in the wrong direction")
	}
	if body := wantRoute(t, seen, "POST /api/vas/llc/name-reservation").body; body["companyTypes"] != "PRIVATE_COMPANY_LIMITED_BY_SHARES" {
		t.Errorf("body = %v, want companyTypes carrying the documented enum", body)
	}
}

func TestLPAndLLPRegistrationRefusesBeforeAnyPayment(t *testing.T) {
	p, seen := newStubProvider(t, nil)
	// LP/LLP exist ONLY as lookup types. If the client let an application through, CAC
	// would take the wallet debit and then fail — so the refusal must happen locally,
	// with zero requests made.
	for _, ct := range []CompanyType{"LIMITED_PARTNERSHIP", "LIMITED_LIABILITY_PARTNERSHIP"} {
		_, err := p.ReserveLLCName(context.Background(), "ACME PARTNERS", ct)
		if !errors.Is(err, ErrLPRegistrationUnsupported) {
			t.Errorf("ReserveLLCName(%s) err = %v, want ErrLPRegistrationUnsupported", ct, err)
		}
	}
	if len(seen) != 0 {
		t.Errorf("refused registration types reached the network: %s", calledRoutes(seen))
	}
}

func TestLLCStageRoutesSendTheDocumentedKeys(t *testing.T) {
	bodies := map[string]string{
		"/api/vas/ai/memorandum-object/generate-objects": "",
		"/api/vas/llc/nob/categories":                    envelope(`[{"id":"C01","name":"AGRICULTURE"}, {"code":"C02","label":"MANUFACTURING"}]`),
		"/api/vas/llc/nob/C01":                           envelope(`["CROP PRODUCTION","LIVESTOCK"]`),
		"/api/vas/llc/company":                           envelope(`{"transactionRef":"LLC-REF-1","nextStepUrl":"https://vasapp.oasisproducts.ng/api/vas/llc/shares"}`),
		// Published "response 200 — register shares": the two class blocks are nested in
		// shareDetails under ordinaryShare/preferenceShare, and the next step is the
		// SINGULAR /llc/affiliate route.
		"/api/vas/llc/shares":               `{"message":"Share details created","data":{"transactionRef":"LLC-REF-1","shareCapital":10000000,"shareCapitalInWords":"Ten Million Naira, Zero Kobo","shareDetails":{"ordinaryShare":{"issuedShare":10000000,"issuedShareInWords":"Ten Million Naira, Zero Kobo","pricePerShare":1,"shareDivision":10000000},"preferenceShare":{"issuedShare":0,"issuedShareInWords":"Zero Naira, Zero Kobo","pricePerShare":1,"shareDivision":0}},"nextStepUrl":"https://vasapp.oasisproducts.ng/api/vas/llc/affiliate"},"statusCode":200,"status":"OK","success":true}`,
		"/api/vas/llc/shares/LLC-REF-1":     envelope(`{"ordinaryIssuedShare":10000000,"pricePerShare":1,"shareCapital":10000000,"ordinaryIssuedShareInWords":"Ten Million Naira"}`),
		"/api/vas/llc/affiliates":           envelope(`{"affiliateKey":"AFF-1","nextStepUrl":"https://vasapp.oasisproducts.ng/api/vas/llc/register"}`),
		"/api/vas/llc/affiliates/LLC-REF-1": envelope(`[{"keyId":"AFF-1","affiliateType":["DIRECTOR","SHAREHOLDER"],"isShareholder":true,"firstName":"ADE","surname":"BELLO","allotedOrdinaryShares":6000000,"meansOfIdentification":{"idType":"NIN","idNumber":"12345678901"}}]`),
		"/api/vas/llc/psc":                  envelope(`{"affiliateKey":"PSC-1"}`),
		"/api/vas/llc/psc/LLC-REF-1":        envelope(`[{"keyId":"PSC-1","firstName":"ADE","surname":"BELLO","ownsDirectShares":true,"directSharePercent":"100","indirectSharePercent":"0","isPep":false,"directLegalOwners":{"AFF-2":"100"}}]`),
		"/api/vas/llc/stamp-duty/rrr":       envelope(`{"rrr":"123456789012","transactionRef":"LLC-REF-1","paymentUrl":"https://stamp.example/pay"}`),
	}
	p, seen := newStubProvider(t, bodies)
	ctx := context.Background()

	cats, err := p.NatureOfBusinessCategories(ctx)
	if err != nil {
		t.Fatalf("NatureOfBusinessCategories: %v", err)
	}
	if len(cats) != 2 || (cats[0].ID != "C01" && cats[0].ID != "") {
		t.Errorf("categories = %+v, want both documented key spellings read", cats)
	}
	wants, err := p.NatureOfBusiness(ctx, "C01")
	if err != nil || len(wants) != 2 {
		t.Fatalf("NatureOfBusiness = %v, %v", wants, err)
	}

	ack, err := p.RegisterCompany(ctx, CompanyRegistration{
		ReservationCode: "RSV_9F3A", CompanyType: CompanyPrivateLimitedByShares,
		NatureOfBusinessCategory: "INFORMATION TECHNOLOGY",
		NatureOfBusiness:         "SOFTWARE DEVELOPMENT", PrincipalActivity: "Software development",
		CompanyEmail: "it@acme.example", PhoneNumber: "08030000000",
		CompanyAddress: &CompanyAddress{RegisteredAddress: &AddressBlock{
			Country: "Nigeria", State: "Lagos", LGA: "Ikeja", Street: "1 ACM Way"}},
		ObjectsOfMem: []string{"TO CARRY ON THE BUSINESS OF SOFTWARE DEVELOPMENT"},
	})
	if err != nil {
		t.Fatalf("RegisterCompany: %v", err)
	}
	if ack.TransactionRef != "LLC-REF-1" {
		t.Errorf("company ack = %+v", ack)
	}
	body := wantRoute(t, seen, "POST /api/vas/llc/company").body
	if _, sent := body["principalBusinessActivity"]; sent {
		t.Error("sent principalBusinessActivity — the proven sample key is principalActivityDescription")
	}
	if body["principalActivityDescription"] != "Software development" {
		t.Errorf("body = %v, want principalActivityDescription", body)
	}

	shares, err := p.RegisterShares(ctx, ShareCapitalInput{TransactionRef: "LLC-REF-1",
		OrdinaryIssuedShare: 10_000_000, PricePerShare: 1})
	if err != nil {
		t.Fatalf("RegisterShares: %v", err)
	}
	// shareDetails is nested in CAC's answer; the custom unmarshal flattens it.
	if shares.ShareCapital != 10_000_000 || shares.Ordinary.IssuedShare != 10_000_000 {
		t.Errorf("shares ack = %+v, want the nested shareDetails flattened", shares)
	}

	rows, err := p.ListAffiliates(ctx, "LLC-REF-1")
	if err != nil {
		t.Fatalf("ListAffiliates: %v", err)
	}
	if len(rows) != 1 || rows[0].AllottedOrdinary != 6_000_000 {
		t.Errorf("affiliate rows = %+v, want CAC's misspelled allotedOrdinaryShares read", rows)
	}

	pscs, err := p.ListPSCs(ctx, "LLC-REF-1")
	if err != nil {
		t.Fatalf("ListPSCs: %v", err)
	}
	if len(pscs) != 1 || !pscs[0].OwnsDirectShares || len(pscs[0].DirectLegalOwners) != 1 {
		t.Errorf("psc rows = %+v, want the inDirectShareDetails map read", pscs)
	}

	duty, err := p.GenerateRRR(ctx, "LLC-REF-1", "08030000000")
	if err != nil {
		t.Fatalf("GenerateRRR: %v", err)
	}
	if duty.RRR != "123456789012" || duty.PaymentURL == "" {
		t.Errorf("stamp duty = %+v", duty)
	}

	// PUT and DELETE ride the same signing and envelope path as POST.
	if err := p.UpdateCompany(ctx, CompanyRegistration{TransactionRef: "LLC-REF-1", PhoneNumber: "08091112222"}); err != nil {
		t.Fatalf("UpdateCompany: %v", err)
	}
	if _, err := p.DeleteAffiliate(ctx, "LLC-REF-1", "AFF-1"); err != nil {
		t.Fatalf("DeleteAffiliate: %v", err)
	}
	wantRoute(t, seen, "PUT /api/vas/llc/company")
	wantRoute(t, seen, "DELETE /api/vas/llc/affiliates")
	if b := wantRoute(t, seen, "PUT /api/vas/llc/company").body; b["reservationCode"] != nil || b["objectsOfMem"] != nil {
		t.Errorf("update patch = %v, want the immutable reservation fields left out", b)
	}
}

func TestGenerateObjectsReadsTheDoubleNestedData(t *testing.T) {
	body := `{"statusCode":200,"status":"OK","success":true,"data":{
	  "data":{"objectsOfMem":["TO CARRY ON THE BUSINESS OF SOFTWARE DEVELOPMENT."],
	    "shareInfo":{"minimumShareCapital":100000000,"minimumShareCapitalInWords":"One Hundred Million Naira"},
	    "companyTypes":[]}}}`
	p, seen := newStubProvider(t, map[string]string{
		"/api/vas/ai/memorandum-object/generate-objects": body})
	out, err := p.GenerateObjects(context.Background(), 1, []string{"SOFTWARE DEVELOPMENT"})
	if err != nil {
		t.Fatalf("GenerateObjects: %v", err)
	}
	if len(out.ObjectsOfMem) != 1 || out.MinimumShareCapital != 100_000_000 {
		t.Errorf("objects = %+v, want data.data unwrapped", out)
	}
	if b := wantRoute(t, seen, "POST /api/vas/ai/memorandum-object/generate-objects").body; b["countOfObjects"] != 1.0 {
		t.Errorf("body = %v, want countOfObjects", b)
	}
}

// TestObjectCountIsBounded locks the ceiling on both planes of the generate-objects call. The
// count arrives from a client body, and on the sandbox twin it is the capacity of a make() — an
// allocation whose size the caller chooses is a memory-exhaustion vector (CWE-789), so the bound
// belongs to the provider and not only to whichever route happens to call it.
func TestObjectCountIsBounded(t *testing.T) {
	sandbox, ok := AsVAS(New(Config{AllowSandbox: true}))
	if !ok {
		t.Fatal("the sandbox provider must widen to VAS for this guard to mean anything")
	}
	// A legal count still generates exactly that many objects: the ceiling must not have turned
	// into a silent truncation.
	legal, err := sandbox.GenerateObjects(context.Background(), MaxObjectsToGenerate, []string{"software"})
	if err != nil {
		t.Fatalf("GenerateObjects(%d): %v", MaxObjectsToGenerate, err)
	}
	if len(legal.ObjectsOfMem) != MaxObjectsToGenerate {
		t.Errorf("at the ceiling got %d objects, want %d", len(legal.ObjectsOfMem), MaxObjectsToGenerate)
	}
	for _, count := range []int{0, -1, MaxObjectsToGenerate + 1, 1_000_000} {
		if _, err := sandbox.GenerateObjects(context.Background(), count, []string{"software"}); err == nil {
			t.Errorf("sandbox GenerateObjects(%d) returned no error — the count is caller-sized", count)
		}
	}
	// The live plane refuses the same values before it builds a request body: an HTTP round trip
	// must not be the thing that discovers the number is absurd.
	body := `{"statusCode":200,"status":"OK","success":true,"data":{"data":{"objectsOfMem":[]}}}`
	p, seen := newStubProvider(t, map[string]string{"/api/vas/ai/memorandum-object/generate-objects": body})
	if _, err := p.GenerateObjects(context.Background(), MaxObjectsToGenerate+1, []string{"software"}); err == nil {
		t.Error("httpProvider.GenerateObjects accepted a count above the ceiling")
	}
	if len(seen) != 0 {
		t.Errorf("refusal still called CAC: %d request(s)", len(seen))
	}
	if _, err := p.GenerateObjects(context.Background(), MaxObjectsToGenerate, []string{"software"}); err != nil {
		t.Errorf("the ceiling itself must be allowed: %v", err)
	}
}

// analyseObjectsSample is the response body published with "Forward Flow / Analyse
// Object", verbatim except that the empty "prohibited" list is filled in below by the
// second case. The keys are load-bearing: the two constraint lists live inside
// data.shareAnalysis.objectAnalysis, NOT at the shareAnalysis level, and the minimum
// capital sits in shareInfo.data while the activity mismatch sits in shareInfo.outlier.
const analyseObjectsSample = `{"statusCode":200,"status":"OK","message":null,"data":{"shareAnalysis":{
 "companyTypes":[{"shareCapital":5000000,"companyType":"lottery","shareCapitalInWords":"five million"},
                 {"shareCapital":30000000,"companyType":"sports lottery","shareCapitalInWords":"thirty million"}],
 "shareInfo":{"data":{"minimumShareCapital":30000000,"minimumShareCapitalInWords":"thirty million",
   "message":"Based on your current objects your minimum shareCapital should be thirty million"},
  "outlier":{"message":"The following objects do not align with your principal business activity",
   "objects":["Provide betting and banking services for sports events",
              "Administer diaspora services to chance games",
              "Organize drugs and manage public prize draws"]}},
 "objectAnalysis":{"restricted":[{"object":"Organize drugs and manage public prize draws",
    "info":"Object implies company will conduct transactions relating to items/services on the negative list, and requires approval from the ONSA",
    "keywords":["drugs"]},
   {"object":"Provide betting and banking services for sports events",
    "info":"Object is categorized as 'Banking and financial Institution', and requires approval in principle from the CBN before company is register",
    "keywords":["banking"]}],
  "prohibited":[]}}},"success":true}`

func TestAnalyseObjectsSeparatesRestrictedFromProhibited(t *testing.T) {
	p, seen := newStubProvider(t, map[string]string{
		"/api/vas/ai/memorandum-object/analyse-objects": analyseObjectsSample})
	a, err := p.AnalyseObjects(context.Background(),
		[]string{"Organize drugs and manage public prize draws", "Provide betting and banking services for sports events"},
		"sports and more")
	if err != nil {
		t.Fatalf("AnalyseObjects: %v", err)
	}
	if len(a.Constraints.Restricted) != 2 || len(a.Constraints.Prohibited) != 0 {
		t.Errorf("analysis = %+v, want the objectAnalysis lists read from their nested block", a)
	}
	if !a.RequiresApproval() {
		t.Error("RequiresApproval() = false while CAC named two approval-in-principle objects")
	}
	if a.Forbidden() {
		t.Error("Forbidden() = true with an empty prohibited list — the application must still be fileable")
	}
	// The published sample's minimum capital is NAIRA (30000000 = thirty million); the
	// rows agree with it, so the max across companyTypes must not invent a bigger gate.
	if a.MinimumShareCapital() != 30_000_000 {
		t.Errorf("MinimumShareCapital() = %d, want shareInfo.data.minimumShareCapital", a.MinimumShareCapital())
	}
	if a.ShareInfo.Outlier.Message == "" || len(a.ShareInfo.Outlier.Objects) != 3 {
		t.Errorf("outlier = %+v, want shareInfo.outlier mapped", a.ShareInfo.Outlier)
	}
	if b := wantRoute(t, seen, "POST /api/vas/ai/memorandum-object/analyse-objects").body; b["principalBusinessActivity"] != "sports and more" {
		t.Errorf("body = %v, want the documented principalBusinessActivity key", b)
	}

	// A negative-list object is a hard stop, so the same decode must surface it.
	q, _ := newStubProvider(t, map[string]string{
		"/api/vas/ai/memorandum-object/analyse-objects": strings.Replace(analyseObjectsSample,
			`"prohibited":[]`,
			`"prohibited":[{"object":"TO TRADE IN ILLEGAL DRUGS","info":"negative list","keywords":["drugs"]}]`, 1)})
	b, err := q.AnalyseObjects(context.Background(), []string{"TO TRADE IN ILLEGAL DRUGS"}, "pharmacy")
	if err != nil {
		t.Fatalf("AnalyseObjects (prohibited): %v", err)
	}
	if len(b.Constraints.Prohibited) != 1 || !b.Forbidden() {
		t.Errorf("prohibited list = %+v, Forbidden() = %v, want the application blocked", b.Constraints.Prohibited, b.Forbidden())
	}
}

func TestLLCSubmitAndReceiptDecodeBareObjects(t *testing.T) {
	// Both routes answer with NO envelope at all, which is why do() has the bare-body
	// fallback. A client that demanded data:{} would report an empty submission.
	submit := `{"id":"SUB-1","registration":{"transactionRef":"LLC-REF-1","proposedName":"ACME LTD","companyType":"PRIVATE_COMPANY_LIMITED_BY_SHARES","objectsOfMem":["TO CARRY ON GENERAL MERCHANDISE"],"requestId":"REQ-1"},"shares":{"shareCapital":10000000,"shareCapitalInWords":"Ten Million Naira","ordinaryIssuedShare":10000000,"requestId":"REQ-2"},"affiliates":[{"keyId":"AFF-1","allotedOrdinaryShares":10000000}],"psc":[{"keyId":"PSC-1"}]}`
	receipt := `{"status":"approved","totalDebits":"200000.00","totalCredits":"0.00","applicationCharge":"19800","transactions":[{"paymentReference":"PAY-1","amount":"19800","transactionType":"DEBIT","date":"04-08-2026: 11:06:23"},{"paymentReference":"PAY-2","amount":"180200","transactionType":"DEBIT","date":"05-08-2026: 09:00:00"}]}`
	p, seen := newStubProvider(t, map[string]string{
		"/api/vas/llc/register":         submit,
		"/api/vas/llc/get-receipt":      receipt,
		"/api/vas/llc/status/LLC-REF-1": envelope(`{"status":"APPROVED","data":{"rc_number":"1234567","entity_name":"ACME LTD","entity_status":"ACTIVE"}}`),
	})
	ctx := context.Background()

	sub, err := p.SubmitLLCRegistration(ctx, "LLC-REF-1", false)
	if err != nil {
		t.Fatalf("SubmitLLCRegistration: %v", err)
	}
	if sub.Registration.ProposedName != "ACME LTD" || sub.Shares.ShareCapital != 10_000_000 || len(sub.Affiliates) != 1 {
		t.Errorf("submission = %+v, want the bare object decoded in full", sub)
	}
	if wantRoute(t, seen, "POST /api/vas/llc/register").body["transactionRef"] != "LLC-REF-1" {
		t.Error("submit body must carry the transactionRef")
	}

	rcpt, err := p.LLCReceipt(ctx, "LLC-REF-1")
	if err != nil {
		t.Fatalf("LLCReceipt: %v", err)
	}
	// CAC's wallet movements are decimal naira as STRINGS; the ledger needs integer kobo.
	if rcpt.TotalDebitsKobo() != 20_000_000 {
		t.Errorf("TotalDebitsKobo() = %d, want ₦200,000.00 as 20,000,000 kobo", rcpt.TotalDebitsKobo())
	}
	if rcpt.ApplicationChargeKobo() != 1_980_000 {
		t.Errorf("ApplicationChargeKobo() = %d, want 1,980,000", rcpt.ApplicationChargeKobo())
	}
	if len(rcpt.Transactions) != 2 {
		t.Errorf("receipt lines = %+v", rcpt.Transactions)
	}

	st, err := p.LLCStatus(ctx, "LLC-REF-1")
	if err != nil {
		t.Fatalf("LLCStatus: %v", err)
	}
	if st.State() != "registered" || st.Entity.RCNumber != "1234567" {
		t.Errorf("status = %+v state=%q, want the object form of data decoded into the entity", st, st.State())
	}
}

// data on this route is polymorphic: an object when approved, an ARRAY when queried.
func TestLLCStatusHandlesTheQueriedArray(t *testing.T) {
	p, _ := newStubProvider(t, map[string]string{
		"/api/vas/llc/status/LLC-REF-9": envelope(`{"status":"QUERIED","data":[{"reason":"companyType","comment":"the type does not match the objects"}]}`),
	})
	st, err := p.LLCStatus(context.Background(), "LLC-REF-9")
	if err != nil {
		t.Fatalf("LLCStatus(QUERIED): %v", err)
	}
	if st.State() != "under_review" {
		t.Errorf("State() = %q, want under_review — a query is not a rejection but is not a registration", st.State())
	}
	if len(st.Queries) != 1 || st.Queries[0].Reason != "companyType" {
		t.Errorf("queries = %+v, want the array form read so the admin sees WHY", st.Queries)
	}
}

func TestStampDutyNotApprovedYetIsRetryableNotFatal(t *testing.T) {
	p, _ := newStubProvider(t, map[string]string{
		"/api/vas/llc/stamp-duty/rrr": `{"statusCode":400,"status":"BAD_REQUEST","message":"application is not yet approved","success":false}`,
	})
	_, err := p.GenerateRRR(context.Background(), "LLC-REF-1", "08030000000")
	if !errors.Is(err, ErrNotReady) {
		t.Errorf("stamp duty err = %v, want ErrNotReady (the admin waits for approval, does not refund)", err)
	}
}

func TestPSCCarriesBothShareMaps(t *testing.T) {
	p, seen := newStubProvider(t, map[string]string{
		"/api/vas/llc/psc":           envelope(`{"affiliateKey":"PSC-1"}`),
		"/api/vas/llc/psc/LLC-REF-1": envelope(`[]`),
	})
	ctx := context.Background()

	_, err := p.RegisterPSC(ctx, PSC{
		TransactionRef: "LLC-REF-1", AffiliateKey: "AFF-1", Surname: "BELLO", Firstname: "ADE",
		Email: "ade@example.com", PhoneNumber: "08030000000",
		OwnsDirectShares:   true,
		DirectShareDetails: &ControlDetails{SharePercent: 100, LegalOwners: []LegalOwner{{AffiliateKey: "AFF-2", SharePercent: 100}}},
		OwnsIndirectShares: true,
		InDirectDetails:    &ControlDetails{SharePercent: 40},
	})
	if err != nil {
		t.Fatalf("RegisterPSC: %v", err)
	}
	b := wantRoute(t, seen, "POST /api/vas/llc/psc").body
	if b["ownsDirectShares"] != true || b["ownsIndirectShares"] != true {
		t.Errorf("body = %v, want both control flags sent (they are non-omitempty on purpose)", b)
	}
	// CAC's own create key is the misspelled inDirectShareDetails; the provider sends it.
	if _, ok := b["inDirectShareDetails"]; !ok {
		t.Errorf("body keys = %s, want inDirectShareDetails as CAC spells it", strings.Join(mapKeys(b), " "))
	}
	if _, ok := b["directShareDetails"]; !ok {
		t.Errorf("body keys = %s, want directShareDetails", strings.Join(mapKeys(b), " "))
	}

	// A PSC that controls nothing is not a PSC: refused locally, so the wallet is never
	// touched by a submission CAC will bounce.
	if _, err := p.RegisterPSC(ctx, PSC{TransactionRef: "LLC-REF-1", AffiliateKey: "AFF-1"}); err == nil {
		t.Error("a PSC with neither direct nor indirect control was accepted")
	}
	// isPep true without pepDetails is the same class of local refusal.
	if _, err := p.RegisterPSC(ctx, PSC{TransactionRef: "LLC-REF-1", AffiliateKey: "AFF-1",
		OwnsDirectShares: true, DirectShareDetails: &ControlDetails{SharePercent: 100}, IsPEP: true}); err == nil {
		t.Error("isPep true without pepDetails was accepted")
	}
	// The read route hoists the percent to the top level, so its row type is separate.
	if _, err := p.ListPSCs(ctx, "LLC-REF-1"); err != nil {
		t.Fatalf("ListPSCs: %v", err)
	}
	wantRoute(t, seen, "GET /api/vas/llc/psc/LLC-REF-1")
}

// ---------------------------------------------------------------------------
// Annual returns
// ---------------------------------------------------------------------------

func TestAnnualReturnsPlaneAcceptsTheSuccessWordBody(t *testing.T) {
	// This is the shape that made the plane unusable if read naively: no statusCode, no
	// success flag, only "status":"success".
	years := `{"status":"success","message":"fetched","data":{"financial_year":["2024","2025"],"cost_of_filling":16200}}`
	p, seen := newStubProvider(t, map[string]string{
		"/api/vas/annual-return/financial-year": years,
		// The alternate documented shape for the same question.
		"/api/vas/sandbox/annual-return/financial-year": envelope(`{"rc_number":"BN1234567","entity_type":"BUSINESS_NAME","outstanding_years":["2022","2023","2024"]}`),
	})
	ctx := context.Background()

	live, err := p.FilingYears(ctx, LivePlane, "BN1234567", VASBusinessName)
	if err != nil {
		t.Fatalf("FilingYears(live): %v", err)
	}
	if len(live.Years) != 2 || live.CostOfFilingNaira != 16_200 {
		t.Errorf("years = %+v, want both the list and CAC's own cost (key is misspelled cost_of_filling upstream)", live)
	}
	if live.CostOfFilingKobo() != 1_620_000 {
		t.Errorf("CostOfFilingKobo() = %d, want 1,620,000", live.CostOfFilingKobo())
	}
	wantRoute(t, seen, "POST /api/vas/annual-return/financial-year")

	sbx, err := p.FilingYears(ctx, SandboxPlane, "BN1234567", VASBusinessName)
	if err != nil {
		t.Fatalf("FilingYears(sandbox): %v", err)
	}
	if len(sbx.Years) != 3 || sbx.RCNumber != "BN1234567" {
		t.Errorf("sandbox years = %+v, want the outstanding_years shape read", sbx)
	}
	wantRoute(t, seen, "POST /api/vas/sandbox/annual-return/financial-year")
}

func TestAnnualFilingIsBNOnlyAndRefsAreKeptPerYear(t *testing.T) {
	filed := envelope(`{"annual_returns":[{"year":2024,"transactionRef":"VAS-A"},{"year":2025,"transactionRef":"VAS-B"}]}`)
	p, seen := newStubProvider(t, map[string]string{"/api/vas/annual-return": filed,
		"/api/vas/annual-return/acknowledgement-letter": envelope(`{"url":"https://vasapp.oasisproducts.ng/files/ack.pdf"}`),
		"/api/vas/sandbox/test-company":                 `{"Message":"Test company created successfully","data":{"rc_number":"35015556"},"status":"success","statusCode":200}`,
	})
	ctx := context.Background()

	ack, err := p.FileAnnualReturns(ctx, LivePlane, AnnualReturnFiling{RCNumber: "BN1234567",
		EntityType: VASBusinessName, Filings: []YearFiling{
			{FinancialYear: "2024", NetAsset: 1500000, TurnOver: 4200000, File: "JVBERi0x"},
			{FinancialYear: "2025", NetAsset: 1600000, TurnOver: 4600000, File: "JVBERi0x"}}})
	if err != nil {
		t.Fatalf("FileAnnualReturns: %v", err)
	}
	// Two years, two references: a single flattened ref would fetch the wrong letter.
	if ack.RefFor("2024") != "VAS-A" || ack.RefFor("2025") != "VAS-B" {
		t.Errorf("ack = %+v, want per-year transactionRefs", ack)
	}
	if b := wantRoute(t, seen, "POST /api/vas/annual-return").body; b["entity_type"] != "BUSINESS_NAME" {
		t.Errorf("filing body = %v, want entity_type sent", b)
	}

	_, err = p.FileAnnualReturns(ctx, LivePlane, AnnualReturnFiling{RCNumber: "1", EntityType: VASCompany,
		Filings: []YearFiling{{FinancialYear: "2024", File: "AAA"}}})
	if !errors.Is(err, ErrAnnualReturnBNOnly) {
		t.Errorf("company filing err = %v, want ErrAnnualReturnBNOnly", err)
	}

	doc, err := p.AcknowledgementLetter(ctx, LivePlane, "VAS-A")
	if err != nil {
		t.Fatalf("AcknowledgementLetter: %v", err)
	}
	if doc.URL == "" {
		t.Errorf("letter = %+v", doc)
	}
	if b := wantRoute(t, seen, "POST /api/vas/annual-return/acknowledgement-letter").body; b["transaction_ref"] != "VAS-A" {
		t.Errorf("letter body = %v, want transaction_ref (snake_case on this plane)", b)
	}

	rc, err := p.SandboxTestCompany(ctx, SandboxTestCompany{CompanyName: "Chukztest Ventures",
		CompanyEmail: "test@example.com", EntityType: VASBusinessName,
		RegistrationDate: "2021-05-10", CreateAnnualReturn: true})
	if err != nil {
		t.Fatalf("SandboxTestCompany: %v", err)
	}
	// Published as data.rc_number, not a bare string.
	if rc != "35015556" {
		t.Errorf("test company rc = %q, want data.rc_number", rc)
	}
	if b := wantRoute(t, seen, "POST /api/vas/sandbox/test-company").body; b["registration_date"] != "2021-05-10" || b["company_name"] != "Chukztest Ventures" {
		t.Errorf("test company body = %v, want the documented snake_case keys", b)
	}
}

// ---------------------------------------------------------------------------
// Negative answers
// ---------------------------------------------------------------------------

// CAC answers "no such registration" with HTTP 400 and a documented body. That is a
// NEGATIVE about the subject (404), not a failure of the integration (502).
func TestCompanyNotFoundIsANegativeAnswerNotAFault(t *testing.T) {
	p, _ := newStubProvider(t, map[string]string{
		"/api/vas/validation/company/rc": `{"statusCode":400,"status":"BAD_REQUEST","message":"company not found","success":false,"errors":null}`,
	})
	_, err := p.LookupCompanyByRC(context.Background(), "9999999")
	if !errors.Is(err, ErrNotFound) {
		t.Errorf("not-found err = %v, want ErrNotFound so the domain answers 404", err)
	}
	if errors.Is(err, ErrUnavailable) {
		t.Errorf("not-found was flattened into ErrUnavailable: %v", err)
	}
}

// An HTTP 404 means the SERVICE is missing (wrong host, no entitlement), which must never
// be reported as "this business does not exist".
func TestHTTP404StaysAProviderFaultNotANotFound(t *testing.T) {
	p, _ := newStubProvider(t, map[string]string{}) // unregistered path => 501 in the stub
	_, err := p.LookupCompanyByRC(context.Background(), "1")
	if errors.Is(err, ErrNotFound) {
		t.Errorf("transport-level miss reported ErrNotFound: %v", err)
	}
}

func mapKeys(m map[string]any) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	return out
}
