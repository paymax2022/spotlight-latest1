package pooling

import (
	"encoding/json"
	"fmt"
	"testing"
)

// ride-pooling-sweep.json is 1,000 deterministic cases with per-case expected
// outputs plus the aggregate checksum (design §8). WP-A must replay every row
// individually AND recompute the checksum: the per-case assert catches a local
// bug, the checksum catches a systematic one that cancels inside a sum.
//
// Each ok fare row also carries `initial`, so every case re-derives the whole
// rounding chain through Prorate (see pinRoundingChain): the half-up rule is
// pinned 1,000 times, not only by the 20 golden rows.

type sweepCase struct {
	I             int       `json:"i"`
	Solo          int64     `json:"solo"`
	Length        int64     `json:"length"`
	CommissionBps int64     `json:"commissionBps"`
	Riders        []fxRider `json:"riders"`
	Outcome       string    `json:"outcome"`

	Primary  int64    `json:"primary"`
	Gross    int64    `json:"gross"`
	Fee      int64    `json:"fee"`
	Net      int64    `json:"net"`
	ShareSum int64    `json:"shareSum"`
	DueSum   int64    `json:"dueSum"`
	Fares    []fxFare `json:"fares"`
}

type sweepFile struct {
	Meta struct {
		Note       string `json:"note"`
		Seed       int64  `json:"seed"`
		Iterations int    `json:"iterations"`
		OK         int    `json:"ok"`
		ErrorCases int    `json:"errorCases"`
		NoValidLeg int    `json:"noValidLeg"`
		Checksum   int64  `json:"checksum"`
	} `json:"meta"`
	Cases []sweepCase `json:"cases"`
}

func loadSweep(t *testing.T) *sweepFile {
	t.Helper()
	var s sweepFile
	loadJSON(t, sweepRel, &s)
	if len(s.Cases) != 1000 {
		t.Fatalf("%s: expected 1000 cases, got %d", sweepRel, len(s.Cases))
	}
	if s.Meta.Checksum != 1488749885 {
		t.Fatalf("%s: meta.checksum = %d, want 1488749885", sweepRel, s.Meta.Checksum)
	}
	return &s
}

