package pooling

import (
	"fmt"
	"hash/fnv"
	"math/big"
	"sort"
	"strconv"
)

var bigOne = big.NewInt(1)

// Prorate is the package's only rounding primitive: it returns
// amount*numerator/denominator rounded HALF-UP, with no intermediate overflow
// and no float. It reproduces the reference's
// `Number((a*n + d/2n) / d)` exactly (floor((a*n + floor(d/2))/d) is the same
// as q + [2r >= d] for non-negative operands), which is what every fixture row
// was generated with.
//
// WP-B/WP-D call this for commission and for a hold delta. It is exported on
// purpose: a second definition of the rounding is the failure mode D-11 exists
// to prevent.
func Prorate(amount, numerator, denominator int64) (int64, error) {
	if amount < 0 || numerator < 0 {
		return 0, newError(RuleInvalidNumber, "prorate: amount %d and numerator %d must be >= 0", amount, numerator)
	}
	if denominator < 1 {
		return 0, newError(RuleInvalidNumber, "prorate: denominator %d must be >= 1", denominator)
	}
	v, ok := mulDivHalfUp(amount, numerator, denominator)
	if !ok {
		return 0, newError(RuleInvalidNumber, "prorate(%d,%d,%d) leaves the safe kobo range", amount, numerator, denominator)
	}
	return v, nil
}

// mulDivHalfUp is Prorate without the error wrapper, ok=false on range loss.
func mulDivHalfUp(a, n, d int64) (int64, bool) {
	p := new(big.Int).Mul(big.NewInt(a), big.NewInt(n))
	q, r := new(big.Int).QuoRem(p, big.NewInt(d), new(big.Int))
	if new(big.Int).Lsh(r, 1).Cmp(big.NewInt(d)) >= 0 {
		q.Add(q, bigOne)
	}
	if !q.IsInt64() {
		return 0, false
	}
	if v := q.Int64(); v <= MaxSafeKobo {
		return v, true
	}
	return 0, false
}

// SplitFare apportion one fare across distances, in manifest order (primary
// first, then driver-approval order). Each part gets floor(F*d/S); the leftover
// kobo go to the largest remainders, and an exact remainder tie is broken by
// the earlier position in the list — i.e. by primary first, then approval
// order. That tie rule is load-bearing: fixture rows
// tiny_leg_rounding_stress and co_prime_distances differ from an unordered
// implementation by one kobo each.
//
// It refuses a zero part (reference rule ZERO_FARE): a share of 0 kobo would
// write a row the migration's due_kobo > 0 CHECK rejects.
func SplitFare(fareKobo int64, distances []int64) ([]int64, error) {
	if fareKobo < 1 || fareKobo > MaxSafeKobo {
		return nil, newError(RuleInvalidNumber, "fare %d is outside 1..%d kobo", fareKobo, MaxSafeKobo)
	}
	if len(distances) == 0 || len(distances) > MaxJoiners+1 {
		return nil, newError(RuleInvalidNumber, "%d legs is outside 1..%d", len(distances), MaxJoiners+1)
	}
	var total int64
	for _, d := range distances {
		if d < 1 || d > MaxSafeKobo {
			return nil, newError(RuleInvalidNumber, "leg distance %d is outside 1..%d m", d, MaxSafeKobo)
		}
		total += d
		if total < d || total > MaxSafeKobo {
			return nil, newError(RuleInvalidNumber, "sum of travelled distances %d exceeds the safe range", total)
		}
	}
	fd := big.NewInt(total)
	parts := make([]struct {
		base int64
		rem  *big.Int
		idx  int
	}, len(distances))
	var assigned int64
	for i, d := range distances {
		q, r := new(big.Int).QuoRem(new(big.Int).Mul(big.NewInt(fareKobo), big.NewInt(d)), fd, new(big.Int))
		parts[i] = struct {
			base int64
			rem  *big.Int
			idx  int
		}{base: q.Int64(), rem: r, idx: i}
		assigned += parts[i].base
	}
	ranked := make([]int, len(parts))
	for i := range ranked {
		ranked[i] = i
	}
	sort.SliceStable(ranked, func(a, b int) bool {
		return parts[ranked[a]].rem.Cmp(parts[ranked[b]].rem) > 0
	})
	residual := int(fareKobo - assigned)
	if residual < 0 || residual > len(parts) {
		return nil, newError(RuleZeroFare, "allocation residual %d is not in 0..%d", residual, len(parts))
	}
	out := make([]int64, len(parts))
	for i, p := range parts {
		out[i] = p.base
	}
	for _, j := range ranked[:residual] {
		out[parts[j].idx]++
	}
	for _, v := range out {
		if v < 1 {
			return nil, newError(RuleZeroFare, "fare %d kobo cannot be split across %d legs without a zero share", fareKobo, len(distances))
		}
	}
	return out, nil
}

