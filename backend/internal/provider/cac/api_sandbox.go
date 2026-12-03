// The sandbox provider's share of the VAS surface.
//
// These answers are FABRICATED and every identifier is prefixed "SBX-" so a sandbox value
// can never be mistaken for a CAC one downstream (the same rule the legacy five methods
// follow). The point is not to emulate CAC's data — it is to let the registration
// workflow, the fee collection, the admin pricing rail and both clients be exercised
// offline and in CI. Config.AllowSandbox keeps this provider out of production entirely.
//
// Determinism contract, inherited from the legacy methods: output is a pure function of
// the inputs, so the same application replays the same way and no clock or randomness
// leaks into assertions. Where the real gateway would refuse, the sandbox refuses the
// SAME way (LP/LLP registration, entity-type validation, missing keys) so the domain's
// error mapping is exercised on both planes.
package cac

import (
	"context"
	"fmt"
	"strings"
	"time"
)

const sandboxHost = "https://sandbox.vas.cac.gov.ng"

// errSandbox builds the sandbox's local refusals. They are validation prose, not provider
// faults, so the domain renders them as 422 instead of 502 — the same way the HTTP
// provider reports a body the gateway rejected before it was sent.
func errSandbox(format string, args ...any) error {
	return fmt.Errorf("cac: "+format, args...)
}

// sbTitle capitalises the first letter of each word. CAC echoes registry names in upper
// case; the sandbox only needs a stable, human-readable shape, and strings.Title is
// deprecated.
func sbTitle(s string) string {
	w := strings.TrimSpace(s)
	if w == "" {
		return ""
	}
	out := []byte(strings.ToLower(w))
	for i := range out {
		if i == 0 || out[i-1] == ' ' {
			if out[i] >= 'a' && out[i] <= 'z' {
				out[i] -= 'a' - 'A'
			}
		}
	}
	return string(out)
}

// sbRef mints a stable, obviously-fake identifier from any seed.
func sbRef(kind, seed string) string {
	return fmt.Sprintf("SBX-%s-%s", kind, shortHash(seed))
}

// sbNumber mints a nine-digit CAC-shaped number (the digits are fake; the SHAPE is what
// the clients need to render).
func sbNumber(seed string) string {
	h := shortHash(seed)
	digits := make([]byte, 0, 9)
	for i := 0; i < len(h) && len(digits) < 9; i++ {
		c := h[i]
		if c >= '0' && c <= '9' {
			digits = append(digits, c)
		}
	}
	for len(digits) < 9 {
		digits = append(digits, byte('1'+(hashByte(seed+string(digits))%9)))
	}
	return string(digits)
}

// sbDoc returns a sandbox document URL.
func sbDoc(kind, seed string) Document {
	return Document{
		URL:      fmt.Sprintf("%s/documents/%s/%s.pdf", sandboxHost, kind, shortHash(seed)),
		FileName: fmt.Sprintf("SBX-%s-%s.pdf", strings.ToUpper(kind), shortHash(seed)),
		MimeType: "application/pdf",
	}
}

// sbEntity is the fabricated registry record for one RC.
func sbEntity(rc string, t VASEntityType) EntityRecord {
	rc = strings.TrimSpace(rc)
	name := "Sandbox Enterprises " + shortHash(rc)
	if t == "" {
		t = VASCompany
	}
	return EntityRecord{
		RCNumber:         rc,
		Name:             name,
		Type:             t.String(),
		Status:           "ACTIVE",
		Address:          "12 Sandbox Avenue, Ikeja, Lagos",
		RegistrationDate: "2020-01-15T00:00:00Z",
		LineOfBusiness:   []string{"GENERAL MERCHANDISE", "CONSULTANCY SERVICES"},
		Tin:              sbTIN(rc),
		Objectives:       []string{"TO CARRY ON THE BUSINESS OF GENERAL MERCHANDISE"},
	}
}

// sbTIN mints an 8-digit-plus-series TIN shape.
func sbTIN(seed string) string { return "S" + sbNumber("tin:"+seed) + "T" }

// sbMiss is the deterministic negative bucket: 1 in 5 seeds is "not found", so both
// branches of every read rail are reachable offline (mirrors VerifyEntity).
func sbMiss(seed string) bool { return hashByte("sandbox-miss:"+strings.TrimSpace(seed))%5 == 0 }

func (s *sandboxProvider) LookupCompanyByRC(ctx context.Context, rc string) (EntityRecord, error) {
	return s.sbLookup(rc, VASCompany)
}

func (s *sandboxProvider) LookupCompany(ctx context.Context, rc string, entityType VASEntityType) (EntityRecord, error) {
	if !entityType.Valid() {
		return EntityRecord{}, fmt.Errorf("cac: %w: %q", ErrBadEntityType, entityType)
	}
	return s.sbLookup(rc, entityType)
}

func (s *sandboxProvider) sbLookup(rc string, t VASEntityType) (EntityRecord, error) {
	if strings.TrimSpace(rc) == "" {
		return EntityRecord{}, fmt.Errorf("cac: %w: empty rc_number", ErrNotFound)
	}
	if sbMiss(rc) {
		return EntityRecord{}, fmt.Errorf("cac: %w: sandbox has no record for %s", ErrNotFound, rc)
	}
	return sbEntity(rc, t), nil
}

func (s *sandboxProvider) LookupCompanyByName(ctx context.Context, rc, entityName string) (EntityRecord, error) {
	rec, err := s.sbLookup(rc, VASCompany)
	if err != nil {
		return EntityRecord{}, err
	}
	if strings.TrimSpace(entityName) != "" && !strings.EqualFold(rec.Name, entityName) {
		// CAC answers "not found" when the name does not match the RC; so does the
		// sandbox, otherwise the mismatch branch would be unreachable offline.
		return EntityRecord{}, fmt.Errorf("cac: %w: sandbox name mismatch for %s", ErrNotFound, rc)
	}
	return rec, nil
}

func (s *sandboxProvider) LookupLineOfBusiness(ctx context.Context, rc string, entityType VASEntityType) ([]string, error) {
	rec, err := s.sbLookup(rc, entityType)
	if err != nil {
		return nil, err
	}
	return rec.LineOfBusiness, nil
}

func (s *sandboxProvider) LookupTin(ctx context.Context, rc string, entityType VASEntityType) (EntityRecord, error) {
	return s.sbLookup(rc, entityType)
}

func (s *sandboxProvider) LookupCompanyByTin(ctx context.Context, tin string) (EntityRecord, error) {
	return s.sbLookup(tin, VASCompany)
}

func (s *sandboxProvider) GenerateTin(ctx context.Context, req TinRequest) (string, error) {
	if strings.TrimSpace(req.RCNumber) == "" {
		return "", fmt.Errorf("cac: %w: empty rc_number", ErrNotFound)
	}
	return sbTIN(req.RCNumber), nil
}

