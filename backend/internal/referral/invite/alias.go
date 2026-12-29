// Alias-request validation for §7A custom invite doors (INVITE-001).
//
// Pure rules only — no I/O. The stored shape here is the same one enforced by
// the referral_alias_requests CHECK constraints (20273200000000) and by
// ALIAS_SHAPE in frontend-web/src/server/referrals/inviteLink.ts; a change to
// any one of the three must land in all three or the door silently stops
// resolving on /j/<alias>.
package invite

import "strings"

// aliasMaxLen matches the table CHECK: 3–30 chars.
const (
	aliasMinLen  = 3
	aliasMaxLen  = 30
	handleMaxLen = 64
	followersMax = int64(1_000_000_000) // matches the openapi maximum
)

// PlatformInput is one social-platform entry from the request body. Followers
// is optional and is reviewer CONTEXT only — it never gates the request and is
// never read on the money path.
type PlatformInput struct {
	Platform  string `json:"platform"`
	Handle    string `json:"handle"`
	Followers *int64 `json:"followers,omitempty"`
}

// NormalizeAliasRequest folds a member's chosen door name into the stored
// shape. Forgiving on the way in: trim, lowercase, underscores and whitespace
// runs become single hyphens, doubled hyphens collapse, framing hyphens drop.
// The result is returned ONLY when it passes ValidAliasShape — punctuation
// that is not whitespace (a dot, a slash, an apostrophe) and non-ASCII text
// mean a different door name, not a rewrite, so they come back as "" and the
// handler answers 400 instead of storing a door /j/ can never resolve.
func NormalizeAliasRequest(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	if s == "" {
		return ""
	}
	// Underscores and any whitespace run become one hyphen.
	repl := func(r rune) rune {
		switch {
		case r == '_' || r == ' ' || r == '\t' || r == '\n' || r == '\r':
			return '-'
		default:
			return r
		}
	}
	s = strings.Map(repl, s)
	// Collapse runs of hyphens, then drop framing hyphens.
	for strings.Contains(s, "--") {
		s = strings.ReplaceAll(s, "--", "-")
	}
	s = strings.Trim(s, "-")
	if !ValidAliasShape(s) {
		return ""
	}
	return s
}

// ValidAliasShape reports whether s matches the stored/resolvable alias shape:
// 3–30 chars of [a-z0-9-], no leading, trailing or doubled hyphen, lowercase —
// an upper-case run is a referral CODE, never an alias. A lower-case string
// that spells an existing CODE (e.g. the seeded `SPOT-HOUSE` house account) is
// shape-valid ON PURPOSE: that conflict is a namespace collision and must be
// answered with 409 alias_taken by the namespace scan, not silently rejected
// as malformed.
func ValidAliasShape(s string) bool {
	if len(s) < aliasMinLen || len(s) > aliasMaxLen {
		return false
	}
	if s[0] == '-' || s[len(s)-1] == '-' || strings.Contains(s, "--") {
		return false
	}
	for _, r := range s {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9', r == '-':
		default:
			return false
		}
	}
	return true
}

// Validation failure codes returned by ValidatePlatforms — the handler maps
// each to a 400 with that code as the machine-readable reason.
const (
	codePlatformRequired = "platform_required"
	codePlatformUnknown  = "platform_unknown"
	codeHandleRequired   = "handle_required"
	codeHandleTooLong    = "handle_too_long"
	codeFollowersInvalid = "followers_invalid"
	codeTooManyPlatforms = "too_many_platforms"
)

// AllowedAliasPlatforms is the contract's closed set: the member picks at
// least one of these and enters the handle they actually post under.
var AllowedAliasPlatforms = map[string]bool{
	"instagram": true,
	"facebook":  true,
	"x":         true,
	"youtube":   true,
	"snapchat":  true,
}

// ValidatePlatforms checks the reviewer-context payload. It returns "" when
// the set is acceptable, else the failure code. Entries are checked in order
// and the first failure wins, so one bad entry rejects the whole submission —
// the member fixes it and resubmits rather than the reviewer guessing which
// half of the payload to trust.
func ValidatePlatforms(in []PlatformInput) string {
	if len(in) == 0 {
		return codePlatformRequired
	}
	if len(in) > len(AllowedAliasPlatforms) {
		return codeTooManyPlatforms
	}
	for _, p := range in {
		platform := strings.ToLower(strings.TrimSpace(p.Platform))
		if platform == "" {
			return codePlatformRequired
		}
		if !AllowedAliasPlatforms[platform] {
			return codePlatformUnknown
		}
		handle := strings.TrimSpace(p.Handle)
		if handle == "" {
			return codeHandleRequired
		}
		if len(handle) > handleMaxLen {
			return codeHandleTooLong
		}
		if p.Followers != nil && (*p.Followers < 0 || *p.Followers > followersMax) {
			return codeFollowersInvalid
		}
	}
	return ""
}