// Quote runs the whole allocation: split F once among the APPROVED riders,
// price each joiner's bonus off their own initial charge, then charge
// commission once on gross.
//
// Invariants that hold on every returned result (see AssertInvariants):
//
//	PrimaryDueKobo + Σ joiner.ShareKobo == FareKobo
//	GrossKobo == FareKobo + Σ joiner.BonusKobo == PrimaryDueKobo + Σ joiner.DueKobo
//	NetKobo == GrossKobo - CommissionKobo
//	the primary's BonusKobo == 0
func Quote(in QuoteInput) (*QuoteResult, error) {
	if in.FareKobo < 1 || in.FareKobo > MaxSafeKobo {
		return nil, newError(RuleInvalidNumber, "fare %d is outside 1..%d kobo", in.FareKobo, MaxSafeKobo)
	}
	if in.RouteLengthM < 1 || in.RouteLengthM > MaxSafeKobo {
		return nil, newError(RuleInvalidNumber, "route length %d is outside 1..%d m", in.RouteLengthM, MaxSafeKobo)
	}
	if in.CommissionBps < 0 {
		return nil, newError(RuleInvalidNumber, "commission %d bps is negative", in.CommissionBps)
	}
	if in.CommissionBps > BpsDenominator {
		return nil, newError(RuleInvalidCommission, "commission %d bps exceeds 10000", in.CommissionBps)
	}
	bonus := in.BonusBps
	if bonus == 0 {
		bonus = BonusBps
	}
	if bonus != BonusBps {
		return nil, newError(RuleInvalidBonus, "bonus rate %d bps is not the pinned %d", bonus, BonusBps)
	}
	if len(in.Joiners) > MaxJoiners {
		return nil, newError(RuleInvalidNumber, "%d joiners exceeds the %d-seat ceiling", len(in.Joiners), MaxJoiners)
	}

	// A's distance is the whole route: the reference splits [length, ...legs].
	distances := []int64{in.RouteLengthM}
	legs := make([]Leg, 0, len(in.Joiners))
	for _, j := range in.Joiners {
		if !j.State.Contributes() {
			continue
		}
		if err := ValidateLeg(in.RouteLengthM, j.PickupM, j.DropoffM); err != nil {
			return nil, err
		}
		distances = append(distances, j.DropoffM-j.PickupM)
		legs = append(legs, j)
	}
	shares, err := SplitFare(in.FareKobo, distances)
	if err != nil {
		return nil, err
	}

	q := &QuoteResult{
		FareKobo:          in.FareKobo,
		RouteLengthM:      in.RouteLengthM,
		CommissionBps:     in.CommissionBps,
		BonusBps:          bonus,
		PrimaryDueKobo:    shares[0],
		SoloReferenceKobo: in.FareKobo,
		Contributing:      len(legs),
		Excluded:          len(in.Joiners) - len(legs),
	}
	q.Participants = make([]Share, 0, len(in.Joiners)+1)
	q.Participants = append(q.Participants, Share{
		RiderID: in.PrimaryRiderID, Role: RolePrimary, State: StateApproved, Contributes: true,
		TravelledM: in.RouteLengthM, InitialKobo: in.FareKobo,
		ShareKobo: shares[0], BonusKobo: 0, DueKobo: shares[0],
	})

	gross := shares[0]
	for i, j := range legs {
		initial, err := mulDivHalfUp(in.FareKobo, distances[i+1], in.RouteLengthM)
		if !err {
			return nil, newError(RuleInvalidNumber, "initial charge for %s left the safe kobo range", j.RiderID)
		}
		jb, err := mulDivHalfUp(initial, bonus, BpsDenominator)
		if !err {
			return nil, newError(RuleInvalidNumber, "bonus for %s left the safe kobo range", j.RiderID)
		}
		due := jb + shares[i+1]
		if due > MaxSafeKobo {
			return nil, newError(RuleInvalidNumber, "due for %s exceeds the safe kobo range", j.RiderID)
		}
		q.Participants = append(q.Participants, Share{
			RiderID: j.RiderID, Role: RoleJoiner, State: j.State, Contributes: true,
			TravelledM: distances[i+1], InitialKobo: initial,
			ShareKobo: shares[i+1], BonusKobo: jb, DueKobo: due,
		})
		q.JoinerDueKobo = append(q.JoinerDueKobo, due)
		gross += due
		if gross > MaxSafeKobo {
			return nil, newError(RuleInvalidNumber, "gross %d kobo exceeds the safe range", gross)
		}
	}
	// History rows still belong in the manifest, priced at zero.
	for _, j := range in.Joiners {
		if j.State.Contributes() {
			continue
		}
		q.Participants = append(q.Participants, Share{
			RiderID: j.RiderID, Role: RoleJoiner, State: j.State, Contributes: false,
		})
	}

	fee, ok := mulDivHalfUp(gross, in.CommissionBps, BpsDenominator)
	if !ok {
		return nil, newError(RuleInvalidNumber, "commission on gross %d left the safe kobo range", gross)
	}
	q.GrossKobo = gross
	q.CommissionKobo = fee
	q.NetKobo = gross - fee
	return q, nil
}