func (s *sandboxProvider) SingleService(ctx context.Context, rc string, entityType VASEntityType) (SingleServiceRecord, error) {
	rec, err := s.sbLookup(rc, entityType)
	if err != nil {
		return SingleServiceRecord{}, err
	}
	return SingleServiceRecord{
		Entity:     rec,
		Affiliates: []PersonAffiliate{sbPerson(rc, 0), sbPerson(rc, 1)},
		Share:      s.VRCShareCapitalFor(rec.RCNumber),
		Shareholders: []ShareAllocation{
			{FirstName: "ADE", LastName: "BELLO", Type: "ORDINARY", SharesAllotted: 600000, Nationality: "NIGERIA"},
			{FirstName: "CHIOMA", LastName: "OBI", Type: "ORDINARY", SharesAllotted: 400000, Nationality: "NIGERIA"},
		},
	}, nil
}

func (s *sandboxProvider) StatusReport(ctx context.Context, rc string, entityType VASEntityType) (Document, error) {
	if _, err := s.sbLookup(rc, entityType); err != nil {
		return Document{}, err
	}
	return sbDoc("status-report", rc), nil
}

func (s *sandboxProvider) SearchCompanies(ctx context.Context, q CompanyQuery) ([]CompanyHit, error) {
	term := strings.TrimSpace(q.Name)
	if term == "" {
		term = strings.TrimSpace(q.Filter.RCNumber)
	}
	if term == "" {
		return nil, errSandbox("company search needs a name or an rc_number")
	}
	n := clampSandboxLimit(q.Limit)
	hits := make([]CompanyHit, 0, n)
	for i := 0; i < n; i++ {
		rc := sbNumber(fmt.Sprintf("company:%s:%d", term, i))
		hits = append(hits, CompanyHit{
			RCNumber:       rc,
			Name:           sbTitle(term) + " Ventures " + fmt.Sprintf("%02d", i+1),
			Type:           pOr(q.Filter.EntityType, VASCompany.String()),
			Email:          fmt.Sprintf("info%s@example.com", rc),
			Address:        fmt.Sprintf("%d Sandbox Close, Ikeja, Lagos", i+1),
			IncorporatedAt: fmt.Sprintf("201%d-04-0%d", i%10, i%9+1),
			Objectives:     []string{"TO CARRY ON THE BUSINESS OF GENERAL MERCHANDISE"},
		})
	}
	return hits, nil
}

func (s *sandboxProvider) SearchAffiliates(ctx context.Context, q AffiliateQuery) ([]AffiliateHit, error) {
	return s.sbAffiliateHits(q, false)
}

func (s *sandboxProvider) SearchAffiliateInEntity(ctx context.Context, q AffiliateQuery) ([]AffiliateHit, error) {
	return s.sbAffiliateHits(q, true)
}

func (s *sandboxProvider) sbAffiliateHits(q AffiliateQuery, withinEntity bool) ([]AffiliateHit, error) {
	// The real endpoints REQUIRE both names (phone is only a filter), and the sandbox
	// enforces the same rule so no client learns to rely on a phone-only search.
	if strings.TrimSpace(q.FirstName) == "" || strings.TrimSpace(q.LastName) == "" {
		return nil, fmt.Errorf("cac: affiliate search needs first_name and last_name — phone number is only a filter param")
	}
	if withinEntity && strings.TrimSpace(q.RCNumber) == "" {
		return nil, fmt.Errorf("cac: affiliate-in-entity search needs the rc_number of the entity")
	}
	n := clampSandboxLimit(q.Limit)
	seed := q.FirstName + "|" + q.LastName + "|" + q.RCNumber
	out := make([]AffiliateHit, 0, n)
	for i := 0; i < n; i++ {
		rc := sbNumber(fmt.Sprintf("aff:%s:%d", seed, i))
		out = append(out, AffiliateHit{
			FirstName:        strings.ToUpper(q.FirstName),
			LastName:         strings.ToUpper(q.LastName),
			OtherName:        q.OtherName,
			Phone:            q.Filter.Phone,
			EntityName:       fmt.Sprintf("SANDBOX HOLDINGS %s", rc[:4]),
			EntityNumber:     rc,
			EntityType:       VASCompany.String(),
			RegistrationDate: "2019-06-11",
			Address:          "7 Sandbox Road, Maitama, Abuja",
			EntityStatus:     "ACTIVE",
			AffiliationType:  []string{"DIRECTOR"},
			Nationality:      "NIGERIA",
			DateOfBirth:      "1980-0" + fmt.Sprintf("%d", i%9+1) + "-14",
		})
	}
	return out, nil
}

// clampSandboxLimit mirrors the provider-side cap so paging controls are testable.
func clampSandboxLimit(n int) int {
	switch {
	case n <= 0:
		return 3
	case n > 100:
		return 100
	default:
		return n
	}
}

func (s *sandboxProvider) VRCCompany(ctx context.Context, vrc string) (EntityRecord, error) {
	if strings.TrimSpace(vrc) == "" {
		return EntityRecord{}, ErrNeedsVRC
	}
	return sbEntity(sbNumber("vrc:"+vrc), VASCompany), nil
}

func (s *sandboxProvider) VRCAffiliates(ctx context.Context, vrc string) (AffiliateRoster, error) {
	rec, err := s.VRCCompany(ctx, vrc)
	if err != nil {
		return AffiliateRoster{}, err
	}
	return AffiliateRoster{
		RCNumber: rec.RCNumber, Name: rec.Name, Type: rec.Type, Address: rec.Address,
		RegistrationDate: rec.RegistrationDate, Status: rec.Status,
		Affiliates: []PersonAffiliate{sbPerson(vrc, 0), sbPerson(vrc, 1), sbPerson(vrc, 2)},
	}, nil
}

// sbPerson is one fabricated director/shareholder row.
func sbPerson(seed string, i int) PersonAffiliate {
	names := [][2]string{{"ADE", "BELLO"}, {"CHIOMA", "OBI"}, {"IBRAHIM", "MUSA"}, {"FOLAKE", "ADENIYI"}}
	p := names[i%len(names)]
	return PersonAffiliate{
		FirstName: p[0], Surname: p[1], LastName: p[1], OtherName: "ANAYI",
		Gender: []string{"MALE", "FEMALE"}[i%2], Phone: "080" + sbNumber(fmt.Sprintf("phone:%s:%d", seed, i))[:8],
		DOB: fmt.Sprintf("19%02d-03-14", 60+i*4), DateOfBirth: fmt.Sprintf("19%02d-03-14", 60+i*4),
		Nationality: "NIGERIA", Address: "12 Sandbox Avenue, Ikeja", City: "IKEJA", State: "LAGOS", LGA: "IKEJA",
		AffiliationType: []string{"DIRECTOR", "SHAREHOLDER"}, Type: "DIRECTOR",
		RCNumber: sbNumber("vrc:" + seed), Status: "ACTIVE",
	}
}

