// LLC application steps — the eight-stage private/public company flow.
//
// Nothing here charges. CAC's own document is explicit that SubmitLLCRegistration is the call
// that debits its wallet, and the earlier stages (reserve a name, draft the company, set share
// capital, attach directors/affiliates/PSCs, obtain the stamp-duty reference) build a draft on
// CAC's side. So the money gate lives in SubmitApplication, and this file is reachable through
// RunStep only.
//
// The transactionRef is created by register_company and stored on the task, never accepted
// from a client body: that is the whole reason the steps are task-scoped. A caller who could
// name a ref could add directors to, or download the certificate of, someone else's in-flight
// application.
package business

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"spotlight/backend/internal/provider/cac"
)

// runLLCStep executes one documented LLC stage against the task's own transactionRef.
//
// Returns (data, document, ref, err); ref is only ever set by register_company, because that is
// the call that creates it.
func (s *Service) runLLCStep(ctx context.Context, v cac.VAS, task *RegistryTask, step string,
	merged map[string]any) (any, *cac.Document, string, error) {
	ref := task.Ref
	needRef := func() error {
		if ref == "" {
			return fmt.Errorf("%w: run register_company first — CAC has not given this application a transactionRef yet", ErrValidation)
		}
		return nil
	}
	switch step {
	case "reserve_name":
		name := stringField(merged, "proposedName")
		if name == "" {
			return nil, nil, "", fmt.Errorf("%w: proposedName is required to reserve a name", ErrValidation)
		}
		ct, err := companyTypeFor(merged)
		if err != nil {
			return nil, nil, "", err
		}
		res, err := v.ReserveLLCName(ctx, name, ct)
		if err != nil {
			return nil, nil, "", registryError(err)
		}
		return res, nil, "", nil
	case "generate_objects":
		count, err := boundedIntField(merged, "count", defaultObjectCount, cac.MaxObjectsToGenerate)
		if err != nil {
			return nil, nil, "", err
		}
		nature := stringList(merged, "natureOfBusiness")
		if len(nature) == 0 {
			if single := stringField(merged, "natureOfBusiness"); single != "" {
				nature = []string{single}
			}
		}
		if len(nature) == 0 {
			return nil, nil, "", fmt.Errorf("%w: natureOfBusiness is required to draft objects of memorandum", ErrValidation)
		}
		out, err := v.GenerateObjects(ctx, count, nature)
		if err != nil {
			return nil, nil, "", registryError(err)
		}
		return out, nil, "", nil
	case "analyse_objects":
		objects := stringList(merged, "objectsOfMem")
		if len(objects) == 0 {
			return nil, nil, "", fmt.Errorf("%w: objectsOfMem is required for the pre-flight", ErrValidation)
		}
		// One draft key for one concept: CompanyRegistration decodes principalActivityDescription,
		// so the pre-flight reads the same name (the older shorter key still works for a draft that
		// was saved before this). CAC's analyse-objects body renames it internally.
		activity := stringField(merged, "principalActivityDescription")
		if activity == "" {
			activity = stringField(merged, "principalActivity")
		}
		res, err := v.AnalyseObjects(ctx, objects, activity)
		if err != nil {
			return nil, nil, "", registryError(err)
		}
		// The constraints block is the reason this step exists: a prohibited object or a share
		// capital below the minimum is far cheaper to surface here than after ₦100,000 moves.
		return res, nil, "", nil
	case "categories":
		out, err := v.NatureOfBusinessCategories(ctx)
		if err != nil {
			return nil, nil, "", registryError(err)
		}
		return out, nil, "", nil
	case "nature_of_business":
		cat := stringField(merged, "natureOfBusinessCategory")
		if cat == "" {
			return nil, nil, "", fmt.Errorf("%w: natureOfBusinessCategory is required", ErrValidation)
		}
		out, err := v.NatureOfBusiness(ctx, cat)
		if err != nil {
			return nil, nil, "", registryError(err)
		}
		return out, nil, "", nil
	case "register_company":
		var c cac.CompanyRegistration
		if err := decodeInto(merged, &c); err != nil {
			return nil, nil, "", err
		}
		if isLPFamilyWord(string(c.CompanyType)) {
			return nil, nil, "", lpRefusal()
		}
		if c.CompanyType == "" {
			c.CompanyType = cac.CompanyPrivateLimitedByShares
		}
		// A draft resumes on its existing ref; a new application must not echo a ref from the
		// body, which is why ref is assigned from the task rather than from merged.
		c.TransactionRef = ref
		if code := stringField(merged, "reservationCode"); code != "" && c.ReservationCode == "" {
			c.ReservationCode = code
		}
		ack, err := v.RegisterCompany(ctx, c)
		if err != nil {
			return nil, nil, "", registryError(err)
		}
		return ack, nil, ack.TransactionRef, nil
	case "get_company":
		if err := needRef(); err != nil {
			return nil, nil, "", err
		}
		out, err := v.GetCompany(ctx, ref)
		if err != nil {
			return nil, nil, "", registryError(err)
		}
		return out, nil, "", nil
	case "update_company":
		if err := needRef(); err != nil {
			return nil, nil, "", err
		}
		var c cac.CompanyRegistration
		if err := decodeInto(merged, &c); err != nil {
			return nil, nil, "", err
		}
		c.TransactionRef = ref
		if err := v.UpdateCompany(ctx, c); err != nil {
			return nil, nil, "", registryError(err)
		}
		return map[string]any{"updated": true}, nil, "", nil
	case "register_shares":
		if err := needRef(); err != nil {
			return nil, nil, "", err
		}
		in, err := shareInput(merged, ref, false)
		if err != nil {
			return nil, nil, "", err
		}
		ack, err := v.RegisterShares(ctx, in)
		if err != nil {
			return nil, nil, "", registryError(err)
		}
		return ack, nil, "", nil
	case "get_shares":
		if err := needRef(); err != nil {
			return nil, nil, "", err
		}
		out, err := v.GetShares(ctx, ref)
		if err != nil {
			return nil, nil, "", registryError(err)
		}
		return out, nil, "", nil
	case "update_shares":
		if err := needRef(); err != nil {
			return nil, nil, "", err
		}
		in, err := shareInput(merged, ref, true)
		if err != nil {
			return nil, nil, "", err
		}
		ack, err := v.UpdateShares(ctx, in)
		if err != nil {
			return nil, nil, "", registryError(err)
		}
		return ack, nil, "", nil
	case "register_individual":
		if err := needRef(); err != nil {
			return nil, nil, "", err
		}
		var a cac.IndividualAffiliate
		if err := decodeInto(merged, &a); err != nil {
			return nil, nil, "", err
		}
		ack, err := v.RegisterIndividual(ctx, ref, a)
		if err != nil {
			return nil, nil, "", registryError(err)
		}
		return ack, nil, "", nil
	case "register_corporate":
		if err := needRef(); err != nil {
			return nil, nil, "", err
		}
		var a cac.CorporateAffiliate
		if err := decodeInto(merged, &a); err != nil {
			return nil, nil, "", err
		}
		ack, err := v.RegisterCorporate(ctx, ref, a)
		if err != nil {
			return nil, nil, "", registryError(err)
		}
		return ack, nil, "", nil
	case "list_affiliates":
		if err := needRef(); err != nil {
			return nil, nil, "", err
		}
		out, err := v.ListAffiliates(ctx, ref)
		if err != nil {
			return nil, nil, "", registryError(err)
		}
		return out, nil, "", nil
	case "update_affiliate":
		if err := needRef(); err != nil {
			return nil, nil, "", err
		}
		var a cac.AffiliatePatch
		if err := decodeInto(merged, &a); err != nil {
			return nil, nil, "", err
		}
		a.TransactionRef = ref
		if strings.TrimSpace(a.AffiliateKey) == "" {
			return nil, nil, "", fmt.Errorf("%w: affiliateKey is required (list_affiliates returns it)", ErrValidation)
		}
		if err := v.UpdateAffiliate(ctx, a); err != nil {
			return nil, nil, "", registryError(err)
		}
		return map[string]any{"updated": true}, nil, "", nil
	case "delete_affiliate":
		if err := needRef(); err != nil {
			return nil, nil, "", err
		}
		key := stringField(merged, "affiliateKey")
		if key == "" {
			return nil, nil, "", fmt.Errorf("%w: affiliateKey is required", ErrValidation)
		}
		ack, err := v.DeleteAffiliate(ctx, ref, key)
		if err != nil {
			return nil, nil, "", registryError(err)
		}
		return ack, nil, "", nil
	case "register_psc":
		if err := needRef(); err != nil {
			return nil, nil, "", err
		}
		var p cac.PSC
		if err := decodeInto(merged, &p); err != nil {
			return nil, nil, "", err
		}
		p.TransactionRef = ref
		ack, err := v.RegisterPSC(ctx, p)
		if err != nil {
			return nil, nil, "", registryError(err)
		}
		return ack, nil, "", nil
	case "list_psc":
		if err := needRef(); err != nil {
			return nil, nil, "", err
		}
		out, err := v.ListPSCs(ctx, ref)
		if err != nil {
			return nil, nil, "", registryError(err)
		}
		return out, nil, "", nil
	case "update_psc":
		if err := needRef(); err != nil {
			return nil, nil, "", err
		}
		var p cac.PSC
		if err := decodeInto(merged, &p); err != nil {
			return nil, nil, "", err
		}
		p.TransactionRef = ref
		if err := v.UpdatePSC(ctx, p); err != nil {
			return nil, nil, "", registryError(err)
		}
		return map[string]any{"updated": true}, nil, "", nil
	case "delete_psc":
		if err := needRef(); err != nil {
			return nil, nil, "", err
		}
		key := stringField(merged, "pscKey")
		if key == "" {
			return nil, nil, "", fmt.Errorf("%w: pscKey is required", ErrValidation)
		}
		if err := v.DeletePSC(ctx, ref, key); err != nil {
			return nil, nil, "", registryError(err)
		}
		return map[string]any{"deleted": true}, nil, "", nil
	case "generate_rrr":
		if err := needRef(); err != nil {
			return nil, nil, "", err
		}
		phone := stringField(merged, "phone")
		if phone == "" {
			phone = stringField(merged, "phoneNumber")
		}
		stamp, err := v.GenerateRRR(ctx, ref, phone)
		if err != nil {
			if errors.Is(err, cac.ErrNotReady) {
				// CAC will not issue an RRR until the application is approved for stamp duty —
				// a state the client can act on, not a gateway fault.
				return nil, nil, "", fmt.Errorf("%w: %v", ErrConflict, err)
			}
			return nil, nil, "", registryError(err)
		}
		return stamp, nil, "", nil
	case "verify_rrr":
		if err := needRef(); err != nil {
			return nil, nil, "", err
		}
		rrr := stringField(merged, "rrr")
		if rrr == "" {
			return nil, nil, "", fmt.Errorf("%w: rrr is required (generate_rrr returns it)", ErrValidation)
		}
		out, err := v.VerifyRRR(ctx, ref, rrr)
		if err != nil {
			return nil, nil, "", registryError(err)
		}
		return out, nil, "", nil
	case "status":
		if err := needRef(); err != nil {
			return nil, nil, "", err
		}
		out, err := v.LLCStatus(ctx, ref)
		if err != nil {
			return nil, nil, "", registryError(err)
		}
		return out, nil, "", nil
	case "certificate":
		if err := needRef(); err != nil {
			return nil, nil, "", err
		}
		d, err := v.LLCCertificate(ctx, ref)
		if err != nil {
			return nil, nil, "", registryError(err)
		}
		return nil, &d, "", nil
	case "memart":
		if err := needRef(); err != nil {
			return nil, nil, "", err
		}
		d, err := v.LLCMemart(ctx, ref)
		if err != nil {
			return nil, nil, "", registryError(err)
		}
		return nil, &d, "", nil
	case "status_report":
		if err := needRef(); err != nil {
			return nil, nil, "", err
		}
		d, err := v.LLCStatusReport(ctx, ref)
		if err != nil {
			return nil, nil, "", registryError(err)
		}
		return nil, &d, "", nil
	case "receipt":
		if err := needRef(); err != nil {
			return nil, nil, "", err
		}
		// CAC's own charge breakdown — the only authoritative figure to reconcile the collected
		// merchant fee against, because LLC charges are not fixed.
		out, err := v.LLCReceipt(ctx, ref)
		if err != nil {
			return nil, nil, "", registryError(err)
		}
		return out, nil, "", nil
	}
	return nil, nil, "", unknownStep(task.Engine, step)
}

