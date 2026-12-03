// Validation-plane reads: the free lookups that let a member see what CAC holds.
//
// "Free" is a deliberate product boundary, not an oversight. The validation plane answers
// these without debiting the CAC wallet behind CAC_API_KEY, so they cost nothing per call —
// unlike every rail in registry_purchase.go, which does debit and therefore bills first. If
// CAC's tariff on a lookup ever changes, the fix is to move its key into the priced set, not
// to leave it here.
//
// THE ONE THING NOT TO GET WRONG: LP and LLP. The documented API accepts
// LIMITED_PARTNERSHIP / LIMITED_LIABILITY_PARTNERSHIP as entity types on GET COMPANY, and on
// almost nothing else. Registration for them is refused locally
// (cac.ErrLPRegistrationUnsupported) — so an "LP/LLP registration" rail does not exist here,
// and inventing one would take a merchant's money for an application CAC would reject after
// debiting our wallet. LP/LLP are reachable as lookups, which is what this file serves.
package business

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"spotlight/backend/go-common/strutil"
	"spotlight/backend/internal/provider/cac"
)

// registryError classifies a provider failure for a READ rail.
//
// cac.ErrNotFound is the one that must not degrade: CAC answers "company not found" as HTTP
// 400 with a documented body, and the provider keeps it distinct from a transport fault for
// exactly this reason. Left in wrapProvider it becomes ErrProvider (502 "registry provider
// error"), which tells a merchant the registry is broken when the truthful answer is "that
// number is not registered". So it lands on the domain's own ErrNotFound, which the handler
// already maps to 404. Everything else keeps the existing polarity (unconfigured→503,
// upstream fault→502), and the verify rail's call sites are deliberately untouched — a
// negative answer only means anything where a lookup IS the product.
func registryError(err error) error {
	if errors.Is(err, cac.ErrNotFound) {
		return errors.Join(ErrNotFound, err)
	}
	return wrapProvider(err)
}

// vas returns the widened provider surface, or a fail-closed error.
//
// The five-method BusinessRegistryProvider port stays what the verify rail depends on; the
// full VAS surface is discovered by type assertion, so a minimal test stub or the disabled
// production provider answers 503 here instead of being faked at this layer. ErrUnavailable
// is a CONFIGURATION fact (no credential, or a provider that does not offer the rail) and
// must never degrade into a 200 with empty data — an empty search result and an unconfigured
// registry are different answers to a merchant deciding whether to pay.
func (s *Service) vas() (cac.VAS, error) {
	v, err := cac.MustVAS(s.provider)
	if err != nil {
		return nil, registryError(err)
	}
	return v, nil
}

// VASEntityTypeFor maps a client's entity-type word to CAC's documented enum. Unknown words
// resolve to COMPANY, which is what an RC-numbered search needs most often; the caller can
// always be explicit, and BUSINESS_NAME is never guessed from a number shape (BN numbers and
// RC numbers are not reliably distinguishable).
func VASEntityTypeFor(raw string) cac.VASEntityType {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "business_name", "business name", "bn", "sole_proprietorship":
		return cac.VASBusinessName
	case "limited_partnership", "lp":
		return cac.VASLimitedPartnership
	case "limited_liability_partnership", "llp":
		return cac.VASLimitedLiabilityPartnership
	case "incorporated_trustee", "trustee", "it":
		return cac.VASIncorporatedTrustee
	default:
		return cac.VASCompany
	}
}

// IsLPFamily reports whether an entity type is a partnership variant, which the caller needs
// in order to route the read correctly: only GET COMPANY takes these types.
func IsLPFamily(t cac.VASEntityType) bool {
	return t == cac.VASLimitedPartnership || t == cac.VASLimitedLiabilityPartnership
}

// RegistryLookup reads one entity by its RC/BN number.
//
// The entity type decides the route, not the caller's convenience: LP/LLP rows only answer
// on GET COMPANY, so an LP asked through LookupCompanyByRC comes back "not found" for an
// entity that exists. An unregistered number answers 404 (ErrNotFound) and an unreachable
// registry answers 502/503 — the client can tell "that number is not registered" from "we
// could not ask", which is the whole point of the provider's error split.
func (s *Service) RegistryLookup(ctx context.Context, rcNumber, entityType string) (*EntityLookup, error) {
	rc := strings.ToUpper(strings.TrimSpace(rcNumber))
	if rc == "" {
		return nil, ErrValidation
	}

	v, err := s.vas()
	if err != nil {
		return nil, err
	}
	t := VASEntityTypeFor(entityType)
	var rec cac.EntityRecord
	if IsLPFamily(t) {
		rec, err = v.LookupCompany(ctx, rc, t)
	} else {
		rec, err = v.LookupCompanyByRC(ctx, rc)
	}
	if err != nil {
		return nil, registryError(err)
	}
	// The record's own type word is authoritative when CAC returns it; the requested type is
	// only a routing hint and an RC search is answered as COMPANY by that endpoint.
	return &EntityLookup{
		RCNumber: rc, RequestedType: string(t), EntityType: strutil.FirstNonBlank(rec.Type, string(t)),
		Active: rec.Active(), Record: rec,
	}, nil
}

// EntityLookup is the answer to "what does CAC hold for this number".
//
// There is no Found flag: the caller reaches this only when an entity was found, because a
// miss is returned as ErrNotFound (404). Active is the field a merchant-upgrade gate must
// read — a DISSOLVED Business Name exists in the registry and must not qualify.
type EntityLookup struct {
	RCNumber      string           `json:"rcNumber"`
	RequestedType string           `json:"requestedType"`
	EntityType    string           `json:"entityType"`
	Active        bool             `json:"active"`
	Record        cac.EntityRecord `json:"record"`
}

