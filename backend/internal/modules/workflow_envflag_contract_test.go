package modules_test

// Contract test, same family as envflag_contract_test.go (AUD-OPS-001) and one
// artifact further out. That test proves the *database* registry's env_flag rows
// name flags the Go binary reads. This one proves the same about the three
// Railway lanes that WRITE those flags — staging-module-flags.yml,
// development-module-flags.yml and prod-module-flags.yml — because a lane is the
// only repeatable way to set the Go plane's gates, and nothing connected its
// written names to the code that consumes them.
//
// Why the gap matters: `modules.NewService` gates a mount on the literal string
// "true" (`os.Getenv(envFlag) == "true"`), so a name no code reads is not an
// error — the write succeeds, the lane's own read-back step asserts the exact
// string it just wrote and passes, CI is green, and the module stays disabled.
// staging-module-flags.yml's header describes this failure from live experience:
// "flags defaults to false … every check reported success" while the tiles were
// gone, and "the list below was not a description of reality: reprovision the
// service from this workflow's output and the entire health surface disappears".
//
// Measured on main at the time this test was written, three names in the staging
// lane's `set-flags` job (SERVICE: backend) are read by no Go code, and each is a
// BFF-plane name that happens to sit one letter away from the Go name that gates
// the same module:
//
//	FEATURE_ASSOCIATION_ENABLED  (BFF)  vs  FEATURE_ASSOCIATIONS_ENABLED  (Go mount)
//	FEATURE_KYC_ENABLED          (BFF)  vs  FEATURE_KYC_VERIFY_ENABLED    (Go mount)
//	FEATURE_UTILITY_PAYMENTS_ENABLED (BFF only; the Go mount and the registry row
//	                                  for utilityPayments both use …_BILLS…, which
//	                                  the same job already writes)
//
// Both correct Go names are live on the staging and production backends today —
// set by hand, not by the lane — so this is a reprovision landmine rather than a
// present outage. That is exactly the class the read-back step cannot see.
//
// Scoping is per service, not per file: the staging lane has a second job that
// writes to frontend-web, where the BFF's own names ARE the right thing to write.
// A rule that only asked "is this name read anywhere" would pass the three above
// (all three are read by frontend-web/src/lib/feature-flags.ts) and prove nothing.

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"testing"
)

// lanes are the workflows that write module flags to Railway services.
var lanes = []string{
	".github/workflows/staging-module-flags.yml",
	".github/workflows/development-module-flags.yml",
	".github/workflows/prod-module-flags.yml",
}

// Minimum literals the parser must find before it is allowed to report success.
// Same "the test stopped checking anything" guard the sibling registry test uses:
// a silently empty scan is indistinguishable from a passing one.
const minWorkflowLiterals = 40

var (
	// `FEATURE_X=true \` / `FEATURE_X=false` on their own line — the shape every
	// `railway variable set` argument list in these lanes uses. A leading `#`
	// cannot match, so prose examples in the comments are not findings.
	writeLitRe = regexp.MustCompile(`^\s*((?:FEATURE_|VOTES_BRIDGE_)[A-Z0-9_]+)=(?:true|false)\s*\\?\s*$`)
	// Same, but written on the `railway variable set` line itself (the lane's
	// FEATURE_MODULE_GATE_ENFORCE step is a one-liner). Comments are skipped by the
	// scanner, so prose cannot be mistaken for a write.
	inlineWriteRe = regexp.MustCompile(`((?:FEATURE_|VOTES_BRIDGE_)[A-Z0-9_]+)=(?:true|false)`)
	// Two-space-indented job key under `jobs:`.
	jobRe = regexp.MustCompile(`^  ([A-Za-z0-9_-]+):\s*$`)
	// Six-space-indented SERVICE in a job's `env:` block.
	serviceRe = regexp.MustCompile(`^\s{6}SERVICE:\s*(\S+)\s*$`)
	// The development lane's operator vocabulary: `const ALLOWED = new Set([...])`
	// and the `default:` of its `flags` input. Both hold bare names (KYC_VERIFY)
	// that the lane turns into FEATURE_<name>_ENABLED.
	allowedBlockRe = regexp.MustCompile(`(?s)const ALLOWED = new Set\(\[(.*?)\]\);`)
	bareNameRe     = regexp.MustCompile(`"([A-Z0-9_]+)"`)
	defaultListRe  = regexp.MustCompile(`default: '([^']+)'`)

	// BFF accessor names: envFlag('X') / envFlagDefaultTrue('X').
	bffReadRe = regexp.MustCompile(`envFlag(?:DefaultTrue)?\('([A-Z0-9_]+)'\)`)
)

type flagWrite struct {
	file, job, service, name string
}

