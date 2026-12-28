package association

// Unit tests for the discovery read path's WHERE builder. These are deliberately
// database-free: the risk this file pins is placeholder arithmetic and the shape
// of the generated predicate, and both are provable from the string. The
// end-to-end behaviour lives in backend/tests/association/
// org_location_filter_test.go, which needs a live Postgres.
//
// Why the numbering matters more than it looks: the query appends its LIMIT and
// OFFSET placeholders after these args, and the pre-existing search clause built
// its indexes with len(args)+1 arithmetic. A location clause that hardcodes $1,
// or that returns args in a different order than its placeholders, does not fail
// loudly — Postgres reports a type/param error only for some combinations, and a
// silently mis-indexed arg filters on the wrong column.

import (
	"fmt"
	"strings"
	"testing"
)

func TestOrgListFilterEmptyInputsAddNoClause(t *testing.T) {
	clause, args := orgListFilter("", nil)
	if clause != "" {
		t.Errorf("clause = %q, want empty so an unfiltered request is byte-identical to before", clause)
	}
	if len(args) != 0 {
		t.Errorf("args = %v, want none", args)
	}
	clause2, args2 := orgListFilter("   ", []string{"", "  "})
	if clause2 != "" || len(args2) != 0 {
		t.Errorf("blank inputs must be inert: clause=%q args=%v", clause2, args2)
	}
}

func TestOrgListFilterSearchSharesOnePlaceholderAcrossThreeColumns(t *testing.T) {
	clause, args := orgListFilter("alumni", nil)
	if len(args) != 1 || args[0] != "%alumni%" {
		t.Fatalf("args = %v, want one pattern %%alumni%%", args)
	}
	for _, col := range []string{"o.name ILIKE $1", "o.acronym ILIKE $1", "o.category ILIKE $1"} {
		if !strings.Contains(clause, col) {
			t.Errorf("clause missing %q: %s", col, clause)
		}
	}
	if strings.Contains(clause, "$2") {
		t.Errorf("search alone must not open a second placeholder: %s", clause)
	}
}

func TestOrgListFilterOneStateMatchesHQTextOrAChapter(t *testing.T) {
	clause, args := orgListFilter("", []string{"Lagos"})
	if len(args) != 1 || args[0] != "%Lagos%" {
		t.Fatalf("args = %v, want one %%Lagos%% pattern", args)
	}
	if !strings.Contains(clause, "o.location ILIKE $1") {
		t.Errorf("clause must test the typed HQ column: %s", clause)
	}
	// An association whose only location IS its chapters has no HQ text at all,
	// so the chapter side is not an optimisation, it is half the feature.
	if !strings.Contains(clause, "assoc_chapters") || !strings.Contains(clause, "c.name ILIKE $1") {
		t.Errorf("clause must test chapter names: %s", clause)
	}
}

func TestOrgListFilterPlaceholdersContinueAfterSearch(t *testing.T) {
	clause, args := orgListFilter("union", []string{"Lagos", "Kano"})
	if len(args) != 3 {
		t.Fatalf("args = %v, want search + two location patterns", args)
	}
	if args[0] != "%union%" || args[1] != "%Lagos%" || args[2] != "%Kano%" {
		t.Errorf("arg order must follow placeholder order: %v", args)
	}
	if !strings.Contains(clause, "ILIKE $2") || !strings.Contains(clause, "ILIKE $3") {
		t.Errorf("location patterns must be numbered after the search arg, got: %s", clause)
	}
	if strings.Contains(clause, "$4") {
		t.Errorf("clause invented a placeholder with no arg: %s", clause)
	}
	// AND between the two groups: search OR location would ignore the filter.
	if !strings.Contains(clause, ") AND (") {
		t.Errorf("search and location must be ANDed as groups: %s", clause)
	}
}

