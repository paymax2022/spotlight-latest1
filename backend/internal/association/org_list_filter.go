package association

// The discovery list's WHERE builder, extracted from GetOrganisations so its
// placeholder arithmetic is testable without a database (org_list_filter_test.go).
// The end-to-end behaviour — that a Lagos chapter really does make an association
// with no HQ text match a Lagos filter — lives in
// backend/tests/association/org_location_filter_test.go.

import (
	"fmt"
	"strings"
)

// maxLocationPatterns bounds one request's OR chain. Nigeria has 37 state labels
// (src/data/nigeria.ts STATE_NAMES), so a legitimate selection can never need
// more; without the cap, a hand-made URL could attach an unbounded EXISTS
// subquery per value to the list query.
const maxLocationPatterns = 37

// locationTokens returns the spellings a stored row may use for one picker label.
//
// The FCT is labelled "FCT - Abuja" while an association's typed HQ says either
// "Abuja" or "FCT", and the create wizard writes a chapter named exactly one of
// the parts. So the compound label has to cover its whole form and each side.
// Labels without a " - " separator are one token.
func locationTokens(label string) []string {
	whole := strings.Join(strings.Fields(label), " ")
	if whole == "" {
		return nil
	}
	parts := strings.Split(whole, " - ")
	if len(parts) < 2 {
		return []string{whole}
	}
	out := []string{whole}
	for _, p := range parts {
		if p = strings.Join(strings.Fields(p), " "); p != "" {
			out = append(out, p)
		}
	}
	return out
}

// locationPatterns turns raw query values into ILIKE patterns.
//
// Two shapes have to work because the clients differ: the mobile app sends one
// comma-joined `location` (axios serialises a JS array as `location[]`, which
// gin's QueryArray never reads), while a hand-built or web request can repeat the
// param. Both arrive here as a []string, so a comma split makes the two agree.
//
// ILIKE metacharacters are stripped from the value, and a selection that has no
// text left after stripping is dropped rather than turned into "%%": the latter
// matches every row and silently defeats the filter the user asked for.
// Dedupe is on the case-folded token because ILIKE is case-insensitive — "Lagos"
// and "lagos" are one predicate, and keeping both only doubles the arg count and
// the mis-numbering risk.
func locationPatterns(raw []string) []string {
	out := make([]string, 0, len(raw))
	seen := make(map[string]bool, len(raw))
	for _, value := range raw {
		for _, piece := range strings.Split(value, ",") {
			for _, token := range locationTokens(piece) {
				lit := strings.NewReplacer("%", "", "_", "").Replace(token)
				lit = strings.Join(strings.Fields(lit), " ")
				if lit == "" {
					continue
				}
				key := strings.ToLower(lit)
				if seen[key] {
					continue
				}
				seen[key] = true
				out = append(out, "%"+lit+"%")
				if len(out) >= maxLocationPatterns {
					return out
				}
			}
		}
	}
	return out
}

// orgListFilter builds the optional WHERE fragments for the discovery list and
// the args that match them, placeholders numbered from $1 in arg order. The
// caller adds " AND " plus the clause to its fixed predicates and continues
// numbering from len(args) for LIMIT/OFFSET.
//
// Search and location are ANDed as groups, and the patterns inside the location
// group are ORed: selecting Lagos and Kano means "in either place", while typing
// "alumni" and selecting Lagos means "called alumni AND in Lagos".
func orgListFilter(search string, locations []string) (string, []any) {
	var args []any
	var groups []string

	if term := strings.TrimSpace(search); term != "" {
		n := len(args) + 1
		args = append(args, "%"+term+"%")
		groups = append(groups, fmt.Sprintf(
			`(o.name ILIKE $%d OR o.acronym ILIKE $%d OR o.category ILIKE $%d)`, n, n, n))
	}

	if patterns := locationPatterns(locations); len(patterns) > 0 {
		ors := make([]string, 0, len(patterns))
		for _, pattern := range patterns {
			n := len(args) + 1
			args = append(args, pattern)
			// An association's locations are its chapters as much as its HQ text:
			// the STATEWIDE create path records no o.location at all, only one
			// assoc_chapters row per state, and assoc_chapters has no state column,
			// so the match is on the chapter's name.
			ors = append(ors, fmt.Sprintf(
				`(o.location ILIKE $%d OR EXISTS (SELECT 1 FROM assoc_chapters c WHERE c.organisation_id = o.id AND c.name ILIKE $%d))`,
				n, n))
		}
		groups = append(groups, "("+strings.Join(ors, " OR ")+")")
	}

	return strings.Join(groups, " AND "), args
}

// orgListQuery is the whole discovery SELECT: the fixed visibility predicates, the
// optional filter clause, and paging. Kept as one function so the placeholder
// numbering across filter args and LIMIT/OFFSET has a single owner (and a single
// place to get wrong, which the composition tests above pin without a database).
//
// `id` breaks created_at ties: a bare created_at sort makes pagination drop or
// repeat rows when several organisations share a timestamp.
func orgListQuery(search string, locations []string, limit, offset int) (string, []any) {
	q := `
		SELECT o.id, o.name, o.acronym, o.category, o.logo_url, o.cover_url,
		       o.group_type, o.verified, o.location,
		       (SELECT count(*) FROM assoc_memberships m WHERE m.organisation_id=o.id AND m.status='ACTIVE') AS member_count,
		       (SELECT count(*) FROM assoc_chapters c WHERE c.organisation_id=o.id) AS chapter_count
		FROM assoc_organisations o
		WHERE o.published = true
		  AND o.group_type <> 'INVITE_ONLY'`
	clause, args := orgListFilter(search, locations)
	if clause != "" {
		q += " AND " + clause
	}
	args = append(args, limit, offset)
	q += fmt.Sprintf(` ORDER BY o.created_at DESC, o.id DESC LIMIT $%d OFFSET $%d`, len(args)-1, len(args))
	return q, args
}
