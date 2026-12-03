package cac

// Every type a VAS method returns is re-served by our own HTTP layer (the business module hands
// these records straight to the Expo and Next clients). A struct that carries no `json` tag
// therefore reaches the browser as Go field names — "Years", "CostOfFilingNaira", "TransactionRef"
// — which is a different contract from every other record in this package and one that silently
// breaks a typed client, because Go's decoder is case-insensitive on the way IN while a browser's
// is not.
//
// Request-only structs (AffiliateQuery, CompanyFilter, PersonDetail, …) are deliberately NOT
// covered: their bodies are assembled by hand as map[string]any in the documented CAC spelling,
// so they never hit the wire as themselves. This guard follows the return types of the interface
// instead, which is exactly the set that does.
//
// The casing rule this enforces, already visible in the tagged types:
//
//   - a record decoded field-for-field out of CAC keeps CAC's own keys (api_lookup.go's
//     rc_number / entity_name, AnnualReturnYear's net_asset), because the tag IS the inbound
//     contract;
//   - a type this package normalises — a hand-built struct or one with its own UnmarshalJSON —
//     carries the module's camelCase (SharesAck.transactionRef, BNComplianceDetail.suggestedNames,
//     FilingYears.costOfFilingNaira), because the tag is then only the OUTBOUND contract, and our
//     whole HTTP surface speaks camelCase at the top level.

import (
	"encoding/json"
	"go/ast"
	"go/parser"
	"go/token"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// typeOf unwraps a type expression (pointer, slice, array) to its bare identifier name, and
// returns "" for anything that is not a plain local name — builtins, and selector types such as
// time.Time or json.RawMessage, which belong to another package and are not ours to tag.
func typeOf(e ast.Expr) string {
	switch v := e.(type) {
	case *ast.Ident:
		return v.Name
	case *ast.StarExpr:
		return typeOf(v.X)
	case *ast.ArrayType:
		return typeOf(v.Elt)
	case *ast.ParenExpr:
		return typeOf(v.X)
	default:
		return ""
	}
}

// wireTypes resolves the VAS interface down to the struct types any of its methods can return.
func wireTypes(t *testing.T, files map[string]*ast.File) map[string]*ast.StructType {
	t.Helper()
	structs := map[string]*ast.StructType{}
	ifaces := map[string]*ast.InterfaceType{}
	for _, f := range files {
		for _, d := range f.Decls {
			gd, ok := d.(*ast.GenDecl)
			if !ok {
				continue
			}
			for _, s := range gd.Specs {
				ts, ok := s.(*ast.TypeSpec)
				if !ok {
					continue
				}
				switch body := ts.Type.(type) {
				case *ast.StructType:
					structs[ts.Name.Name] = body
				case *ast.InterfaceType:
					ifaces[ts.Name.Name] = body
				}
			}
		}
	}
	if _, ok := ifaces["VAS"]; !ok {
		t.Fatal("no interface named VAS in this package — the guard has nothing to walk")
	}

	// Walk VAS, following embedded interface names, and collect return type names.
	seen := map[string]bool{}
	out := []string{}
	var walk func(name string)
	walk = func(name string) {
		if seen[name] {
			return
		}
		seen[name] = true
		iface, ok := ifaces[name]
		if !ok {
			return
		}
		for _, m := range iface.Methods.List {
			if len(m.Names) == 0 {
				if id, ok := m.Type.(*ast.Ident); ok {
					walk(id.Name) // embedded interface
				}
				continue
			}
			fn, ok := m.Type.(*ast.FuncType)
			if !ok || fn.Results == nil {
				continue
			}
			for _, r := range fn.Results.List {
				if n := typeOf(r.Type); n != "" {
					out = append(out, n)
				}
			}
		}
	}
	walk("VAS")

	// Transitive closure: a returned struct's own struct fields are on the wire too.
	reachable := map[string]*ast.StructType{}
	var visit func(name string)
	visit = func(name string) {
		if _, done := reachable[name]; done {
			return
		}
		st, ok := structs[name]
		if !ok {
			return // builtin or external
		}
		reachable[name] = st
		for _, fld := range st.Fields.List {
			if n := typeOf(fld.Type); n != "" {
				visit(n)
			}
			for _, sub := range typeNamesIn(fld.Type) {
				visit(sub)
			}
		}
	}
	for _, n := range out {
		visit(n)
	}
	if len(reachable) < 8 {
		t.Fatalf("only %d wire types resolved — the walk is broken, not the package", len(reachable))
	}
	return reachable
}

// typeNamesIn digs nested type references out of one field type (map keys/values, slices of
// pointers, anonymous struct fields are ignored on purpose).
func typeNamesIn(e ast.Expr) []string {
	var names []string
	ast.Inspect(e, func(n ast.Node) bool {
		switch v := n.(type) {
		case *ast.MapType:
			if id, ok := v.Value.(*ast.Ident); ok {
				names = append(names, id.Name)
			}
		case *ast.ArrayType:
			if id, ok := v.Elt.(*ast.Ident); ok {
				names = append(names, id.Name)
			}
		}
		return true
	})
	return names
}

func TestResponseTypes_CarryJSONNames(t *testing.T) {
	fset := token.NewFileSet()
	paths, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatalf("glob: %v", err)
	}
	files := map[string]*ast.File{}
	for _, p := range paths {
		if strings.HasSuffix(p, "_test.go") {
			continue // the surface is the package, not its tests
		}
		f, err := parser.ParseFile(fset, p, nil, 0)
		if err != nil {
			t.Fatalf("parse %s: %v", p, err)
		}
		if f.Name.Name != "cac" {
			continue // e.g. an example package in the same directory
		}
		files[p] = f
	}
	if len(files) < 5 {
		t.Fatalf("parsed %d package files — the walk would be blind", len(files))
	}
	reachable := wireTypes(t, files)

	// Anonymous structs declared inside a function are not part of the surface; wireTypes only
	// resolves top-level TypeSpecs, so every name here is declarable and marshalable.
	for name, st := range reachable {
		for _, fld := range st.Fields.List {
			for _, ident := range fld.Names {
				if !ast.IsExported(ident.Name) {
					continue
				}
				if fld.Tag == nil || !strings.Contains(fld.Tag.Value, "json:") {
					t.Errorf("cac.%s.%s has no json tag — it would marshal as %q and the client "+
						"would read a Go field name", name, ident.Name, ident.Name)
				}
			}
		}
	}
	// A census, so a silently-empty walk can never read as a pass (the scan that found the two
	// untagged types below is the reason this test exists).
	t.Logf("checked %d wire types returned by VAS", len(reachable))
}