// TestSweep_EveryCase replays all 1,000 rows with per-field equality.
func TestSweep_EveryCase(t *testing.T) {
	s := loadSweep(t)
	var ok, errored int
	var chainRows int
	for _, c := range s.Cases {
		c := c
		t.Run(fmt.Sprintf("case%04d", c.I), func(t *testing.T) {
			switch c.Outcome {
			case "error":
				errored++
				if _, err := Quote(inputFor(fxInput{
					Solo: c.Solo, Length: c.Length, CommissionBps: c.CommissionBps, Riders: c.Riders,
				})); err == nil {
					t.Errorf("case %d: outcome=error but Quote succeeded", c.I)
				}
				return
			case "no_valid_leg":
				// The generator skipped this case before calling quote(), so it
				// carries no expectations. An empty commuter set is the solo
				// shape, which the engine must still price (fixture row
				// solo_no_joiners) — the refusal the note asks for is the
				// caller's "no joiners at all" check, not Quote's.
				if len(c.Riders) != 0 || c.Fares != nil {
					t.Errorf("case %d: no_valid_leg row is not an empty set", c.I)
				}
				return
			case "ok":
			default:
				t.Fatalf("case %d: unknown outcome %q", c.I, c.Outcome)
			}
			ok++
			got, err := Quote(inputFor(fxInput{
				Solo: c.Solo, Length: c.Length, CommissionBps: c.CommissionBps, Riders: c.Riders,
			}))
			if err != nil {
				t.Fatalf("case %d: %v", c.I, err)
			}
			if got.PrimaryDueKobo != c.Primary {
				t.Fatalf("case %d: primary = %d, want %d", c.I, got.PrimaryDueKobo, c.Primary)
			}
			if len(got.Participants) != len(c.Fares)+1 {
				t.Fatalf("case %d: %d participants, want %d", c.I, len(got.Participants), len(c.Fares)+1)
			}
			for i, w := range c.Fares {
				p := got.Participants[i+1]
				if p.ShareKobo != w.Base {
					t.Errorf("case %d: fare[%d].base = %d, want %d", c.I, i, p.ShareKobo, w.Base)
				}
				if p.BonusKobo != w.Bonus {
					t.Errorf("case %d: fare[%d].bonus = %d, want %d", c.I, i, p.BonusKobo, w.Bonus)
				}
				if p.DueKobo != w.Due {
					t.Errorf("case %d: fare[%d].due = %d, want %d", c.I, i, p.DueKobo, w.Due)
				}
				// The whole rounding chain, recomputed from the fixture's own
				// inputs through the package's own Prorate, per fare row:
				// initial = Prorate(F, d, D) -> bonus = Prorate(initial, 2000,
				// 10000) -> due = base + bonus. Before the fixture carried
				// `initial` the 1,000 randomised cases pinned only
				// due == base + bonus, so the half-up rule rested on 20 golden
				// rows. Asserting the chain here is what makes every case a
				// rounding test.
				chainRows += pinRoundingChain(t, c.I, i, c, w, p)
			}
			if got.GrossKobo != c.Gross {
				t.Errorf("case %d: gross = %d, want %d", c.I, got.GrossKobo, c.Gross)
			}
			if got.CommissionKobo != c.Fee {
				t.Errorf("case %d: fee = %d, want %d", c.I, got.CommissionKobo, c.Fee)
			}
			if got.NetKobo != c.Net {
				t.Errorf("case %d: net = %d, want %d", c.I, got.NetKobo, c.Net)
			}
			// The generator's own aggregates, recomputed from our numbers.
			var shareSum, dueSum int64 = got.PrimaryDueKobo, got.PrimaryDueKobo
			for _, p := range got.Participants[1:] {
				shareSum += p.ShareKobo
				dueSum += p.DueKobo
			}
			if shareSum != c.ShareSum {
				t.Errorf("case %d: shareSum = %d, want %d", c.I, shareSum, c.ShareSum)
			}
			if dueSum != c.DueSum {
				t.Errorf("case %d: dueSum = %d, want %d", c.I, dueSum, c.DueSum)
			}
			if shareSum != c.Solo {
				t.Errorf("case %d: shares %d != fare %d", c.I, shareSum, c.Solo)
			}
			if err := got.AssertInvariants(); err != nil {
				t.Errorf("case %d: %v", c.I, err)
			}
		})
	}
	if ok != s.Meta.OK {
		t.Errorf("replayed %d ok cases, fixture meta says %d", ok, s.Meta.OK)
	}
	if errored != s.Meta.ErrorCases {
		t.Errorf("%d error-expecting cases, meta.errorCases %d", errored, s.Meta.ErrorCases)
	}
	t.Logf("sweep: %d ok cases replayed field-by-field, %d error, %d no_valid_leg", ok, errored, s.Meta.NoValidLeg)
	t.Logf("sweep: %d fare rows pinned through Prorate (initial -> bonus -> due) across %d ok cases", chainRows, ok)
}

// pinRoundingChain re-derives one fixture fare row from that case's OWN inputs
// using the package's exported rounding primitive, then compares the result with
// both the fixture and the engine's Share:
//
//	initial = Prorate(F, d, D)
//	bonus   = Prorate(initial, BonusBps, BpsDenominator)
//	due     = base + bonus
//
// The fixture rows now carry `initial` (meta.note), which is what lets all 1,000
// randomised cases test the half-up rule instead of only the 20 golden rows:
// without it the replay could only check due == base + bonus, an identity that
// holds for floor, half-up and half-down alike. Any change of the rounding rule
// breaks `initial` or `bonus` here, so a case fails its own subtest rather than
// hiding inside an aggregate. It returns 1 when the row was pinned, so the
// caller can report coverage of the chain over the 1,000 cases.
func pinRoundingChain(t *testing.T, caseIdx, fareIdx int, c sweepCase, w fxFare, p Share) int {
	t.Helper()
	leg := c.Riders[fareIdx]
	dist := leg.End - leg.Start
	if p.TravelledM != dist {
		t.Fatalf("case %d: fare[%d].travelledM = %d, fixture leg %d..%d says %d",
			caseIdx, fareIdx, p.TravelledM, leg.Start, leg.End, dist)
	}
	if w.Initial < 1 {
		t.Fatalf("case %d: fare[%d].initial = %d; every ok row must carry the pre-bonus charge",
			caseIdx, fareIdx, w.Initial)
	}
	initial, err := Prorate(c.Solo, dist, c.Length)
	if err != nil {
		t.Fatalf("case %d: Prorate(%d,%d,%d): %v", caseIdx, c.Solo, dist, c.Length, err)
	}
	if initial != w.Initial {
		t.Fatalf("case %d: Prorate(%d,%d,%d) = %d, fixture initial %d",
			caseIdx, c.Solo, dist, c.Length, initial, w.Initial)
	}
	if p.InitialKobo != w.Initial {
		t.Fatalf("case %d: fare[%d].InitialKobo = %d, fixture initial %d",
			caseIdx, fareIdx, p.InitialKobo, w.Initial)
	}
	bonus, err := Prorate(initial, BonusBps, BpsDenominator)
	if err != nil {
		t.Fatalf("case %d: Prorate(%d,%d,%d): %v", caseIdx, initial, BonusBps, BpsDenominator, err)
	}
	if bonus != w.Bonus {
		t.Fatalf("case %d: Prorate(%d,%d,%d) = %d, fixture bonus %d",
			caseIdx, initial, BonusBps, BpsDenominator, bonus, w.Bonus)
	}
	if p.BonusKobo != w.Bonus {
		t.Fatalf("case %d: fare[%d].BonusKobo = %d, fixture bonus %d",
			caseIdx, fareIdx, p.BonusKobo, w.Bonus)
	}
	if w.Base+bonus != w.Due {
		t.Fatalf("case %d: fare[%d].base %d + bonus %d != due %d",
			caseIdx, fareIdx, w.Base, bonus, w.Due)
	}
	return 1
}