// VRCShareCapitalFor is the sandbox share block for one RC.
func (s *sandboxProvider) VRCShareCapitalFor(rc string) SharesCapital {
	cap := int64(1_000_000) * int64(1+int(hashByte("cap:"+rc))%50)
	return SharesCapital{
		RCNumber: rc, CompanyName: "SANDBOX HOLDINGS " + shortHash(rc),
		ShareCapitalNaira: cap, ShareCapitalWords: fmt.Sprintf("%d MILLION NAIRA", cap/1_000_000),
		IncorporatedOn: "2018-02-20", CompanyStatus: "LIVE",
	}
}

func (s *sandboxProvider) VRCShareCapital(ctx context.Context, vrc string) (SharesCapital, error) {
	rec, err := s.VRCCompany(ctx, vrc)
	if err != nil {
		return SharesCapital{}, err
	}
	return s.VRCShareCapitalFor(rec.RCNumber), nil
}

func (s *sandboxProvider) VRCShareDistribution(ctx context.Context, vrc string) (ShareDistribution, error) {
	rec, err := s.VRCCompany(ctx, vrc)
	if err != nil {
		return ShareDistribution{}, err
	}
	total := s.VRCShareCapitalFor(rec.RCNumber).ShareCapitalNaira
	return ShareDistribution{RCNumber: rec.RCNumber, CompanyName: rec.Name, Holders: []ShareAllocation{
		{FirstName: "ADE", LastName: "BELLO", Type: "ORDINARY", Nationality: "NIGERIA", SharesAllotted: total * 60 / 100, ShareType: "ORDINARY"},
		{FirstName: "CHIOMA", LastName: "OBI", Type: "ORDINARY", Nationality: "NIGERIA", SharesAllotted: total * 40 / 100, ShareType: "ORDINARY"},
	}}, nil
}

func (s *sandboxProvider) VRCCharges(ctx context.Context, vrc string) (ChargeRegister, error) {
	rec, err := s.VRCCompany(ctx, vrc)
	if err != nil {
		return ChargeRegister{}, err
	}
	// 2 in 3 sandbox entities carry no charge, so the "clean title" branch is reachable.
	if hashByte("charge:"+rec.RCNumber)%3 != 0 {
		return ChargeRegister{RCNumber: rec.RCNumber, CompanyName: rec.Name}, nil
	}
	return ChargeRegister{RCNumber: rec.RCNumber, CompanyName: rec.Name, Charges: []Charge{
		{Type: "LEGAL MORTAGE", AmountNaira: 25_000_000, AmountWords: "TWENTY FIVE MILLION NAIRA",
			Asset: "LAND AND BUILDINGS AT PLOT 22, CENTRAL BUSINESS DISTRICT, ABUJA", HoldingBank: "SANDBOX BANK PLC"},
	}}, nil
}

func (s *sandboxProvider) VRCWindingUp(ctx context.Context, vrc string) (WindingUp, error) {
	rec, err := s.VRCCompany(ctx, vrc)
	if err != nil {
		return WindingUp{}, err
	}
	// Most sandbox entities are healthy; one in four shows a creditors' voluntary winding
	// so the risk branch renders.
	if hashByte("wind:"+rec.RCNumber)%4 != 0 {
		return WindingUp{RCNumber: rec.RCNumber, CompanyName: rec.Name}, nil
	}
	return WindingUp{RCNumber: rec.RCNumber, CompanyName: rec.Name,
		Type: "CREDATORS VOLUNTARY", Stage: "FINAL MEETING",
		Publications: []Publication{{Type: "GAZETTE", Name: "PARTAL NOTICE", Date: "2023-11-17", Page: 214}}}, nil
}

func (s *sandboxProvider) VRCCertificate(ctx context.Context, vrc string) (Document, error) {
	if strings.TrimSpace(vrc) == "" {
		return Document{}, ErrNeedsVRC
	}
	return sbDoc("certificate", vrc), nil
}

func (s *sandboxProvider) VRCStatusReport(ctx context.Context, vrc string) (Document, error) {
	if strings.TrimSpace(vrc) == "" {
		return Document{}, ErrNeedsVRC
	}
	return sbDoc("secure-status-report", vrc), nil
}

// ---------------------------------------------------------------------------
// Business name registration
// ---------------------------------------------------------------------------

func (s *sandboxProvider) BNCompliance(ctx context.Context, proposedName, lineOfBusiness string, advance bool) (BNCompliance, error) {
	name := strings.ToLower(strings.TrimSpace(proposedName))
	if name == "" || strings.TrimSpace(lineOfBusiness) == "" {
		return BNCompliance{}, fmt.Errorf("cac: compliance check needs both a proposed name and a line of business")
	}
	base := BNCompliance{InnerStatusCode: "00", Detail: BNComplianceDetail{
		ProposedName: proposedName, MostSimilarName: sbTitle(name) + " Global", SimilarityScorePct: int(hashByte(name)) % 60,
		ComplianceScorePct: 92, SuggestedNames: []string{proposedName + " Ventures", proposedName + " Global", proposedName + " NG"},
		SimilarNames: []string{sbTitle(name) + " Enterprises"}, Success: true,
	}}
	for _, restricted := range []string{"federal", "national", "government", "cbn", "central bank"} {
		if strings.Contains(name, restricted) {
			base.InnerMessage = "RENAME_REQUIRED"
			base.Detail.RecommendedActions = []RecommendedAction{{
				Message:  "The proposed name contains a restricted term: " + restricted,
				Keywords: []string{restricted}}}
			return base, nil
		}
	}
	if hashByte(name)%4 == 0 {
		base.InnerMessage = "RENAME_REQUIRED"
		base.Detail.RecommendedActions = []RecommendedAction{{Message: "A similar name already exists — vary the proposed name"}}
		return base, nil
	}
	base.InnerMessage = "PROCEED_TO_FILING"
	base.Succeeded = true
	base.Proceed = true
	return base, nil
}

func (s *sandboxProvider) BNValidate(ctx context.Context, app BNApplication) (map[string][]string, error) {
	return sbProblems(app), nil
}