// collectWrites returns every literal FEATURE_*=/VOTES_BRIDGE_*= write in each
// lane, tagged with the job and the Railway service that job targets.
func collectWrites(t *testing.T) []flagWrite {
	t.Helper()
	root := repoRoot(t)
	var out []flagWrite
	for _, rel := range lanes {
		body, err := os.ReadFile(filepath.Join(root, rel))
		if err != nil {
			t.Fatalf("read %s: %v — the lane cannot be checked, so parity is unprovable", rel, err)
		}
		if len(body) == 0 {
			t.Fatalf("%s is empty — nothing to check", rel)
		}
		job, service := "(none)", ""
		inJobs := false
		for _, line := range strings.Split(string(body), "\n") {
			if strings.HasPrefix(line, "jobs:") {
				inJobs = true
				continue
			}
			if inJobs && strings.HasPrefix(line, "on:") {
				inJobs = false
			}
			if m := jobRe.FindStringSubmatch(line); m != nil && inJobs {
				job, service = m[1], ""
				continue
			}
			if m := serviceRe.FindStringSubmatch(line); m != nil {
				service = m[1]
				continue
			}
			if strings.HasPrefix(strings.TrimSpace(line), "#") {
				continue
			}
			if m := writeLitRe.FindStringSubmatch(line); m != nil {
				out = append(out, flagWrite{file: rel, job: job, service: service, name: m[1]})
				continue
			}
			// Names written on the command line itself (`railway variable set FEATURE_X=true`).
			if strings.Contains(line, "railway variable set") {
				for _, m := range inlineWriteRe.FindAllStringSubmatch(line, -1) {
					out = append(out, flagWrite{file: rel, job: job, service: service, name: m[1]})
				}
			}
		}
	}
	if len(out) < minWorkflowLiterals {
		t.Fatalf("found only %d literal flag writes across %d lanes — the parser stopped checking anything",
			len(out), len(lanes))
	}
	return out
}

// bffDeclaredNames reads the same accessor surface scripts/ci/check-prod-flag-parity.sh
// derives for the web plane.
func bffDeclaredNames(t *testing.T) map[string]bool {
	t.Helper()
	body, err := os.ReadFile(filepath.Join(repoRoot(t), "frontend-web", "src", "lib", "feature-flags.ts"))
	if err != nil {
		t.Fatalf("read feature-flags.ts: %v — the BFF gate surface cannot be derived", err)
	}
	names := map[string]bool{}
	for _, m := range bffReadRe.FindAllStringSubmatch(string(body), -1) {
		names[m[1]] = true
	}
	if len(names) == 0 {
		t.Fatal("found no envFlag('…') accessor in feature-flags.ts — the derivation stopped working")
	}
	return names
}

// The rule: a name written to a service must be a name that service's code reads.
func TestWorkflowFlagWrites_ReadByTheTargetService(t *testing.T) {
	goNames := declaredEnvNames(t)
	if len(goNames) == 0 {
		t.Fatal("no backend env reads found — declaredEnvNames stopped working")
	}
	bffNames := bffDeclaredNames(t)

	writes := collectWrites(t)
	var bad []string
	seen := map[string]bool{}
	for _, w := range writes {
		var ok bool
		var plane string
		switch {
		case w.service == "backend":
			plane, ok = "the Go backend", goNames[w.name]
		case strings.HasPrefix(w.service, "frontend"):
			plane, ok = "the "+w.service+" BFF", bffNames[w.name]
		default:
			t.Errorf("%s job %q writes %s but declares no SERVICE the test understands (%q)",
				w.file, w.job, w.name, w.service)
			continue
		}
		if !ok {
			key := w.file + "|" + w.name
			if !seen[key] {
				seen[key] = true
				bad = append(bad, fmt.Sprintf("%s [%s job %s] %s — read by no code in %s",
					filepath.Base(w.file), w.service, w.job, w.name, plane))
			}
		}
	}
	if len(bad) > 0 {
		sort.Strings(bad)
		t.Errorf("%d flag write(s) name a variable the target service never reads, so the write is inert "+
			"while the lane and its read-back step report success. Either correct the name to the one the "+
			"code reads, or move it to the job that writes the plane which does read it:\n  %s",
			len(bad), strings.Join(bad, "\n  "))
	}
}

// The development lane takes a comma-separated input, so its vocabulary lives in
// two places in the YAML: the ALLOWED set (what the operator may ask for) and the
// default list (what a plain dispatch writes). A dead name there is a flag nobody
// can ever turn on from that lane, and the lane's own "Not on the allowlist"
// refusal makes it look intentional.
func TestDevelopmentLaneVocabulary_ReadByTheGoBackend(t *testing.T) {
	rel := ".github/workflows/development-module-flags.yml"
	body, err := os.ReadFile(filepath.Join(repoRoot(t), rel))
	if err != nil {
		t.Fatalf("read %s: %v", rel, err)
	}
	src := string(body)
	goNames := declaredEnvNames(t)

	m := allowedBlockRe.FindStringSubmatch(src)
	if m == nil {
		t.Fatalf("%s no longer contains `const ALLOWED = new Set([...])` — the lane was restructured and this guard needs updating", rel)
	}
	allowed := bareNameRe.FindAllStringSubmatch(m[1], -1)
	if len(allowed) == 0 {
		t.Fatalf("the ALLOWED set in %s parsed to zero names", rel)
	}

	d := defaultListRe.FindStringSubmatch(src)
	if d == nil {
		t.Fatalf("%s has no `default:` for its flags input — the default vocabulary cannot be checked", rel)
	}
	defaults := strings.Split(d[1], ",")

	check := func(list []string, whence string) {
		for _, raw := range list {
			name := strings.ToUpper(strings.TrimSpace(raw))
			if name == "" {
				continue
			}
			env := "FEATURE_" + name + "_ENABLED"
			if !goNames[env] {
				t.Errorf("%s %q asks for %s, which the Go backend never reads", whence, name, env)
			}
		}
	}

	var allowedNames []string
	for _, a := range allowed {
		allowedNames = append(allowedNames, a[1])
	}
	check(allowedNames, "the ALLOWED set in "+filepath.Base(rel))
	check(defaults, "the default list in "+filepath.Base(rel))
}
