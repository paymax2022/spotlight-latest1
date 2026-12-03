// The VRC (Virtual Registration Company Code) surface: /api/vas/validation/secure/*.
//
// These are the sensitive views — directors and shareholders, share capital and its
// distribution, registered charges, winding-up, and the downloadable certificate and
// status report. Every one of them takes ONLY {"vrc": "<code>"}: the code is bought or
// issued on the VAS portal against a specific RC number, which is why the collections
// carry no rc_number here and why an RC number alone can never read these records.
//
// The acquisition flow for a VRC is NOT in any of the three collections — it lives on
// the VAS portal's FAQ page (vas.oasisproducts.ng/FAQs?section=Validation), which
// serves no server-rendered text. So this file can implement the calls exactly, but
// the app cannot MINT a VRC: an operator must obtain the code (from the merchant's own
// CAC/VAS purchase, or by buying it on the account behind CAC_API_KEY) and paste it in.
// That is surfaced as ErrNeedsVRC rather than hidden behind an empty screen.
package cac

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

// ErrNeedsVRC says a capability requires a VRC the caller has not supplied. The domain
// maps it to 422 with an explanation, never to a fabricated empty record.
var ErrNeedsVRC = errors.New("cac: a VRC (Virtual Registration Company Code) is required — obtain one from CAC/VAS for this RC number")

// SecureAPI is the eight-endpoint VRC surface.
type SecureAPI interface {
	// VRCCompany is "VRC GET COMPANY": entity record plus its memorandum objectives.
	VRCCompany(ctx context.Context, vrc string) (EntityRecord, error)
	// VRCAffiliates is "VRC GET-COMPANY AFFILIATE" — directors, partners and
	// shareholders, with the corporate-affiliate cross-references. This is the
	// documented answer to "who is behind RC X", and the only one that works for
	// LIMITED_LIABILITY_PARTNERSHIP rows.
	VRCAffiliates(ctx context.Context, vrc string) (AffiliateRoster, error)
	// VRCShareCapital is "VRC-GET COMPANY SHARE CAPITAL". Documented as applicable to
	// COMPANY entity types only.
	VRCShareCapital(ctx context.Context, vrc string) (SharesCapital, error)
	// VRCShareDistribution is "VRC COMPANY SHARE DISTRIBUTION" — who holds what.
	VRCShareDistribution(ctx context.Context, vrc string) (ShareDistribution, error)
	// VRCCharges is "VRC GET-COMPANY ASSETS": the registered charges over the entity's
	// assets (type, amount, asset description, holding bank).
	VRCCharges(ctx context.Context, vrc string) (ChargeRegister, error)
	// VRCWindingUp is "VRC-GET COMPANY WINDING UP": dissolution type/stage plus the
	// gazette/publication trail.
	VRCWindingUp(ctx context.Context, vrc string) (WindingUp, error)
	// VRCCertificate downloads the certificate for the VRC's entity.
	VRCCertificate(ctx context.Context, vrc string) (Document, error)
	// VRCStatusReport downloads the comprehensive status report for the VRC's entity.
	VRCStatusReport(ctx context.Context, vrc string) (Document, error)
}

// AffiliateRoster is the VRC affiliates payload. The keys here are the response-side
// names (name/type/status), which differ from the company read's entity_* names.
type AffiliateRoster struct {
	RCNumber         string            `json:"rc_number"`
	Name             string            `json:"name"`
	Type             string            `json:"type"`
	Address          string            `json:"address"`
	RegistrationDate string            `json:"registration_date"`
	Status           string            `json:"status"`
	Affiliates       []PersonAffiliate `json:"affiliates"`
}

// ShareDistribution is the VRC share-distribution payload: the company plus one
// ShareAllocation row per holder.
type ShareDistribution struct {
	RCNumber    string            `json:"rc_number"`
	CompanyName string            `json:"company_name"`
	Holders     []ShareAllocation `json:"affiliates"`
}

// TotalShares sums the allotment so the caller can check it against share capital
// instead of trusting CAC's own consistency.
func (s ShareDistribution) TotalShares() int64 {
	var t int64
	for _, h := range s.Holders {
		t += h.SharesAllotted
	}
	return t
}

// Charge is one registered security interest. `amount` is a whole-naira figure in the
// documented sample (8000000 = "eight million naira"), so the field is named Naira.
type Charge struct {
	Type        string `json:"type"`
	AmountNaira int64  `json:"amount"`
	AmountWords string `json:"amount_in_words"`
	Asset       string `json:"asset"`
	HoldingBank string `json:"holding_bank"`
}

// ChargeRegister is the VRC assets/charges payload. CAC's own message for this route
// is "address history list by company", so the semantic is taken from the documented
// field list (charges[]), not from that string.
type ChargeRegister struct {
	RCNumber    string   `json:"rc_number"`
	CompanyName string   `json:"company_name"`
	Charges     []Charge `json:"charges"`
}

// Encumbered reports whether any charge is registered — the one bit a caller usually
// wants before extending credit.
func (c ChargeRegister) Encumbered() bool { return len(c.Charges) > 0 }