func TestOrgListFilterCommaJoinedParamSplits(t *testing.T) {
	// The mobile client sends one comma-joined `location` because axios turns an
	// array into location[] which Go's QueryArray does not read.
	clause, args := orgListFilter("", []string{"Lagos,Kano"})
	if len(args) != 2 || args[0] != "%Lagos%" || args[1] != "%Kano%" {
		t.Errorf("comma-joined selections must expand: args=%v clause=%s", args, clause)
	}
}

func TestOrgListFilterRepeatedParamsMergeAndDedupeCaseInsensitively(t *testing.T) {
	// ILIKE is case-insensitive, so "Lagos" and "lagos" are one predicate; two
	// identical ORs would just double the arg count and the numbering risk.
	_, args := orgListFilter("", []string{"Lagos", "lagos", "Lagos"})
	if len(args) != 1 {
		t.Errorf("duplicate selections must collapse, got %v", args)
	}
	clause, args2 := orgListFilter("", []string{"Lagos", " Kano "})
	if len(args2) != 2 {
		t.Errorf("repeated params must merge: %v", args2)
	}
	if strings.Count(clause, "ILIKE $2") != 2 {
		t.Errorf("second state should appear once per side (HQ + chapter): %s", clause)
	}
}

func TestOrgListFilterDashedLabelExpandsToItsParts(t *testing.T) {
	// src/data/nigeria.ts labels the FCT "FCT - Abuja". A typed HQ says "Abuja"
	// or "FCT", never the compound, so the label has to cover its parts.
	clause, args := orgListFilter("", []string{"FCT - Abuja"})
	want := []string{"%FCT - Abuja%", "%FCT%", "%Abuja%"}
	if len(args) != len(want) {
		t.Fatalf("args = %v, want %v", args, want)
	}
	for i, w := range want {
		if args[i] != w {
			t.Errorf("arg %d = %q, want %q", i, args[i], w)
		}
	}
	if !strings.Contains(clause, "$3") {
		t.Errorf("every pattern needs its own placeholder: %s", clause)
	}
}

func TestOrgListFilterILIKEWildcardsAreStripped(t *testing.T) {
	// location is attacker-visible via the URL. Left raw, one value of "%" turns
	// the filter into a match-everything and defeats the point of selecting. The
	// metacharacters are removed rather than escaped: no state label contains a
	// percent or an underscore, so there is nothing legitimate to escape to.
	_, args := orgListFilter("", []string{"La_gos", "N%ig"})
	if len(args) != 2 {
		t.Fatalf("args = %v, want one pattern per selection that keeps real text", args)
	}
	for _, a := range args {
		s, _ := a.(string)
		inner := strings.TrimSuffix(strings.TrimPrefix(s, "%"), "%")
		if strings.ContainsAny(inner, "%_") || !strings.HasPrefix(s, "%") || !strings.HasSuffix(s, "%") {
			t.Errorf("wildcard leaked into a pattern: %q", s)
		}
	}
	if args[0] != "%Lagos%" || args[1] != "%Nig%" {
		t.Errorf("metacharacters must be removed from the text: %v", args)
	}
}

func TestOrgListFilterWildcardOnlySelectionAddsNoPredicate(t *testing.T) {
	// Every value stripped to nothing, so there is no text left to match on. The
	// builder must not invent a pattern for it — "%" as a pattern is the
	// match-everything clause this guard exists to stop, and silently dropping the
	// predicate is the same safe answer the blank-selection case already gives.
	clause, args := orgListFilter("", []string{"%", "_", "%%", "%_%"})
	if len(args) != 0 {
		t.Errorf("args = %v, want none: a wildcard-only selection carries no location text", args)
	}
	if strings.Contains(clause, "ILIKE") {
		t.Errorf("clause = %q, want no location predicate", clause)
	}
}

func TestOrgListFilterSelectionIsCapped(t *testing.T) {
	// 37 states exist; a hand-made request must not be able to widen the query
	// into an unbounded OR chain over assoc_chapters.
	raw := make([]string, 0, 200)
	for i := 0; i < 200; i++ {
		raw = append(raw, "State"+string(rune('A'+i%26))+strings.Repeat("x", i%5+1))
	}
	_, args := orgListFilter("", raw)
	if len(args) > maxLocationPatterns {
		t.Errorf("patterns = %d, want at most %d", len(args), maxLocationPatterns)
	}
	if len(args) == 0 {
		t.Error("cap must not discard a legitimate selection")
	}
}