// sbProblems is the shared BN field check: it reports the same missing fields the real
// pre-validation does, so the forms are fixed against the sandbox before credentials
// exist.
func sbProblems(app BNApplication) map[string][]string {
	problems := map[string][]string{}
	require := func(field, val string) {
		if strings.TrimSpace(val) == "" {
			problems[field] = append(problems[field], "this field is required")
		}
	}
	require("proposedOption1", app.ProposedName)
	require("lineOfBusiness", app.LineOfBusiness)
	require("businessCommencementDate", app.BusinessCommencementDate)
	p := app.Proprietor
	require("proprietorFirstname", p.Firstname)
	require("proprietorSurname", p.Surname)
	require("proprietorEmail", p.Email)
	require("proprietorPhonenumber", p.Phone)
	require("proprietorState", p.State)
	require("proprietorLga", p.LGA)
	require("proprietorDob", p.DOB)
	if g := strings.ToUpper(strings.TrimSpace(p.Gender)); g != "MALE" && g != "FEMALE" {
		problems["proprietorGender"] = append(problems["proprietorGender"], "gender must be MALE or FEMALE")
	}
	require("passport", p.Passport)
	require("signature", p.Signature)
	require("meansOfId", p.MeansOfID)
	if len(problems) == 0 {
		return map[string][]string{}
	}
	return problems
}

func (s *sandboxProvider) BNRegister(ctx context.Context, app BNApplication) (BNAck, error) {
	if strings.TrimSpace(app.ProposedName) == "" {
		return BNAck{}, fmt.Errorf("cac: business name registration needs a proposed name")
	}
	if len(sbProblems(app)) > 0 {
		return BNAck{}, fmt.Errorf("cac: business name submission rejected — complete the required proprietor fields first")
	}
	return BNAck{Message: "Application received", TransactionRef: sbRef("BN", app.ProposedName+app.Proprietor.Email),
		StatusURL: sandboxHost + "/api/vas/portal/user/status"}, nil
}

func (s *sandboxProvider) BNAddPartner(ctx context.Context, app BNApplication) (BNPartnerAck, error) {
	ref := strings.TrimSpace(app.TransactionRef)
	if ref == "" {
		return BNPartnerAck{}, fmt.Errorf("cac: adding a partner needs the application's transactionRef")
	}
	if app.Proprietor.Surname == "" || app.Proprietor.Firstname == "" {
		return BNPartnerAck{}, fmt.Errorf("cac: partner needs a surname and firstname")
	}
	return BNPartnerAck{TransactionRef: ref, ProprietorCount: 1 + int(hashByte(ref)%3),
		ProprietorID: sbRef("PTR", ref+app.Proprietor.Email)}, nil
}

func (s *sandboxProvider) BNUpdate(ctx context.Context, transactionRef string, updates map[string]string) error {
	if _, err := refPath(transactionRef); err != nil {
		return err
	}
	if len(updates) == 0 {
		return fmt.Errorf("cac: application update needs at least one field to change")
	}
	return nil
}

func (s *sandboxProvider) BNStatus(ctx context.Context, transactionRef string) (BNStatus, error) {
	ref, err := refPath(transactionRef)
	if err != nil {
		return BNStatus{}, err
	}
	st := BNStatus{TransactionRef: ref, Raw: "PENDING"}
	switch hashByte("bn-status:"+ref) % 4 {
	case 0:
		st.Raw = "QUERIED"
		st.Queries = []CACQuery{{Reason: "proprietorServiceAddress", Comment: "address does not match the means of identification"}}
	case 1, 2:
		st.Raw = "APPROVED"
		st.RCNumber = "BN" + sbNumber(ref)
		st.EntityType = "BUSINESS_NAME"
		st.Tin = sbTIN(ref)
		st.RegistrationDate = "2026-01-04T09:12:33"
		fallthrough
	default:
		st.EntityName = "SANDBOX VENTURES"
		st.Partners = []PersonAffiliate{sbPerson(ref, 0)}
	}
	return st, nil
}

func (s *sandboxProvider) BNCertificate(ctx context.Context, rcNumber, transactionRef string) (Document, error) {
	if strings.TrimSpace(rcNumber) == "" {
		return Document{}, fmt.Errorf("cac: certificate download needs the rcNumber CAC assigned on approval")
	}
	if _, err := refPath(transactionRef); err != nil {
		return Document{}, err
	}
	return sbDoc("bn-certificate", rcNumber+transactionRef), nil
}

func (s *sandboxProvider) BNStatusReport(ctx context.Context, rcNumber, transactionRef string) (Document, error) {
	if strings.TrimSpace(rcNumber) == "" {
		return Document{}, fmt.Errorf("cac: status report download needs the rcNumber CAC assigned on approval")
	}
	return sbDoc("bn-status-report", rcNumber+transactionRef), nil
}

// ---------------------------------------------------------------------------
// LLC registration
// ---------------------------------------------------------------------------

func (s *sandboxProvider) ReserveLLCName(ctx context.Context, proposedName string, t CompanyType) (NameReservation, error) {
	if strings.TrimSpace(proposedName) == "" {
		return NameReservation{}, fmt.Errorf("cac: name reservation needs a proposed name")
	}
	if !t.Valid() {
		if isPartnershipType(string(t)) {
			return NameReservation{}, fmt.Errorf("cac: %w (asked for %q)", ErrLPRegistrationUnsupported, t)
		}
		return NameReservation{}, fmt.Errorf("cac: unknown company type %q", t)
	}
	code := sbRef("RSV", proposedName+string(t))
	return NameReservation{ReservationCode: code, NextStepURL: sandboxHost + llcPrefix + "/company",
		CreatedDate: time.Now().UTC().Format(time.RFC3339),
		ExpiryDate:  time.Now().UTC().Add(60 * 24 * time.Hour).Format(time.RFC3339)}, nil
}

func (s *sandboxProvider) GenerateObjects(ctx context.Context, count int, natureOfBusiness []string) (GeneratedObjects, error) {
	if err := checkObjectCount(count); err != nil {
		return GeneratedObjects{}, err
	}
	if len(natureOfBusiness) == 0 {
		return GeneratedObjects{}, fmt.Errorf("cac: generating objects needs at least one nature-of-business value")
	}
	// The capacity hint is the reason checkObjectCount exists: without the ceiling, count is a
	// client-sized allocation on a request that costs nothing to send.
	objects := make([]string, 0, count)
	for i := 0; i < count; i++ {
		objects = append(objects, fmt.Sprintf("TO CARRY ON THE BUSINESS OF %s, ITEM %d OF %d.",
			strings.ToUpper(natureOfBusiness[i%len(natureOfBusiness)]), i+1, count))
	}
	return GeneratedObjects{ObjectsOfMem: objects, MinimumShareCapital: 1_000_000,
		MinimumCapitalWords: "One Million Naira"}, nil
}