// RegistryLookupByTIN resolves the reverse direction (TIN → entity).
func (s *Service) RegistryLookupByTIN(ctx context.Context, tin string) (*EntityLookup, error) {
	tin = strings.TrimSpace(tin)
	if tin == "" {
		return nil, ErrValidation
	}

	v, err := s.vas()
	if err != nil {
		return nil, err
	}
	rec, err := v.LookupCompanyByTin(ctx, tin)
	if err != nil {
		return nil, registryError(err)
	}
	return &EntityLookup{
		RCNumber: rec.RCNumber, RequestedType: rec.Type, EntityType: rec.Type,
		Active: rec.Active(), Record: rec,
	}, nil
}

// AffiliatesByIDentity answers "what is this person connected to".
//
// READ THIS BEFORE CALLING IT WITH A PHONE NUMBER ALONE: CAC documents no
// phone-number-only search. Both affiliate endpoints require first_name and last_name and
// treat phone as one filter among several, so the honest shape of the request is
// "name, optionally narrowed by phone" — which is still the capability the brief asked for
// (find every company this person is attached to), just not by that input alone. A
// name-less query is refused here rather than sent and 400'd upstream, and the client is
// told why.
func (s *Service) AffiliatesByIDentity(ctx context.Context, q AffiliateSearch) ([]cac.AffiliateHit, error) {
	first, last := strings.TrimSpace(q.FirstName), strings.TrimSpace(q.LastName)
	if first == "" || last == "" {
		return nil, fmt.Errorf("%w: CAC requires a surname and first name for an affiliate search; a phone number alone is not a documented lookup — ask for the name and use the phone as a filter", ErrValidation)
	}

	v, err := s.vas()
	if err != nil {
		return nil, err
	}
	query := cac.AffiliateQuery{
		FirstName: first,
		LastName:  last,
		OtherName: strings.TrimSpace(q.OtherName),
		RCNumber:  strings.TrimSpace(q.RCNumber),
		Limit:     clampLimit(q.Limit, 20, 100),
		Filter:    cac.AffiliateFilter{Phone: strings.TrimSpace(q.Phone), Email: strings.TrimSpace(q.Email), Gender: strings.TrimSpace(q.Gender), Nationality: strings.TrimSpace(q.Nationality)},
	}
	var (
		hits []cac.AffiliateHit
		perr error
	)
	// Scoped to one entity when the caller named one; open otherwise. The two routes return
	// the same rows, so the shape does not branch here.
	if query.RCNumber != "" {
		hits, perr = v.SearchAffiliateInEntity(ctx, query)
	} else {
		hits, perr = v.SearchAffiliates(ctx, query)
	}
	if perr != nil {
		return nil, registryError(perr)
	}
	return hits, nil
}

// AffiliateSearch is the member-facing affiliate query. Phone is a filter, never the key.
type AffiliateSearch struct {
	FirstName   string `json:"firstName"`
	LastName    string `json:"lastName"`
	OtherName   string `json:"otherName,omitempty"`
	RCNumber    string `json:"rcNumber,omitempty"`
	Phone       string `json:"phone,omitempty"`
	Email       string `json:"email,omitempty"`
	Gender      string `json:"gender,omitempty"`
	Nationality string `json:"nationality,omitempty"`
	Limit       int    `json:"limit,omitempty"`
}

// CompaniesByName runs the open company search (prefix/contains/suffix per the collection).
func (s *Service) CompaniesByName(ctx context.Context, q CompanySearch) ([]cac.CompanyHit, error) {
	name := strings.TrimSpace(q.Name)
	if name == "" {
		return nil, ErrValidation
	}

	v, err := s.vas()
	if err != nil {
		return nil, err
	}
	searchType := strings.ToUpper(strings.TrimSpace(q.SearchType))
	switch searchType {
	case "PREFIX", "CONTAINS", "SUFFIX":
	default:
		searchType = "PREFIX"
	}
	hits, perr := v.SearchCompanies(ctx, cac.CompanyQuery{
		Name:  name,
		Limit: clampLimit(q.Limit, 20, 100),
		Filter: cac.CompanyFilter{
			SearchType: searchType, EntityType: strings.TrimSpace(q.EntityType),
			RCNumber: strings.TrimSpace(q.RCNumber), Address: strings.TrimSpace(q.Address),
		},
	})
	if perr != nil {
		return nil, registryError(perr)
	}
	return hits, nil
}

// CompanySearch is the open-search request.
type CompanySearch struct {
	Name       string `json:"name"`
	SearchType string `json:"searchType,omitempty"`
	EntityType string `json:"entityType,omitempty"`
	RCNumber   string `json:"rcNumber,omitempty"`
	Address    string `json:"address,omitempty"`
	Limit      int    `json:"limit,omitempty"`
}

// LineOfBusiness returns the registered sectors for an entity (documented validation-plane
// read; no wallet debit).
func (s *Service) LineOfBusiness(ctx context.Context, rcNumber, entityType string) ([]string, error) {
	rc := strings.TrimSpace(rcNumber)
	if rc == "" {
		return nil, ErrValidation
	}

	v, err := s.vas()
	if err != nil {
		return nil, err
	}
	out, perr := v.LookupLineOfBusiness(ctx, rc, VASEntityTypeFor(entityType))
	if perr != nil {
		return nil, registryError(perr)
	}
	return out, nil
}

// clampLimit keeps a client from asking for an unbounded page of a third party's data.
func clampLimit(got, def, max int) int {
	if got <= 0 {
		return def
	}
	if got > max {
		return max
	}
	return got
}