// PreviewQuote answers "what would this commuter pay if the driver approves
// them now" — the reference's request() trial, which is what
// POST /mobility/pools/{id}/quote and an invite resolve preview must render.
// The candidate is evaluated as if APPROVED; existing non-APPROVED rows keep
// contributing nothing. No seat is taken and no money moves.
func PreviewQuote(in QuoteInput, candidate Leg) (*QuoteResult, *Share, error) {
	candidate.State = StateApproved
	next := QuoteInput{
		FareKobo: in.FareKobo, RouteLengthM: in.RouteLengthM,
		CommissionBps: in.CommissionBps, BonusBps: in.BonusBps,
		PrimaryRiderID: in.PrimaryRiderID,
		Joiners:        append(append([]Leg{}, in.Joiners...), candidate),
	}
	q, err := Quote(next)
	if err != nil {
		return nil, nil, err
	}
	// Find the candidate by rider, scanned from the end so the leg this call appended
	// wins over an older row of the same id. A positional read is wrong: Quote lists the
	// manifest's non-contributing rows LAST (the history loop above), so on any pool that
	// already holds a PENDING/DECLINED/WITHDRAWN/VOIDED request the final entry is that
	// other rider's zero-priced row, not the candidate — which answered every second
	// join preview with UNKNOWN_MEMBER and, because a declined row is kept as history,
	// made a pool permanently unjoinable after one decline.
	last := -1
	for i := len(q.Participants) - 1; i >= 0; i-- {
		if q.Participants[i].RiderID == candidate.RiderID && q.Participants[i].Contributes {
			last = i
			break
		}
	}
	if last < 0 {
		return nil, nil, newError(RuleUnknownMember, "preview row was not allocated a seat")
	}
	sh := q.Participants[last]
	return q, &sh, nil
}

// PrimaryExcessKobo is F - share_A: the amount A's fare drops by because the
// pool filled. D-15 carries it as the rider leg of A's settlement, so WP-D
// must read it here rather than subtract kobo itself.
func (q *QuoteResult) PrimaryExcessKobo() int64 { return q.FareKobo - q.PrimaryDueKobo }

// CommissionDelta is the signed change in reserved commission when the current
// quote replaces one already held (D-16's delta rule). Positive means the
// driver must fund more before the change is admitted; negative means excess is
// released. heldKobo is trip_pools.reserved_kobo.
func (q *QuoteResult) CommissionDelta(heldKobo int64) int64 { return q.CommissionKobo - heldKobo }

