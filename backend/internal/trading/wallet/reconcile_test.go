package wallet

import "testing"

// scanned reports a completed cross-check. Tests state it explicitly because the zero
// Pairing means "nobody looked", which must not read as healthy.
func scanned(p ...Pairing) Pairing {
	if len(p) > 0 {
		p[0].Scanned = true
		return p[0]
	}
	return Pairing{Scanned: true}
}

func TestReconcile_Consistent(t *testing.T) {
	r := Reconcile(5_000_000, 5_000_000, 4_800_000, 4_800_000, 0, scanned())
	if !r.OK || !r.UnitsOK || !r.AUMOK || !r.CashOK {
		t.Fatalf("consistent fund must reconcile: %+v", r)
	}
	if r.UnitDrift != 0 || r.AUMDriftKobo != 0 {
		t.Fatalf("no drift expected: %+v", r)
	}
}

func TestReconcile_UnitDriftHalts(t *testing.T) {
	// A single missing unit row must break reconciliation (exact match required).
	r := Reconcile(4_999_999, 5_000_000, 4_800_000, 4_800_000, 100, scanned())
	if r.OK || r.UnitsOK {
		t.Fatalf("unit drift must fail reconciliation: %+v", r)
	}
	if r.UnitDrift != -1 {
		t.Fatalf("unit drift = %d, want -1", r.UnitDrift)
	}
}

func TestReconcile_AUMWithinToleranceOK(t *testing.T) {
	// Valuation dust within tolerance is acceptable.
	r := Reconcile(1_000_000, 1_000_000, 1_000_002, 1_000_000, 5, scanned())
	if !r.OK || !r.AUMOK {
		t.Fatalf("AUM within tolerance must reconcile: %+v", r)
	}
	if r.AUMDriftKobo != 2 {
		t.Fatalf("AUM drift = %d, want 2", r.AUMDriftKobo)
	}
}

func TestReconcile_AUMBeyondToleranceHalts(t *testing.T) {
	r := Reconcile(1_000_000, 1_000_000, 1_050_000, 1_000_000, 5, scanned())
	if r.OK || r.AUMOK {
		t.Fatalf("AUM beyond tolerance must fail reconciliation: %+v", r)
	}
	if r.AUMDriftKobo != 50_000 {
		t.Fatalf("AUM drift = %d, want 50_000", r.AUMDriftKobo)
	}
}

func TestReconcile_UnbackedMintHaltsAlone(t *testing.T) {
	// The axis this PR adds: units and AUM both read clean, and the fund was never
	// funded. If OK does not go false here, the cash pairing is decoration.
	r := Reconcile(1_000_000, 1_000_000, 1_000_000, 1_000_000, 0, scanned(Pairing{MintsUnbacked: 1}))
	if r.OK || r.CashOK {
		t.Fatalf("a settled subscribe with no cash leg must halt reconciliation: %+v", r)
	}
	if !r.UnitsOK || !r.AUMOK {
		t.Fatalf("the other axes are intact and must report so: %+v", r)
	}
}

func TestReconcile_UnrunScanFailsClosed(t *testing.T) {
	// Pairing{} means nobody scanned. This is the Inputs.Circuit trap in miniature: a
	// guard field no caller populates reads as a pass and keeps its unit test green.
	r := Reconcile(1_000_000, 1_000_000, 1_000_000, 1_000_000, 0, Pairing{})
	if r.OK || r.CashOK {
		t.Fatalf("an unrun pairing scan must never report the fund as reconciled: %+v", r)
	}
}

func TestReconcile_PairingDetailReachesCaller(t *testing.T) {
	p := Pairing{UnpostedObligations: 2, OrphanLegs: 1, OrphanKobo: -500}
	r := Reconcile(1_000_000, 1_000_000, 1_000_000, 1_000_000, 0, scanned(p))
	if r.OK || !r.UnitsOK {
		t.Fatalf("pairing drift must flip the verdict: %+v", r)
	}
	if r.UnpostedObligations != 2 || r.OrphanLegs != 1 || r.OrphanKobo != -500 {
		t.Fatalf("pairing detail must reach the caller for triage: %+v", r)
	}
}
