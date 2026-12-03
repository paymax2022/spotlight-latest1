// Transport and vocabulary shared by the full CAC VAS endpoint surface.
//
// The published collections (VAS Validation API, Business Name Registration API,
// LLC Registration API) agree on three things this file encodes once:
//
//  1. Every path is rooted at {origin}/api/vas/... — the configured base URL is an
//     ORIGIN (https://vasapp.cac.gov.ng), not an /api prefix.
//  2. Every request authenticates with the X_API_KEY header (see sign in cac.go).
//  3. Most responses are wrapped in {statusCode,status,message,success,count,data},
//     but the LLC submit and receipt endpoints return a BARE object. do() therefore
//     falls back to decoding the whole body when no envelope key is present.
package cac

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
)

// Path prefixes taken verbatim from the three collections. apiPrefix (the
// validation root) is declared in cac.go next to VerifyEntity.
//
// aiPrefix already carries the "memorandum-object" segment: the documented routes are
// /api/vas/ai/memorandum-object/{generate,analyse}-objects, so callers append only the
// last segment. (Appending it again produces a doubled path the gateway answers 404.)
const (
	vasPrefix        = "/api/vas"
	enginePrefix     = vasPrefix + "/engine"
	llcPrefix        = vasPrefix + "/llc"
	portalPrefix     = vasPrefix + "/portal/user/status"
	aiPrefix         = vasPrefix + "/ai/memorandum-object"
	securePrefix     = apiPrefix + "/secure"
	openSearchPrefix = apiPrefix + "/open-search"
)

// ErrNotFound means CAC answered "not found" for an entity the caller named. It is
// a NEGATIVE answer about the subject, not a failure of the integration, so the
// domain maps it to 404 instead of 502. It is produced only from a documented 400
// body ({"statusCode":400,"message":"company not found","success":false}); an HTTP
// 404 stays a provider error because it is also what a misconfigured base URL or an
// unentitled service produces, and reporting that as "this business does not exist"
// would be a serious wrong answer.
var ErrNotFound = errors.New("cac: entity not found in the CAC registry")

// VASEntityType is the documented `entity_type` enum. The collections list it in
// the request contract as exactly:
// COMPANY, BUSINESS_NAME, LIMITED_PARTNERSHIP, LIMITED_LIABILITY_PARTNERSHIP
// (and INCORPORATED_TRUSTEE on the validation samples). Note the RESPONSE side uses
// a different vocabulary ("BUSINESS_NAME_FIRM", "BUSINESS NAME"), so inbound values
// are never validated against this enum — only outbound ones are.
type VASEntityType string

const (
	VASCompany                     VASEntityType = "COMPANY"
	VASBusinessName                VASEntityType = "BUSINESS_NAME"
	VASLimitedPartnership          VASEntityType = "LIMITED_PARTNERSHIP"
	VASLimitedLiabilityPartnership VASEntityType = "LIMITED_LIABILITY_PARTNERSHIP"
	VASIncorporatedTrustee         VASEntityType = "INCORPORATED_TRUSTEE"
)

// String implements fmt.Stringer so the enum can be interpolated into payloads.
func (t VASEntityType) String() string { return string(t) }

// Valid reports whether t is one of the documented entity types.
func (t VASEntityType) Valid() bool {
	switch t {
	case VASCompany, VASBusinessName, VASLimitedPartnership, VASLimitedLiabilityPartnership, VASIncorporatedTrustee:
		return true
	}
	return false
}

// ErrBadEntityType is returned when a caller supplies an entity type CAC does not
// document. Surfaced as 422 by the domain.
var ErrBadEntityType = errors.New("cac: unsupported entity_type")