// TestSweep_RoundingChecksum is D-11's executable half: the recorded aggregate
// over the same rows, folded in array order.
func TestSweep_RoundingChecksum(t *testing.T) {
	s := loadSweep(t)
	if got := s.Meta.Checksum; got != 1488749885 {
		t.Fatalf("fixture meta.checksum = %d, want 1488749885", got)
	}
	var g golden
	loadJSON(t, goldenRel, &g)
	if g.Sweep.Checksum != s.Meta.Checksum {
		t.Fatalf("golden sweep.checksum %d != sweep meta.checksum %d", g.Sweep.Checksum, s.Meta.Checksum)
	}

	checksum := int64(0)
	counted := 0
	for _, c := range s.Cases {
		if c.Outcome != "ok" {
			continue
		}
		got, err := Quote(inputFor(fxInput{
			Solo: c.Solo, Length: c.Length, CommissionBps: c.CommissionBps, Riders: c.Riders,
		}))
		if err != nil {
			t.Fatalf("case %d: %v", c.I, err)
		}
		var shareSum, dueSum int64 = got.PrimaryDueKobo, got.PrimaryDueKobo
		for _, p := range got.Participants[1:] {
			shareSum += p.ShareKobo
			dueSum += p.DueKobo
		}
		checksum, err = ChecksumRound(checksum, shareSum, dueSum, got.CommissionKobo)
		if err != nil {
			t.Fatalf("case %d: %v", c.I, err)
		}
		counted++
	}
	if counted != 1000 {
		t.Errorf("folded %d cases, want 1000", counted)
	}
	if checksum != 1488749885 {
		t.Errorf("recomputed checksum = %d, want 1488749885", checksum)
	} else {
		t.Logf("checksum recomputed over %d ok rows: %d (matches the golden fixture)", counted, checksum)
	}
}

// TestChecksumRound_MatchesTheRecordedFold checks the exported fold against the
// fixture's own aggregate without going through Quote, so a broken engine cannot
// make both sides agree by moving together.
func TestChecksumRound_MatchesTheRecordedFold(t *testing.T) {
	s := loadSweep(t)
	checksum := int64(0)
	var err error
	for _, c := range s.Cases {
		if c.Outcome != "ok" {
			continue
		}
		checksum, err = ChecksumRound(checksum, c.ShareSum, c.DueSum, c.Fee)
		if err != nil {
			t.Fatalf("case %d: %v", c.I, err)
		}
	}
	if checksum != s.Meta.Checksum {
		t.Errorf("fold over the fixture's own aggregates = %d, recorded %d", checksum, s.Meta.Checksum)
	}
	if _, err := ChecksumRound(ChecksumModulo, 1, 1, 1); err == nil {
		t.Error("ChecksumRound accepted a residue outside the modulus")
	}
	var raw struct {
		Cases []json.RawMessage `json:"cases"`
	}
	loadJSON(t, sweepRel, &raw)
	if len(raw.Cases) != len(s.Cases) {
		t.Fatalf("case count disagreement: %d vs %d", len(raw.Cases), len(s.Cases))
	}
}
