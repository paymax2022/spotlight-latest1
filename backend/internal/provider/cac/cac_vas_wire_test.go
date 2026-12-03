package cac

// Wire-contract tests for the CAC "VAS Validation API" collection
// (https://documenter.getpostman.com/view/54596520/2sBY4VJcUc, published
// 2026-08-05). The collection is explicit about three things this client used to
// get wrong, so each one is asserted against a real HTTP round trip here rather
// than by reading the source:
//
//   - Authentication: "All requests require the X_API_KEY Header" — an
//     underscore-spelled custom header, NOT `Authorization: Bearer`.
//   - The RC/BN lookup is "GET COMPANY BY RC NUMBER" =
//     POST {{base_url}}/api/vas/validation/company/rc with {"rc_number": "..."}
//     (every endpoint in the collection is a POST; there is no /entities/{rc}).
//   - The record's field names are entity_name / entity_status / entity_type /
//     registration_date inside the `data` envelope — not company_name /
//     business_name, which no documented response contains.
//
// Base URLs per the collection: staging https://vasapp.oasisproducts.ng,
// production https://vasapp.cac.gov.ng.

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"
)

// companyRCSample is the response body published with "GET COMPANY BY RC NUMBER"
// for {"rc_number":"7068861"}.
const companyRCSample = `{
  "statusCode": 200,
  "status": "OK",
  "message": "company data",
  "data": {
    "rc_number": "7068861",
    "entity_name": "24 HOUSE OF GRAPHICS AND CAFE",
    "entity_type": "BUSINESS_NAME_FIRM",
    "address": " sultan Bello Road Unguwan Sarki Kaduna",
    "registration_date": "Wed Jul 26 12:32:04 GMT 2023",
    "entity_status": "ACTIVE",
    "line_of_business": ["Computer programming, consultancy and related activities"]
  },
  "success": true,
  "count": 0
}`

// captureCAC stands up the documented endpoint and records what the client sent.
func captureCAC(t *testing.T, body string) (*httptest.Server, *capturedCACRequest) {
	t.Helper()
	got := &capturedCACRequest{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got.method = r.Method
		got.path = r.URL.Path
		// Get(), not the raw map: Go's server canonicalises every parsed header key,
		// so "X_API_KEY" is stored as "X_api_key" and a map lookup finds nothing.
		// TestVerifyEntityWritesTheDocumentedHeaderNameOnTheWire below reads the raw
		// request head to prove the exact spelling that leaves this process.
		got.apiKeyHeader = r.Header.Get("X_API_KEY")
		got.authorization = r.Header.Get("Authorization")
		raw, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(raw, &got.body)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, body)
	}))
	t.Cleanup(srv.Close)
	return srv, got
}

type capturedCACRequest struct {
	method        string
	path          string
	apiKeyHeader  string
	authorization string
	body          map[string]any
}

func TestVerifyEntityUsesTheDocumentedCACRoute(t *testing.T) {
	srv, got := captureCAC(t, companyRCSample)

	p := New(Config{BaseURL: srv.URL, APIKey: "cac-key-under-test"})
	ver, err := p.VerifyEntity(context.Background(), "7068861")
	if err != nil {
		t.Fatalf("VerifyEntity err = %v, want the documented call to succeed", err)
	}

	if got.method != http.MethodPost {
		t.Errorf("method = %q, want POST (every CAC VAS validation endpoint is a POST)", got.method)
	}
	if got.path != "/api/vas/validation/company/rc" {
		t.Errorf("path = %q, want /api/vas/validation/company/rc", got.path)
	}
	if got.apiKeyHeader != "cac-key-under-test" {
		t.Errorf("X_API_KEY header = %q, want the configured api key", got.apiKeyHeader)
	}
	if got.authorization != "" {
		t.Errorf("Authorization header = %q, want none — CAC authenticates with X_API_KEY", got.authorization)
	}
	if got.body["rc_number"] != "7068861" {
		t.Errorf("body rc_number = %v, want \"7068861\" (body was %v)", got.body["rc_number"], got.body)
	}

	// Response mapping: the collection answers with entity_name / entity_status /
	// entity_type. A client that reads company_name silently reports "not found"
	// for a registration that CAC confirms as active.
	if !ver.Found {
		t.Fatalf("Found = false, want true for an entity CAC returned by name: %+v", ver)
	}
	if ver.Name != "24 HOUSE OF GRAPHICS AND CAFE" {
		t.Errorf("Name = %q, want the documented data.entity_name", ver.Name)
	}
	if ver.Status != "ACTIVE" {
		t.Errorf("Status = %q, want the documented data.entity_status", ver.Status)
	}
	if ver.Type != "BUSINESS_NAME_FIRM" {
		t.Errorf("Type = %q, want the documented data.entity_type", ver.Type)
	}
	if ver.RegisteredAt != "Wed Jul 26 12:32:04 GMT 2023" {
		t.Errorf("RegisteredAt = %q, want the documented data.registration_date", ver.RegisteredAt)
	}
}

// A base URL copied from an older config comment carried the /api suffix, which
// would turn the documented path into /api/api/vas/... and answer 404 forever.
// The client must normalise its own documented prefix out of the base.
func TestVerifyEntityNormalisesAnAPISuffixedBaseURL(t *testing.T) {
	srv, got := captureCAC(t, companyRCSample)

	p := New(Config{BaseURL: srv.URL + "/api", APIKey: "k"})
	if _, err := p.VerifyEntity(context.Background(), "7068861"); err != nil {
		t.Fatalf("VerifyEntity err = %v", err)
	}
	if got.path != "/api/vas/validation/company/rc" {
		t.Errorf("path = %q, want exactly one /api prefix", got.path)
	}
}