// Publication is one gazette/notices row inside a winding-up record.
type Publication struct {
	Type string `json:"type"`
	Name string `json:"name"`
	Date string `json:"date"`
	Page int    `json:"page"`
}

// WindingUp is the VRC winding-up payload. An empty Stage means CAC returned no
// dissolution record, which is the NORMAL case for a live company — it must not be
// rendered as "wound up".
type WindingUp struct {
	RCNumber     string        `json:"rc_number"`
	CompanyName  string        `json:"company_name"`
	Type         string        `json:"winding_up_type"`
	Stage        string        `json:"winding_up_stage"`
	Publications []Publication `json:"publication"`
}

// BeingWoundUp reports an in-progress or completed dissolution.
func (w WindingUp) BeingWoundUp() bool {
	switch strings.ToUpper(strings.TrimSpace(w.Stage)) {
	case "", "NONE":
		return false
	default:
		return true
	}
}

func (c *httpProvider) VRCCompany(ctx context.Context, vrc string) (EntityRecord, error) {
	if err := requireVRC(vrc); err != nil {
		return EntityRecord{}, err
	}
	var out EntityRecord
	if err := c.postVAS(ctx, securePrefix+"/company", vrcBody(vrc), &out); err != nil {
		return EntityRecord{}, err
	}
	return out, nil
}

func (c *httpProvider) VRCAffiliates(ctx context.Context, vrc string) (AffiliateRoster, error) {
	if err := requireVRC(vrc); err != nil {
		return AffiliateRoster{}, err
	}
	var out AffiliateRoster
	if err := c.postVAS(ctx, securePrefix+"/company-affiliates", vrcBody(vrc), &out); err != nil {
		return AffiliateRoster{}, err
	}
	return out, nil
}

func (c *httpProvider) VRCShareCapital(ctx context.Context, vrc string) (SharesCapital, error) {
	if err := requireVRC(vrc); err != nil {
		return SharesCapital{}, err
	}
	var out SharesCapital
	if err := c.postVAS(ctx, securePrefix+"/share-capital", vrcBody(vrc), &out); err != nil {
		return SharesCapital{}, err
	}
	return out, nil
}

func (c *httpProvider) VRCShareDistribution(ctx context.Context, vrc string) (ShareDistribution, error) {
	if err := requireVRC(vrc); err != nil {
		return ShareDistribution{}, err
	}
	var out ShareDistribution
	if err := c.postVAS(ctx, securePrefix+"/shares-distribution", vrcBody(vrc), &out); err != nil {
		return ShareDistribution{}, err
	}
	return out, nil
}

func (c *httpProvider) VRCCharges(ctx context.Context, vrc string) (ChargeRegister, error) {
	if err := requireVRC(vrc); err != nil {
		return ChargeRegister{}, err
	}
	var out ChargeRegister
	if err := c.postVAS(ctx, securePrefix+"/assets", vrcBody(vrc), &out); err != nil {
		return ChargeRegister{}, err
	}
	return out, nil
}

func (c *httpProvider) VRCWindingUp(ctx context.Context, vrc string) (WindingUp, error) {
	if err := requireVRC(vrc); err != nil {
		return WindingUp{}, err
	}
	var out WindingUp
	if err := c.postVAS(ctx, securePrefix+"/wind-up", vrcBody(vrc), &out); err != nil {
		return WindingUp{}, err
	}
	return out, nil
}

func (c *httpProvider) VRCCertificate(ctx context.Context, vrc string) (Document, error) {
	return c.vrcDocument(ctx, "certificate", vrc)
}

func (c *httpProvider) VRCStatusReport(ctx context.Context, vrc string) (Document, error) {
	return c.vrcDocument(ctx, "status-report", vrc)
}

// vrcDocument posts a VRC download endpoint and decodes the undocumented payload shape.
// The response is captured RAW (not into a struct) so decodeDocument can probe it; a
// download that yields neither a URL nor bytes is reported as an error, because a
// "certificate downloaded" verdict with no file in it is worse than a failure.
func (c *httpProvider) vrcDocument(ctx context.Context, kind, vrc string) (Document, error) {
	if err := requireVRC(vrc); err != nil {
		return Document{}, err
	}
	var raw json.RawMessage
	if err := c.postVAS(ctx, securePrefix+"/"+kind, vrcBody(vrc), &raw); err != nil {
		return Document{}, err
	}
	doc, err := decodeDocument(raw)
	if err != nil {
		return Document{}, err
	}
	if !doc.HasContent() {
		return Document{}, fmt.Errorf("cac: %s download returned no file (raw %d bytes)", kind, len(raw))
	}
	return doc, nil
}

func requireVRC(vrc string) error {
	code := strings.TrimSpace(vrc)
	if code == "" {
		return ErrNeedsVRC
	}
	if len(code) > 64 {
		return errors.New("cac: VRC is implausibly long")
	}
	return nil
}

var _ SecureAPI = (*httpProvider)(nil)