// ParseVASEntityType normalises the many spellings the app and CAC use into the
// documented enum: the legacy domain values ("business_name", "company",
// "incorporated_trustee"), the display forms ("BN", "RC"), and abbreviations for the
// partnership types. It is deliberately strict — a typo must not silently become
// COMPANY and return a confident wrong record.
func ParseVASEntityType(raw string) (VASEntityType, error) {
	k := strings.TrimSpace(raw)
	if k == "" {
		return "", fmt.Errorf("%w: empty", ErrBadEntityType)
	}
	compact := strings.NewReplacer(" ", "", "_", "", "-", "").Replace(strings.ToUpper(k))
	switch compact {
	case "COMPANY", "LTD", "LIMITED", "RC", "RCC":
		return VASCompany, nil
	case "BUSINESSNAME", "BN", "BUSINESSNAMEFIRM", "BUSINESSNAMESOLE", "PROPRIETORSHIP", "SOLEPROPRIETORSHIP":
		return VASBusinessName, nil
	case "LIMITEDPARTNERSHIP", "LP":
		return VASLimitedPartnership, nil
	case "LIMITEDLIABILITYPARTNERSHIP", "LLP":
		return VASLimitedLiabilityPartnership, nil
	case "INCORPORATEDTRUSTEE", "IT", "TRUSTEE":
		return VASIncorporatedTrustee, nil
	}
	return "", fmt.Errorf("%w: %q", ErrBadEntityType, raw)
}

// PriorityType narrows the "which name may we take" question that CAC answers for a
// proposed business name (used by the BN compliance and availability paths).
type PriorityType string

const (
	PriorityGeneral       PriorityType = "GENERAL"
	PriorityEmergency     PriorityType = "EMERGENCY"
	PriorityVeryEmergency PriorityType = "VERY_EMERGENCY"
)

// Document is a CAC-issued file: an inked certificate, a status report, a MEMART, or
// an acknowledgment letter. The collections document the REQUEST for every download
// endpoint but not the response body, so the raw `data` is preserved and candidate
// field names are probed. Callers must treat an empty Document (no URL, no bytes) as
// "CAC returned something we could not read" and surface Raw in the operator log —
// silently returning a blank certificate is how a merchant ends up with no document.
type Document struct {
	URL      string          `json:"url,omitempty"`
	Base64   string          `json:"base64,omitempty"`
	FileName string          `json:"fileName,omitempty"`
	MimeType string          `json:"mimeType,omitempty"`
	Raw      json.RawMessage `json:"raw,omitempty"`
}

// HasContent reports whether anything usable came back.
func (d Document) HasContent() bool { return d.URL != "" || d.Base64 != "" }

// decodeDocument reads a CAC download payload. It accepts:
//   - a bare JSON string (a URL, or the base64 body itself)
//   - an object with a URL-ish key or a base64-ish key
//   - an object whose only string value is a http(s) URL (unknown future shape)
func decodeDocument(raw json.RawMessage) (Document, error) {
	doc := Document{Raw: raw}
	if len(raw) == 0 || string(raw) == "null" {
		return doc, nil
	}
	// Bare string form.
	var s string
	if err := json.Unmarshal(raw, &s); err == nil {
		if looksLikeURL(s) {
			doc.URL = s
		} else {
			doc.Base64 = s
		}
		return doc, nil
	}
	var obj map[string]json.RawMessage
	if err := json.Unmarshal(raw, &obj); err != nil {
		return doc, fmt.Errorf("cac: decode document payload: %w", err)
	}
	doc.URL = firstString(obj, "url", "downloadUrl", "download_url", "fileUrl", "file_url",
		"documentUrl", "certificateUrl", "certificate_url", "pdfUrl", "link", "presignedUrl", "signedUrl")
	doc.Base64 = firstString(obj, "base64", "file", "content", "document", "certificate",
		"pdf", "data", "fileContent", "base64String")
	doc.FileName = firstString(obj, "fileName", "file_name", "name", "documentName")
	doc.MimeType = firstString(obj, "mimeType", "mime_type", "contentType", "content_type")
	if doc.URL == "" && doc.Base64 == "" {
		// Unknown shape: take the first http(s) string we can find, else keep raw.
		for _, v := range obj {
			var val string
			if json.Unmarshal(v, &val) == nil && looksLikeURL(val) {
				doc.URL = val
				break
			}
		}
	}
	// A "URL" that is actually a base64 PDF is common in this API family.
	if doc.Base64 != "" && looksLikeURL(doc.Base64) && doc.URL == "" {
		doc.URL, doc.Base64 = doc.Base64, ""
	}
	return doc, nil
}