// AssertInvariants proves the four fixture invariants on a built result. Call
// it at any boundary that is about to move money.
func (q *QuoteResult) AssertInvariants() error {
	var baseSum, dueSum, bonusSum int64
	for _, p := range q.Participants {
		if !p.Contributes {
			if p.ShareKobo != 0 || p.DueKobo != 0 || p.BonusKobo != 0 {
				return newError(RuleZeroFare, "non-contributing participant %s carries money", p.RiderID)
			}
			continue
		}
		if p.Role == RolePrimary {
			if p.BonusKobo != 0 {
				return newError(RuleInvalidBonus, "primary %s carries a bonus of %d", p.RiderID, p.BonusKobo)
			}
			baseSum += p.ShareKobo
			dueSum += p.DueKobo
			continue
		}
		if p.ShareKobo <= 0 || p.DueKobo <= 0 {
			return newError(RuleZeroFare, "joiner %s has a non-positive share", p.RiderID)
		}
		if p.ShareKobo+p.BonusKobo != p.DueKobo {
			return newError(RuleZeroFare, "joiner %s: base+bonus != due", p.RiderID)
		}
		baseSum += p.ShareKobo
		dueSum += p.DueKobo
		bonusSum += p.BonusKobo
	}
	if baseSum != q.FareKobo {
		return newError(RuleZeroFare, "primary+Σbase = %d, want fare %d", baseSum, q.FareKobo)
	}
	if dueSum != q.GrossKobo {
		return newError(RuleZeroFare, "primary+Σdue = %d, want gross %d", dueSum, q.GrossKobo)
	}
	if q.FareKobo+bonusSum != q.GrossKobo {
		return newError(RuleZeroFare, "fare+Σbonus = %d, want gross %d", q.FareKobo+bonusSum, q.GrossKobo)
	}
	if q.NetKobo != q.GrossKobo-q.CommissionKobo {
		return newError(RuleInvalidCommission, "net %d != gross %d - fee %d", q.NetKobo, q.GrossKobo, q.CommissionKobo)
	}
	return nil
}

// ManifestDigest is a stable hash of the allocation table, for the contract's
// PoolQuote.checksum so a client can prove which manifest it rendered.
//
// The contract names the field but never pins an algorithm (filed as
// /tmp/ride/requests/wpA-quote-checksum-hash.md), so this is the package's own
// canonical form: FNV-1a/64 over "F|D|bps|bonus|" then one
// "role,riderId,travelled,initial,base,bonus,due;" group per participant in
// participant order. Do not invent a different one — it is a comparison
// string, not a proof, and three clients must agree on it.
func (q *QuoteResult) ManifestDigest() string {
	h := fnv.New64a()
	fmt.Fprintf(h, "%d|%d|%d|%d|", q.FareKobo, q.RouteLengthM, q.CommissionBps, q.BonusBps)
	for _, p := range q.Participants {
		fmt.Fprintf(h, "%s,%s,%d,%d,%d,%d,%d;", p.Role, p.RiderID,
			p.TravelledM, p.InitialKobo, p.ShareKobo, p.BonusKobo, p.DueKobo)
	}
	return strconv.FormatUint(h.Sum64(), 16)
}

// Funded reports whether a driver wallet can carry requiredKobo, the reference's
// visible(): the balance must be a KNOWN, INTEGRAL kobo amount and at least the
// requirement. Equality is enough (fixture row available==required → visible).
//
// balanceKnown is false for "the read failed, or the value is not a whole
// number of kobo" — that fails CLOSED even when requiredKobo is 0, which is the
// row available:null, required:10000 → false. WP-B owns deciding what is
// required (D-4); this is only the comparison, so the answer is the same on
// every channel.
func Funded(availableKobo int64, balanceKnown bool, requiredKobo int64) bool {
	if !balanceKnown || requiredKobo < 0 {
		return false
	}
	return availableKobo >= requiredKobo
}

// ChecksumModulo is the sweep fixture's modulus (2^31 - 1).
const ChecksumModulo int64 = 2147483647

// ChecksumRound applies one step of the fixture's rounding checksum,
//
//	checksum = (checksum*31 + shareSum + dueSum + fee) % 2147483647
//
// over ok cases in array order (ride-pooling-sweep.json meta.checksumFormula).
// It exists here so the Go, Vitest and mobile runners fold the same three
// numbers in the same order. Every operand must be <= MaxSafeKobo, which keeps
// the sum inside int64 without a big.Int on the hot path.
func ChecksumRound(prev, shareSum, dueSum, fee int64) (int64, error) {
	if prev < 0 || prev >= ChecksumModulo {
		return 0, newError(RuleInvalidNumber, "checksum %d is not a modulus residue", prev)
	}
	for _, v := range []int64{shareSum, dueSum, fee} {
		if v < 0 || v > MaxSafeKobo {
			return 0, newError(RuleInvalidNumber, "checksum operand %d out of range", v)
		}
	}
	return (prev*31 + shareSum + dueSum + fee) % ChecksumModulo, nil
}