func (s *sandboxProvider) AnalyseObjects(ctx context.Context, objects []string, principalActivity string) (ObjectAnalysis, error) {
	if len(objects) == 0 {
		return ObjectAnalysis{}, fmt.Errorf("cac: object analysis needs at least one object")
	}
	var out ObjectAnalysis
	out.ShareInfo.Data = MinimumCapital{MinimumShareCapital: 1_000_000,
		InWords: "One Million Naira",
		Message: "Based on your current objects your minimum share capital should be one million naira"}
	for i, o := range objects {
		l := strings.ToLower(o)
		row := ShareAnalysisRow{CompanyType: "general", ShareCapital: 1_000_000, InWords: "one million"}
		out.CompanyTypes = append(out.CompanyTypes, row)
		switch {
		case strings.Contains(l, "bank"), strings.Contains(l, "finance"):
			out.Constraints.Restricted = append(out.Constraints.Restricted, ObjectConstraint{Object: o,
				Info:     "Object is categorized as 'Banking and financial Institution', and requires approval in principle from the CBN",
				Keywords: []string{"bank"}})
		case strings.Contains(l, "drug"), strings.Contains(l, "prize draw"):
			out.Constraints.Prohibited = append(out.Constraints.Prohibited, ObjectConstraint{Object: o,
				Info: "Object implies transactions relating to items on the negative list", Keywords: []string{"drugs"}})
		}
		if i == len(objects)-1 && strings.TrimSpace(principalActivity) == "" {
			out.ShareInfo.Outlier = ObjectMismatch{Message: "principal business activity was not supplied", Objects: []string{o}}
		}
	}
	return out, nil
}

func (s *sandboxProvider) NatureOfBusinessCategories(ctx context.Context) ([]BusinessCategory, error) {
	names := []string{"AGRICULTURE FORESTRY & FISHING", "MANUFACTURING", "CONSTRUCTION",
		"INFORMATION AND COMMUNICATION", "FINANCIAL AND INSURANCE ACTIVITIES", "EDUCATION",
		"HUMAN HEALTH AND SOCIAL WORK ACTIVITIES", "ART, ENTERTAINMENT AND RECREATION"}
	out := make([]BusinessCategory, 0, len(names))
	for i, n := range names {
		out = append(out, BusinessCategory{ID: fmt.Sprintf("SBXC%02d", i+1), Name: n})
	}
	return out, nil
}

func (s *sandboxProvider) NatureOfBusiness(ctx context.Context, categoryID string) ([]string, error) {
	id, err := refPath(categoryID)
	if err != nil {
		return nil, fmt.Errorf("cac: nature-of-business category: %w", err)
	}
	return []string{
		"GENERAL MERCHANDISE", "CROP AND ANIMAL PRODUCTION", "SOFTWARE DEVELOPMENT",
		"CONSULTANCY SERVICES", "REAL ESTATE MANAGEMENT — " + id,
	}, nil
}

func (s *sandboxProvider) RegisterCompany(ctx context.Context, c CompanyRegistration) (CompanyAck, error) {
	if strings.TrimSpace(c.ReservationCode) == "" {
		return CompanyAck{}, fmt.Errorf("cac: register company needs the reservationCode from ReserveLLCName")
	}
	if c.CompanyType != "" && !c.CompanyType.Valid() {
		return CompanyAck{}, fmt.Errorf("cac: unknown company type %q", c.CompanyType)
	}
	if len(c.ObjectsOfMem) == 0 {
		return CompanyAck{}, fmt.Errorf("cac: register company needs objectsOfMem")
	}
	if strings.TrimSpace(c.CompanyEmail) == "" || strings.TrimSpace(c.PhoneNumber) == "" {
		return CompanyAck{}, fmt.Errorf("cac: register company needs companyEmail and phoneNumber")
	}
	return CompanyAck{TransactionRef: sbRef("LLC", c.ReservationCode+c.CompanyEmail),
		NextStepURL: sandboxHost + llcPrefix + "/shares"}, nil
}

func (s *sandboxProvider) UpdateCompany(ctx context.Context, c CompanyRegistration) error {
	if strings.TrimSpace(c.TransactionRef) == "" {
		return fmt.Errorf("cac: update company needs a transactionRef")
	}
	if len(c.ObjectsOfMem) > 0 || c.ReservationCode != "" {
		return fmt.Errorf("cac: reservationCode and objectsOfMem cannot be re-sent as an update patch")
	}
	return nil
}

func (s *sandboxProvider) GetCompany(ctx context.Context, transactionRef string) (CompanyDraft, error) {
	ref, err := refPath(transactionRef)
	if err != nil {
		return CompanyDraft{}, fmt.Errorf("cac: get company: %w", err)
	}
	d := CompanyDraft{TransactionRef: ref, ProposedName: "SANDBOX HOLDINGS " + shortHash(ref),
		ReservationCode: sbRef("RSV", ref), CompanyType: string(CompanyPrivateLimitedByShares),
		NatureOfBusinessCategory: "INFORMATION AND COMMUNICATION", NatureOfBusiness: "SOFTWARE DEVELOPMENT",
		PrincipalActivity: "Software development and consultancy",
		CompanyEmail:      "info" + shortHash(ref)[:5] + "@example.com", PhoneNumber: "08012345678",
		ObjectsOfMem:       []string{"TO CARRY ON THE BUSINESS OF SOFTWARE DEVELOPMENT"},
		RegistrationStatus: "NOT_SUBMITTED",
		CompanyAddresses: []DraftAddress{{Country: "Nigeria", State: "Lagos", LGA: "Ikeja", City: "Ikeja",
			Street: "12 Sandbox Avenue", Type: "REGISTERED_ADDRESS"}}}
	if hashByte("llc-submitted:"+ref) == 0 {
		d.RegistrationStatus = "SUBMITTED"
	}
	if d.RegistrationStatus != "NOT_SUBMITTED" {
		d.RCNumber = "RC" + sbNumber(ref)
		d.EntityType = VASCompany.String()
		d.Tin = sbTIN(ref)
	}
	return d, nil
}

func (s *sandboxProvider) RegisterShares(ctx context.Context, in ShareCapitalInput) (SharesAck, error) {
	if strings.TrimSpace(in.TransactionRef) == "" {
		return SharesAck{}, fmt.Errorf("cac: register shares needs the company's transactionRef")
	}
	if in.OrdinaryIssuedShare <= 0 || in.PricePerShare <= 0 {
		return SharesAck{}, fmt.Errorf("cac: register shares needs a positive ordinaryIssuedShare and pricePerShare")
	}
	return sbSharesAck(in.TransactionRef, in), nil
}

func (s *sandboxProvider) UpdateShares(ctx context.Context, in ShareCapitalInput) (SharesAck, error) {
	if strings.TrimSpace(in.TransactionRef) == "" {
		return SharesAck{}, fmt.Errorf("cac: update shares needs a transactionRef")
	}
	if (in.OrdinaryIssuedShare != 0 || in.PreferenceIssuedShare != 0) && in.PricePerShare <= 0 {
		return SharesAck{}, fmt.Errorf("cac: update shares: pricePerShare must accompany a change to the share counts")
	}
	return sbSharesAck(in.TransactionRef, in), nil
}