func looksLikeURL(s string) bool {
	s = strings.TrimSpace(s)
	return strings.HasPrefix(s, "http://") || strings.HasPrefix(s, "https://")
}

// firstString returns the first key in obj whose value decodes to a non-empty string.
func firstString(obj map[string]json.RawMessage, keys ...string) string {
	for _, k := range keys {
		v, ok := obj[k]
		if !ok {
			continue
		}
		var s string
		if json.Unmarshal(v, &s) == nil && strings.TrimSpace(s) != "" {
			return strings.TrimSpace(s)
		}
	}
	return ""
}

// call is the one transport for the extended surface: it signs, sends an optional
// JSON body and query string, unwraps the envelope, and decodes into dst.
func (c *httpProvider) call(ctx context.Context, method, path string, query url.Values, body, dst any) error {
	target := c.baseURL + path
	if len(query) > 0 {
		target += "?" + query.Encode()
	}
	var raw []byte
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return fmt.Errorf("cac: marshal request: %w", err)
		}
		raw = b
	}
	req, err := http.NewRequestWithContext(ctx, method, target, bytes.NewReader(raw))
	if err != nil {
		return err
	}
	if raw != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	c.sign(req, raw)
	return c.do(req, dst)
}

func (c *httpProvider) postVAS(ctx context.Context, path string, body, dst any) error {
	return c.call(ctx, http.MethodPost, path, nil, body, dst)
}

func (c *httpProvider) getVAS(ctx context.Context, path string, dst any) error {
	return c.call(ctx, http.MethodGet, path, nil, nil, dst)
}

// vrcBody is the single documented input for every /validation/secure/* endpoint.
func vrcBody(vrc string) map[string]any { return map[string]any{"vrc": strings.TrimSpace(vrc)} }

// refPath escapes a transaction reference that is interpolated into a URL path. A
// reference comes from user input on the update/status rails, so it must not be able
// to walk to another route.
func refPath(ref string) (string, error) {
	r := strings.TrimSpace(ref)
	if r == "" {
		return "", errors.New("cac: empty transaction reference")
	}
	if strings.ContainsAny(r, "/?# \t\n") {
		return "", fmt.Errorf("cac: unsafe transaction reference %q", r)
	}
	return r, nil
}

// hasEnvelopeKey reports whether a JSON body carries at least one of the documented
// envelope keys. Used to decide between envelope unwrapping and bare-object decoding.
//
// A bare "status" is deliberately NOT a marker: the two undocumented-envelope routes in
// the collections answer with their own top-level "status" that carries business state,
// not a transport verdict — POST /api/vas/llc/get-receipt returns
// {"status":"approved","totalDebits":"70800",...} and the BN status WEBHOOK posts
// {"status":"queried",...}. Treating those as envelopes made the client report
// `cac: approved` as an error, because the ok test looks for OK/200/success. Every
// documented envelope in the three collections carries at least one of statusCode,
// success, data or count alongside it, so those markers are sufficient.
func hasEnvelopeKey(b []byte) bool {
	var probe map[string]json.RawMessage
	if json.Unmarshal(b, &probe) != nil {
		return false
	}
	for _, k := range []string{"statusCode", "success", "data", "count", "Message"} {
		if _, ok := probe[k]; ok {
			return true
		}
	}
	return false
}

// snippet clips a response body for an error string so a raw HTML error page or a
// 4 MB base64 payload never lands in a log line or an API message.
func snippet(b []byte) string {
	s := strings.TrimSpace(string(b))
	if len(s) > 240 {
		return s[:240] + "…"
	}
	if s == "" {
		return "empty body"
	}
	return s
}