// companyTypeFor reads and validates the requested company type. LP/LLP get the dedicated
// refusal so a member is told the partnership types are lookup-only, not shown an enum error.
func companyTypeFor(merged map[string]any) (cac.CompanyType, error) {
	raw := stringField(merged, "companyType")
	if raw == "" {
		return cac.CompanyPrivateLimitedByShares, nil
	}
	if isLPFamilyWord(raw) {
		return "", lpRefusal()
	}
	t := cac.CompanyType(strings.ToUpper(strings.ReplaceAll(raw, " ", "_")))
	if !t.Valid() {
		return "", fmt.Errorf("%w: companyType %q is not one of the four CAC company types", ErrValidation, raw)
	}
	return t, nil
}

// shareInput builds the share-capital body. The collection demands pricePerShare whenever a
// share count changes, so the update path refuses without it while the first registration (a
// default 1 × ₦1 structure) may omit it.
func shareInput(merged map[string]any, ref string, updating bool) (cac.ShareCapitalInput, error) {
	in := cac.ShareCapitalInput{
		TransactionRef:        ref,
		OrdinaryIssuedShare:   int64Field(merged, "ordinaryIssuedShare"),
		PreferenceIssuedShare: int64Field(merged, "preferenceIssuedShare"),
		PricePerShare:         floatField(merged, "pricePerShare"),
	}
	if in.OrdinaryIssuedShare < 0 || in.PreferenceIssuedShare < 0 {
		return in, fmt.Errorf("%w: share counts cannot be negative", ErrValidation)
	}
	if updating && (in.OrdinaryIssuedShare > 0 || in.PreferenceIssuedShare > 0) && in.PricePerShare <= 0 {
		return in, fmt.Errorf("%w: pricePerShare is required whenever a share count changes", ErrValidation)
	}
	return in, nil
}