func TestFilingWireShapes(t *testing.T) {
	// Lock the exact keys the registry routes serve. These two types were declared without tags,
	// and the shape below is what the Expo/Next clients are written against.
	years, err := json.Marshal(FilingYears{Years: []string{"2023", "2024"}, CostOfFilingNaira: 16200,
		RCNumber: "RC1234567", EntityType: "company"})
	if err != nil {
		t.Fatal(err)
	}
	want := `{"years":["2023","2024"],"costOfFilingNaira":16200,"rcNumber":"RC1234567","entityType":"company"}`
	if string(years) != want {
		t.Errorf("FilingYears = %s\nwant          %s", years, want)
	}
	ack, err := json.Marshal(FilingAck{References: map[string]string{"2023": "TX1"}, TransactionRef: "TX2",
		FiledYears: []string{"2023"}, Status: "FILED", RCNumber: "RC1", EntityType: "company"})
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{`"references"`, `"transactionRef"`, `"filedYears"`, `"status"`, `"rcNumber"`, `"entityType"`} {
		if !strings.Contains(string(ack), key) {
			t.Errorf("FilingAck JSON is missing %s: %s", key, ack)
		}
	}
	if strings.Contains(string(ack), "TransactionRef") {
		t.Errorf("FilingAck still carries a Go field name: %s", ack)
	}
	// The same guard for the two types the AST walk caught after FilingYears: both are built by
	// hand (an inner envelope, or a flattening UnmarshalJSON), so their tags are free to be ours.
	comp, err := json.Marshal(BNCompliance{InnerMessage: "PROCEED_TO_FILING", Succeeded: true, Proceed: true})
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{`"innerMessage"`, `"succeeded"`, `"proceed"`, `"detail"`} {
		if !strings.Contains(string(comp), key) {
			t.Errorf("BNCompliance JSON is missing %s: %s", key, comp)
		}
	}
	shares, err := json.Marshal(SharesAck{TransactionRef: "TX", Ordinary: ShareClass{IssuedShare: 100}})
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{`"ordinary"`, `"preference"`, `"transactionRef"`} {
		if !strings.Contains(string(shares), key) {
			t.Errorf("SharesAck JSON is missing %s: %s", key, shares)
		}
	}
	// The naira/kobo boundary: the field the wire carries is NAIRA, and CostOfFilingKobo is the
	// only conversion. A client that reads cost_of_filing_naira as kobo understates the bill 100x.
	if (FilingYears{CostOfFilingNaira: 16200}).CostOfFilingKobo() != 1620000 {
		t.Error("CostOfFilingKobo must be naira x 100")
	}
	// The inbound shapes must still parse. FilingYears has a hand-written UnmarshalJSON that reads
	// CAC's own (misspelled) keys, so it is deliberately NOT the mirror of the shape we serve:
	// adding tags above must not have disturbed that reader.
	for _, inbound := range []string{
		`{"financial_year":["2024","2025"],"cost_of_filling":16200}`,
		`{"rc_number":"RC1","entity_type":"company","outstanding_years":["2022","2023"]}`,
	} {
		var got FilingYears
		if err := json.Unmarshal([]byte(inbound), &got); err != nil {
			t.Fatalf("unmarshal %s: %v", inbound, err)
		}
		if len(got.Years) != 2 {
			t.Errorf("inbound %s parsed %d years, want 2", inbound, len(got.Years))
		}
	}
	_ = reflect.TypeOf(FilingYears{})
}