// An empty data object is a real "not registered under that number" answer, not a
// transport failure: the service must be able to mark the attempt rejected rather
// than failed.
func TestVerifyEntityNotFoundWhenDataEmpty(t *testing.T) {
	srv, _ := captureCAC(t, `{"statusCode":200,"status":"OK","message":"no record","data":{},"success":true,"count":0}`)

	p := New(Config{BaseURL: srv.URL, APIKey: "k"})
	ver, err := p.VerifyEntity(context.Background(), "RC0000000")
	if err != nil {
		t.Fatalf("VerifyEntity err = %v, want a clean not-found", err)
	}
	if ver.Found {
		t.Errorf("Found = true for an empty data object: %+v", ver)
	}
}

// The consumer-secret HMAC signature is our own addition (the collection documents
// no request signing); it must ride alongside X_API_KEY without replacing it.
func TestConsumerSecretSignatureDoesNotReplaceTheCACKey(t *testing.T) {
	srv, got := captureCAC(t, companyRCSample)

	p := New(Config{BaseURL: srv.URL, APIKey: "cac-key-under-test", ConsumerSecret: "hmac-secret"})
	if _, err := p.VerifyEntity(context.Background(), "7068861"); err != nil {
		t.Fatalf("VerifyEntity err = %v", err)
	}
	if got.apiKeyHeader != "cac-key-under-test" {
		t.Errorf("X_API_KEY = %q with a consumer secret configured, want the api key", got.apiKeyHeader)
	}
	if got.body["rc_number"] != "7068861" {
		t.Errorf("signed request lost its body: %v", got.body)
	}
}

// The documented credential header name contains an underscore, which makes its exact
// wire spelling load-bearing: a gateway that matches header names case-sensitively
// would not see Go's canonicalised "X_api_key". http.Client writes whatever key is
// stored in the Header map verbatim, so sign() assigns through the raw map instead of
// Header.Set. httptest cannot prove that (its server canonicalises on parse), so this
// test reads the request head straight off a socket.
func TestVerifyEntityWritesTheDocumentedHeaderNameOnTheWire(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	defer func() { _ = ln.Close() }()

	head := make(chan string, 1)
	go func() {
		conn, aerr := ln.Accept()
		if aerr != nil {
			head <- ""
			return
		}
		defer func() { _ = conn.Close() }()
		br := bufio.NewReader(conn)
		var lines []string
		for {
			line, rerr := br.ReadString('\n')
			line = strings.TrimRight(line, "\r\n")
			if line != "" {
				lines = append(lines, line)
			}
			if rerr != nil || line == "" {
				break
			}
		}
		_, _ = io.WriteString(conn, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: "+
			strconv.Itoa(len(companyRCSample))+"\r\n\r\n"+companyRCSample)
		head <- strings.Join(lines, "\n")
	}()

	p := New(Config{BaseURL: "http://" + ln.Addr().String(), APIKey: "cac-key-under-test"})
	if _, err := p.VerifyEntity(context.Background(), "7068861"); err != nil {
		t.Fatalf("VerifyEntity err = %v", err)
	}
	var raw string
	select {
	case raw = <-head:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out reading the raw request head")
	}
	if !strings.Contains(raw, "X_API_KEY: cac-key-under-test") {
		t.Errorf("request head carries no exact %q line:\n%s", "X_API_KEY: cac-key-under-test", raw)
	}
	if strings.Contains(raw, "Authorization:") {
		t.Errorf("request head still sends an Authorization line:\n%s", raw)
	}
	if !strings.Contains(raw, "POST /api/vas/validation/company/rc") {
		t.Errorf("request line wrong:\n%s", raw)
	}
}

// statusCAC answers the documented route with a fixed status and body.
func statusCAC(t *testing.T, status int, body string) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = io.WriteString(w, body)
	}))
	t.Cleanup(srv.Close)
	return srv
}

// 401 and 403 are different operator actions, and the live gateway sends both.
// Measured 2026-12-03 against https://vasapp.cac.gov.ng with the CAC_API_KEY from
// backend/.env: an invented path answers 404 "service not found" and the documented
// company/rc path answers 403 "permission denied", while a missing or empty
// X_API_KEY answers 401 for either path. Authentication therefore runs BEFORE the
// service lookup, so that 403 is an entitlement decision on a credential the
// gateway accepts. On the staging host the same key answers 401 — there the
// credential itself is refused. Collapsing both into one message hides which of the
// two the operator has to fix, so the client exposes them as distinct sentinels.
func TestVerifyEntitySeparatesCredentialRejectionFromEntitlement(t *testing.T) {
	unauthorized := `{"timestamp":"2026-12-03T16:44:59.655Z","path":"/api/vas/validation/company/rc","status":401,"error":"Unauthorized","requestId":"e7ecba85-98730"}`
	forbidden := `{"statusCode":403,"status":"FORBIDDEN","message":"forbidden access","error":"permission denied","success":false,"errors":null}`
	for _, tc := range []struct {
		name   string
		status int
		body   string
		want   error
	}{
		{"401 credential refused", http.StatusUnauthorized, unauthorized, ErrUnauthorized},
		{"403 service not entitled", http.StatusForbidden, forbidden, ErrForbidden},
	} {
		srv := statusCAC(t, tc.status, tc.body)
		p := New(Config{BaseURL: srv.URL, APIKey: "k"})
		_, err := p.VerifyEntity(context.Background(), "7068861")
		if !errors.Is(err, tc.want) {
			t.Errorf("%s: VerifyEntity err = %v, want it to wrap %v", tc.name, err, tc.want)
		}
	}
}