// sbSharesAck builds the echo CAC returns for a share block.
func sbSharesAck(ref string, in ShareCapitalInput) SharesAck {
	capital := in.OrdinaryIssuedShare + in.PreferenceIssuedShare
	return SharesAck{TransactionRef: ref, ShareCapital: capital,
		ShareCapitalWords: wordsNaira(capital), NextStepURL: sandboxHost + llcPrefix + "/affiliates",
		Ordinary:   ShareClass{IssuedShare: float64(in.OrdinaryIssuedShare), IssuedShareText: wordsNaira(in.OrdinaryIssuedShare), PricePerShare: in.PricePerShare, ShareDivision: float64(in.OrdinaryIssuedShare)},
		Preference: ShareClass{IssuedShare: float64(in.PreferenceIssuedShare), PricePerShare: in.PricePerShare}}
}

// wordsNaira is a stand-in for CAC's spelled-out amounts (enough for a UI to show the
// field exists without claiming CAC's phrasing).
func wordsNaira(n int64) string {
	if n >= 1_000_000 && n%1_000_000 == 0 {
		return fmt.Sprintf("%d Million Naira, Zero Kobo", n/1_000_000)
	}
	return fmt.Sprintf("%d Naira, Zero Kobo", n)
}

func (s *sandboxProvider) GetShares(ctx context.Context, transactionRef string) (SharesSnapshot, error) {
	ref, err := refPath(transactionRef)
	if err != nil {
		return SharesSnapshot{}, fmt.Errorf("cac: get shares: %w", err)
	}
	ordinary := int64(1_000_000 + int(hashByte(ref))%9*1_000_000)
	return SharesSnapshot{OrdinaryIssuedShare: ordinary, OrdinaryShareDivision: float64(ordinary),
		ShareCapital: ordinary, ShareCapitalWords: wordsNaira(ordinary), OrdinaryIssuedWords: wordsNaira(ordinary),
		PreferenceIssuedShare: 0, PreferenceIssuedWords: wordsNaira(0), PricePerShare: 1}, nil
}

func (s *sandboxProvider) RegisterIndividual(ctx context.Context, transactionRef string, a IndividualAffiliate) (AffiliateAck, error) {
	if strings.TrimSpace(transactionRef) == "" {
		return AffiliateAck{}, fmt.Errorf("cac: adding an affiliate needs the company's transactionRef")
	}
	if a.Surname == "" || a.Firstname == "" {
		return AffiliateAck{}, fmt.Errorf("cac: an individual affiliate needs surname and firstname")
	}
	if len(a.AffiliateType) == 0 {
		return AffiliateAck{}, fmt.Errorf("cac: an affiliate needs at least one affiliateType")
	}
	if a.Signature == "" {
		return AffiliateAck{}, fmt.Errorf("cac: an affiliate needs a base64 signature")
	}
	if a.MeansOfID == nil || a.MeansOfID.IDNumber == "" {
		return AffiliateAck{}, fmt.Errorf("cac: an affiliate needs meansOfId (idType and idNumber)")
	}
	return AffiliateAck{AffiliateKey: sbRef("IND", transactionRef+a.Email+a.Surname),
		NextStepURL: sandboxHost + llcPrefix + "/register"}, nil
}

func (s *sandboxProvider) RegisterCorporate(ctx context.Context, transactionRef string, a CorporateAffiliate) (AffiliateAck, error) {
	if strings.TrimSpace(transactionRef) == "" {
		return AffiliateAck{}, fmt.Errorf("cac: adding an affiliate needs the company's transactionRef")
	}
	if !a.IsForeign && strings.TrimSpace(a.RCNumber) == "" {
		return AffiliateAck{}, fmt.Errorf("cac: a Nigerian corporate affiliate needs its rcNumber")
	}
	if strings.TrimSpace(a.CompanyName) == "" {
		return AffiliateAck{}, fmt.Errorf("cac: a corporate affiliate needs a companyName")
	}
	return AffiliateAck{AffiliateKey: sbRef("COR", transactionRef+a.CompanyName),
		NextStepURL: sandboxHost + llcPrefix + "/register"}, nil
}

func (s *sandboxProvider) ListAffiliates(ctx context.Context, transactionRef string) ([]AffiliateRow, error) {
	ref, err := refPath(transactionRef)
	if err != nil {
		return nil, fmt.Errorf("cac: get affiliates: %w", err)
	}
	n := 1 + int(hashByte(ref))%2
	rows := make([]AffiliateRow, 0, n)
	for i := 0; i < n; i++ {
		p := sbPerson(ref, i)
		rows = append(rows, AffiliateRow{KeyID: sbRef("IND", fmt.Sprintf("%s:%d", ref, i)),
			AffiliateDataType: "INDIVIDUAL", AffiliateType: []string{"DIRECTOR", "SHAREHOLDER"},
			IsShareholder: true, Surname: p.Surname, FirstName: p.FirstName, OtherName: p.OtherName,
			Occupation: "Software Engineer", Nationality: "Nigerian", DOB: p.DOB, Gender: p.Gender,
			Email:       fmt.Sprintf("%s.%s@example.com", strings.ToLower(p.FirstName), strings.ToLower(p.Surname)),
			PhoneNumber: p.Phone, MeansOfIDType: "NIN", MeansOfIDNumber: sbNumber("nin:" + ref),
			Signature:        sandboxHost + "/documents/signature/" + shortHash(ref),
			AllottedOrdinary: float64(400_000 + i*100_000)})
	}
	return rows, nil
}

func (s *sandboxProvider) UpdateAffiliate(ctx context.Context, a AffiliatePatch) error {
	if strings.TrimSpace(a.TransactionRef) == "" || strings.TrimSpace(a.AffiliateKey) == "" {
		return fmt.Errorf("cac: update affiliate needs both transactionRef and affiliateKey")
	}
	return nil
}

func (s *sandboxProvider) DeleteAffiliate(ctx context.Context, transactionRef, affiliateKey string) (AffiliateAck, error) {
	if strings.TrimSpace(transactionRef) == "" || strings.TrimSpace(affiliateKey) == "" {
		return AffiliateAck{}, fmt.Errorf("cac: delete affiliate needs both transactionRef and affiliateKey")
	}
	return AffiliateAck{AffiliateKey: affiliateKey}, nil
}