// The composition tests below guard the seam between the builder and the query,
// which is where a missing " AND " or an off-by-one LIMIT would live. They are
// string assertions on purpose: the alternative is a live-database test, and a
// syntax error is fully provable from the generated SQL.

func TestOrgListQueryUnfilteredKeepsItsOwnTwoArgs(t *testing.T) {
	q, args := orgListQuery("", nil, 50, 100)
	if len(args) != 2 || args[0] != 50 || args[1] != 100 {
		t.Fatalf("args = %v, want exactly [limit, offset]", args)
	}
	if !strings.Contains(q, "LIMIT $1 OFFSET $2") {
		t.Errorf("with no filters the paging params must be $1/$2, got: %s", q)
	}
	// Discovery must never leak an unpublished or invite-only organisation, and a
	// filter may only narrow that set, so the fixed predicates stay ANDed.
	for _, want := range []string{"o.published = true", "o.group_type <> 'INVITE_ONLY'"} {
		if !strings.Contains(q, want) {
			t.Errorf("query dropped %q: %s", want, q)
		}
	}
}

func TestOrgListQueryNumbersPagingAfterEveryFilterArg(t *testing.T) {
	// search + two states = 3 filter args, so LIMIT/OFFSET move to $4/$5. Getting
	// this wrong does not always error: $4 can bind to a stale arg and page over
	// the wrong rows.
	q, args := orgListQuery("union", []string{"Lagos", "Kano"}, 50, 0)
	if len(args) != 5 {
		t.Fatalf("args = %v, want search + 2 locations + limit + offset", args)
	}
	if args[3] != 50 || args[4] != 0 {
		t.Errorf("args tail must be [limit, offset]: %v", args)
	}
	if !strings.Contains(q, "LIMIT $4 OFFSET $5") {
		t.Errorf("paging placeholders must follow the filter args, got: %s", q)
	}
}

func TestOrgListQueryANDsTheFilterOntoTheFixedPredicates(t *testing.T) {
	q, _ := orgListQuery("", []string{"Lagos"}, 50, 0)
	normalized := strings.Join(strings.Fields(q), " ")
	if !strings.Contains(normalized, `o.group_type <> 'INVITE_ONLY' AND (`) {
		t.Errorf("the filter must be ANDed onto the base predicates, never appended bare: %s", normalized)
	}
	if strings.Contains(normalized, `'INVITE_ONLY' OR`) {
		t.Errorf("an OR here would publish every invite-only org: %s", normalized)
	}
}

func TestOrgListQueryHasNoPlaceholderWithoutAnArg(t *testing.T) {
	// Census both directions: every $n in the SQL must have an arg, and every arg
	// must be referenced. A clause that numbers from $1 while args start later is
	// exactly this shape of bug.
	for _, tc := range []struct {
		name, search string
		locations    []string
	}{
		{"none", "", nil},
		{"search", "alumni", nil},
		{"one state", "", []string{"Lagos"}},
		{"fct", "alumni", []string{"FCT - Abuja"}},
		{"many", "union", []string{"Lagos,Kano", "Rivers", "Oyo"}},
	} {
		q, args := orgListQuery(tc.search, tc.locations, 50, 0)
		for i := 1; i <= len(args); i++ {
			here := strings.Contains(q, fmt.Sprintf("$%d", i))
			next := strings.Contains(q, fmt.Sprintf("$%d", i+1))
			if !here {
				t.Errorf("%s: arg %d has no placeholder: %s", tc.name, i, q)
			}
			if i == len(args) && next {
				t.Errorf("%s: query references $%d but only %d args exist", tc.name, i+1, len(args))
			}
		}
	}
}