// int64Field, boundedIntField, floatField and stringList read the loose JSON types a draft holds:
// encoding/json puts every number in float64 and never coerces a []interface{} to []string.
func int64Field(m map[string]any, k string) int64 {
	if v, ok := m[k].(float64); ok {
		return int64(v)
	}
	return 0
}

// defaultObjectCount is how many objects of memorandum a draft asks CAC to draft when the
// application form does not say.
const defaultObjectCount = 3

// boundedIntField reads an integer draft field and refuses anything outside [1, max].
//
// A silent fallback to def would be the wrong answer here: this number sizes what CAC generates
// for a company that is about to be registered, so an out-of-range value has to be a 422 naming
// the field rather than a different application. The range test runs on the float64 before any
// int conversion, because int(1e300) is undefined in Go and would pass a check written after it.
func boundedIntField(m map[string]any, k string, def, max int) (int, error) {
	v, ok := m[k]
	if !ok || v == nil {
		return def, nil
	}
	n, ok := v.(float64)
	if !ok {
		return 0, fmt.Errorf("%w: %s must be a whole number between 1 and %d", ErrValidation, k, max)
	}
	if n < 1 || n > float64(max) || n != float64(int(n)) {
		return 0, fmt.Errorf("%w: %s must be a whole number between 1 and %d, got %v", ErrValidation, k, max, n)
	}
	return int(n), nil
}

func floatField(m map[string]any, k string) float64 {
	if v, ok := m[k].(float64); ok {
		return v
	}
	return 0
}

func stringList(m map[string]any, k string) []string {
	raw, ok := m[k].([]any)
	if !ok {
		return nil
	}
	out := make([]string, 0, len(raw))
	for _, item := range raw {
		if s, ok := item.(string); ok && strings.TrimSpace(s) != "" {
			out = append(out, s)
		}
	}
	return out
}