func (s *sandboxProvider) RegisterPSC(ctx context.Context, p PSC) (AffiliateAck, error) {
	if strings.TrimSpace(p.TransactionRef) == "" {
		return AffiliateAck{}, fmt.Errorf("cac: registering a PSC needs the company's transactionRef")
	}
	if err := checkPSCConsistency(p); err != nil {
		return AffiliateAck{}, err
	}
	return AffiliateAck{AffiliateKey: sbRef("PSC", p.TransactionRef+p.AffiliateKey+p.Email),
		NextStepURL: sandboxHost + llcPrefix + "/register"}, nil
}

func (s *sandboxProvider) UpdatePSC(ctx context.Context, p PSC) error {
	if strings.TrimSpace(p.TransactionRef) == "" || strings.TrimSpace(p.AffiliateKey) == "" {
		return fmt.Errorf("cac: update psc needs both transactionRef and the PSC's affiliateKey")
	}
	return checkPSCConsistency(p)
}

func (s *sandboxProvider) ListPSCs(ctx context.Context, transactionRef string) ([]PSCRow, error) {
	ref, err := refPath(transactionRef)
	if err != nil {
		return nil, fmt.Errorf("cac: get psc: %w", err)
	}
	p := sbPerson(ref, 0)
	return []PSCRow{{KeyID: sbRef("PSC", ref), AffiliateType: []string{"PSC"},
		Surname: p.Surname, FirstName: p.FirstName, Occupation: "Software Engineer", Nationality: "Nigeria",
		DOB: p.DOB, Gender: p.Gender, Email: "psc" + shortHash(ref)[:4] + "@example.com", PhoneNumber: p.Phone,
		MeansOfIDType: "NIN", MeansOfIDNumber: sbNumber("psc-nin:" + ref),
		OwnsDirectShares: true, DirectSharePercent: "100",
		DirectLegalOwners: map[string]string{sbRef("IND", ref): "100"},
		IsPEP:             false, IsPSCAffiliated: false}}, nil
}

func (s *sandboxProvider) DeletePSC(ctx context.Context, transactionRef, pscKey string) error {
	if strings.TrimSpace(transactionRef) == "" || strings.TrimSpace(pscKey) == "" {
		return fmt.Errorf("cac: delete psc needs both transactionRef and pscKey")
	}
	return nil
}

func (s *sandboxProvider) GenerateRRR(ctx context.Context, transactionRef, phoneNumber string) (StampDuty, error) {
	if strings.TrimSpace(transactionRef) == "" || strings.TrimSpace(phoneNumber) == "" {
		return StampDuty{}, fmt.Errorf("cac: stamp duty needs both the transactionRef and the payer's phoneNumber")
	}
	// Mirrors the documented 400 on an application that is not approved yet, for refs in
	// the "not ready" bucket, so the retry path is reachable offline.
	if hashByte("rrr:"+transactionRef)%4 == 0 {
		return StampDuty{}, fmt.Errorf("%w: stamp duty (sandbox: application not yet approved for stamp duty payment)", ErrNotReady)
	}
	rrr := sbNumber("rrr:" + transactionRef)[:12]
	return StampDuty{RRR: rrr, TransactionRef: transactionRef,
		PaymentURL: fmt.Sprintf("%s/stamp-duty?rrr=%s&transactionRef=%s", sandboxHost, rrr, transactionRef)}, nil
}

func (s *sandboxProvider) VerifyRRR(ctx context.Context, transactionRef, rrr string) (RRRVerification, error) {
	if strings.TrimSpace(transactionRef) == "" || strings.TrimSpace(rrr) == "" {
		return RRRVerification{}, fmt.Errorf("cac: stamp duty verification needs both transactionRef and rrr")
	}
	return RRRVerification{MerchantID: sbNumber("merchant:" + transactionRef)[:7], RRR: rrr}, nil
}

func (s *sandboxProvider) SubmitLLCRegistration(ctx context.Context, transactionRef string, priority bool) (LLCSubmission, error) {
	ref, err := refPath(transactionRef)
	if err != nil {
		return LLCSubmission{}, fmt.Errorf("cac: submit registration: %w", err)
	}
	company, err := s.GetCompany(ctx, ref)
	if err != nil {
		return LLCSubmission{}, err
	}
	shares, err := s.GetShares(ctx, ref)
	if err != nil {
		return LLCSubmission{}, err
	}
	affiliates, err := s.ListAffiliates(ctx, ref)
	if err != nil {
		return LLCSubmission{}, err
	}
	if len(affiliates) == 0 {
		return LLCSubmission{}, fmt.Errorf("cac: submission refused — the application has no affiliates")
	}
	// CAC requires the allotments to sum to the share capital; enforce it here so the
	// query branch is exercised before credentials exist.
	var allotted float64
	for _, a := range affiliates {
		allotted += a.AllottedOrdinary + a.AllottedPreference
	}
	if int64(allotted+0.5) != shares.ShareCapital {
		return LLCSubmission{}, fmt.Errorf("cac: submission refused — allotted shares %d do not equal the share capital %d", int64(allotted+0.5), shares.ShareCapital)
	}
	sub := LLCSubmission{ID: sbRef("SUB", ref), Registration: SubmissionRecord{
		TransactionRef: ref, ProposedName: company.ProposedName, ReservationCode: company.ReservationCode,
		NatureOfBusinessCategory: company.NatureOfBusinessCategory, NatureOfBusiness: company.NatureOfBusiness,
		PrincipalActivity: company.PrincipalActivity, CompanyEmail: company.CompanyEmail,
		PhoneNumber: company.PhoneNumber, ObjectsOfMem: company.ObjectsOfMem,
		RequestID: fmt.Sprintf("SBXREQ_%s", shortHash(ref)), CompanyType: string(company.CompanyType),
		Address: company.CompanyAddresses},
		Shares: SubmissionShares{OrdinaryIssuedShare: float64(shares.OrdinaryIssuedShare),
			OrdinaryShareDivision: shares.OrdinaryShareDivision, PricePerShare: shares.PricePerShare,
			ShareCapital: float64(shares.ShareCapital), ShareCapitalWords: shares.ShareCapitalWords,
			OrdinaryWords: shares.OrdinaryIssuedWords, RequestID: "SBXSHR_" + shortHash(ref)},
		Affiliates: affiliates}
	if priority {
		sub.Registration.CompanyType = string(company.CompanyType)
	}
	return sub, nil
}

func (s *sandboxProvider) ResubmitLLCRegistration(ctx context.Context, transactionRef string) (LLCSubmission, error) {
	return s.SubmitLLCRegistration(ctx, transactionRef, false)
}

func (s *sandboxProvider) LLCStatus(ctx context.Context, transactionRef string) (LLCStatus, error) {
	ref, err := refPath(transactionRef)
	if err != nil {
		return LLCStatus{}, fmt.Errorf("cac: status check: %w", err)
	}
	st := LLCStatus{TransactionRef: ref, Raw: "PENDING"}
	switch hashByte("llc-status:"+ref) % 4 {
	case 0:
		st.Raw = "QUERIED"
		st.Queries = []CACQuery{{Reason: "companyType", Comment: "the selected type does not match the objects"}}
	case 1, 2:
		st.Raw = "APPROVED"
		st.Entity = sbEntity(sbNumber("vrc:"+ref), VASCompany)
	default:
		st.Entity = EntityRecord{Name: "SANDBOX HOLDINGS " + shortHash(ref)}
	}
	return st, nil
}

func (s *sandboxProvider) LLCCertificate(ctx context.Context, transactionRef string) (Document, error) {
	if _, err := refPath(transactionRef); err != nil {
		return Document{}, fmt.Errorf("cac: certificate download: %w", err)
	}
	return sbDoc("llc-certificate", transactionRef), nil
}

func (s *sandboxProvider) LLCMemart(ctx context.Context, transactionRef string) (Document, error) {
	if _, err := refPath(transactionRef); err != nil {
		return Document{}, fmt.Errorf("cac: memart download: %w", err)
	}
	return sbDoc("llc-memart", transactionRef), nil
}

func (s *sandboxProvider) LLCStatusReport(ctx context.Context, transactionRef string) (Document, error) {
	if _, err := refPath(transactionRef); err != nil {
		return Document{}, fmt.Errorf("cac: status report download: %w", err)
	}
	return sbDoc("llc-status-report", transactionRef), nil
}

func (s *sandboxProvider) LLCReceipt(ctx context.Context, transactionRef string) (LLCReceipt, error) {
	ref, err := refPath(transactionRef)
	if err != nil {
		return LLCReceipt{}, fmt.Errorf("cac: get receipt: %w", err)
	}
	application := int64(19_800)
	others := []int64{25_000, 25_000}
	lines := make([]ReceiptLineItem, 0, len(others)+1)
	lines = append(lines, ReceiptLineItem{PaymentReference: sbNumber("pay:" + ref)[:21],
		Amount: fmt.Sprint(application), TransactionType: "DEBIT", Date: "04-08-2026: 11:06:23"})
	for i, o := range others {
		lines = append(lines, ReceiptLineItem{PaymentReference: sbNumber(fmt.Sprintf("pay:%s:%d", ref, i))[:21],
			Amount: fmt.Sprint(o), TransactionType: "DEBIT", Date: fmt.Sprintf("0%d-08-2026: 09:01:0%d", i+1, i)})
	}
	total := application
	for _, o := range others {
		total += o
	}
	return LLCReceipt{Status: "approved", TotalDebits: fmt.Sprint(total), TotalCredits: "0",
		ApplicationCharge: fmt.Sprint(application), Transactions: lines}, nil
}

// ---------------------------------------------------------------------------
// Annual returns
// ---------------------------------------------------------------------------

func (s *sandboxProvider) OutstandingReturnYears(ctx context.Context, rc string, entityType VASEntityType) (OutstandingReturns, error) {
	if _, err := s.sbLookup(rc, entityType); err != nil {
		return OutstandingReturns{}, err
	}
	base := 2020 + int(hashByte(rc))%3
	n := 1 + int(hashByte("years:"+rc))%4
	out := OutstandingReturns{CanProceed: n <= 2}
	for i := 0; i < n; i++ {
		out.ToBeFiled = append(out.ToBeFiled, base+i)
	}
	for i := 0; i < 3; i++ {
		out.FilledYears = append(out.FilledYears, base-1-i)
	}
	return out, nil
}

func (s *sandboxProvider) FilingYears(ctx context.Context, plane Plane, rc string, entityType VASEntityType) (FilingYears, error) {
	if strings.TrimSpace(rc) == "" {
		return FilingYears{}, fmt.Errorf("cac: %w: empty rc_number", ErrNotFound)
	}
	if !entityType.Valid() {
		return FilingYears{}, fmt.Errorf("cac: %w: %q", ErrBadEntityType, entityType)
	}
	base := 2020 + int(hashByte(rc))%3
	n := 1 + int(hashByte("years:"+rc))%4
	out := FilingYears{RCNumber: rc, EntityType: entityType.String(), CostOfFilingNaira: int64(n) * 8100}
	for i := 0; i < n; i++ {
		out.Years = append(out.Years, fmt.Sprint(base+i))
	}
	return out, nil
}

func (s *sandboxProvider) FileAnnualReturns(ctx context.Context, plane Plane, req AnnualReturnFiling) (FilingAck, error) {
	rc := strings.TrimSpace(req.RCNumber)
	if rc == "" {
		return FilingAck{}, fmt.Errorf("cac: filing an annual return needs the rc_number")
	}
	if len(req.Filings) == 0 {
		return FilingAck{}, fmt.Errorf("cac: filing an annual return needs at least one filing_data entry")
	}
	et := req.EntityType
	if et == "" {
		et = VASBusinessName
	}
	if et != VASBusinessName {
		return FilingAck{}, fmt.Errorf("cac: %w (asked for %s)", ErrAnnualReturnBNOnly, et)
	}
	ack := FilingAck{References: map[string]string{}, RCNumber: rc, EntityType: et.String(), Status: "FILED"}
	for _, f := range req.Filings {
		y := strings.TrimSpace(f.FinancialYear)
		if len(y) != 4 {
			return FilingAck{}, fmt.Errorf("cac: filing_data financial_year must be a four-digit year, got %q", f.FinancialYear)
		}
		if strings.TrimSpace(f.File) == "" {
			return FilingAck{}, fmt.Errorf("cac: filing_data needs the base64 supporting document for %s", y)
		}
		ack.References[y] = sbRef("AR", rc+y)
		ack.FiledYears = append(ack.FiledYears, y)
	}
	if len(ack.FiledYears) == 1 {
		ack.TransactionRef = ack.References[ack.FiledYears[0]]
	}
	return ack, nil
}

func (s *sandboxProvider) AcknowledgementLetter(ctx context.Context, plane Plane, transactionRef string) (Document, error) {
	ref, err := refPath(transactionRef)
	if err != nil {
		return Document{}, fmt.Errorf("cac: acknowledgement letter: %w", err)
	}
	return sbDoc("acknowledgement-letter", ref), nil
}

func (s *sandboxProvider) SandboxTestCompany(ctx context.Context, in SandboxTestCompany) (string, error) {
	if strings.TrimSpace(in.CompanyName) == "" {
		return "", fmt.Errorf("cac: the sandbox test company needs a company_name")
	}
	et := in.EntityType
	if et == "" {
		et = VASBusinessName
	}
	if !et.Valid() {
		return "", fmt.Errorf("cac: %w: %q", ErrBadEntityType, et)
	}
	return sbNumber("test-company:" + in.CompanyName), nil
}
