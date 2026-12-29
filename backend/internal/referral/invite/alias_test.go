package invite

// Unit tests for the alias-request validation that backs §7A custom invite
// doors (INVITE-001). These are the rules the database CHECK constraints and
// the web resolver (frontend-web/src/server/referrals/inviteLink.ts ALIAS_SHAPE)
// both assume, so the three must never drift:
//
//   - a stored alias is 3–30 chars of [a-z0-9-], no leading/trailing/doubled
//     hyphen — anything else either fails the table CHECK (hard insert failure,
//     which is the safe direction) or can never resolve on /j/<alias>;
//   - normalization is forgiving on the WAY IN (underscores, spaces, caps) so a
//     member who types "Chidi_Lagos" gets the same door as "chidi-lagos";
//   - at least one social platform with a handle is required — that context is
//     what the reviewer sees; follower counts are optional and never a gate.
//
// Live-DB behaviour (collisions, state machine) is covered by alias_live_test.go,
// skipped when TEST_DATABASE_URL is unset — Docker being down must not hide the
// pure rules.

import (
	"strings"
	"testing"
)

func TestNormalizeAliasRequest(t *testing.T) {
	cases := []struct {
		in   string
		want string // "" means "rejected"
	}{
		{"  Chidi_Lagos  ", "chidi-lagos"},
		{"CHIDI", "chidi"},
		{"chidi lagos", "chidi-lagos"},
		{"chidi   lagos", "chidi-lagos"},
		{"chidi--lagos", "chidi-lagos"},   // doubled hyphen collapses
		{"-chidi-", "chidi"},              // framing hyphens drop
		{"__a1__", ""},                     // underscore framing drops to "a1" — below the 3-char floor
		{"a b", "a-b"},
		{"Ab-Cd_Ef gh", "ab-cd-ef-gh"},
		{"", ""},
		{"   ", ""},
		{"---", ""},                        // nothing left after framing drops
		{"ab", ""},                         // below the 3-char floor
		{"a", ""},
		{"chidi.lagos", ""},                // dot is not whitespace: shape fail, not rewrite
		{"chidi/lagos", ""},                // path separator never becomes a hyphen
		{"chidi'lAGOS", ""},                // apostrophe not folded away
		{"chidi-lagos-2", "chidi-lagos-2"}, // digits fine
		{"🙂", ""},                          // non-ASCII never stored
		{"café", ""},                       // accented letters are not [a-z0-9-]
		{strings.Repeat("a", 30), strings.Repeat("a", 30)},  // exactly 30 ok
		{strings.Repeat("a", 31), ""},                        // 31 fails the shape
		{"ab-", ""},                        // framing drop leaves 2 chars → below floor
		{"--ab", ""},                       // framing drop leaves 2 chars → below floor
		{"a_b_c", "a-b-c"},
	}
	for _, tc := range cases {
		if got := NormalizeAliasRequest(tc.in); got != tc.want {
			t.Errorf("NormalizeAliasRequest(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestValidAliasShape(t *testing.T) {
	// Exactly the rule the migration's CHECK and the web resolver enforce. The
	// seed house account is SPOT-HOUSE upper-case, so an upper-case string is a
	// CODE here, never an alias — uppercase is rejected.
	for _, ok := range []string{"chidi", "chidi-lagos", "a1b", strings.Repeat("a", 30)} {
		if !ValidAliasShape(ok) {
			t.Errorf("ValidAliasShape(%q) = false, want true", ok)
		}
	}
	for _, bad := range []string{"", "ab", "-a", "a-", "chidi--lagos", "CHIDI", "Chidi", "chidi.lagos", "chidi_lagos", strings.Repeat("a", 31), " café", "a b", "spot-house"} {
		// "spot-house" lower-case IS shape-valid text, but as a requested alias it
		// collides with the house CODE namespace — that is a collision (409), not a
		// shape rejection, so it must pass the shape check and be caught by the
		// namespace scan instead.
		if bad == "spot-house" {
			if !ValidAliasShape(bad) {
				t.Errorf("ValidAliasShape(%q) = false, want true (collision, not shape)", bad)
			}
			continue
		}
		if ValidAliasShape(bad) {
			t.Errorf("ValidAliasShape(%q) = true, want false", bad)
		}
	}
}

func TestValidatePlatforms(t *testing.T) {
	valid := []PlatformInput{
		{Platform: "instagram", Handle: "@chidi.eats", Followers: ptrInt64(1500)},
	}

	// The happy path: one platform, handle present, followers optional context.
	if code := ValidatePlatforms(valid); code != "" {
		t.Fatalf("ValidatePlatforms(one valid) = %q, want \"\"", code)
	}

	// The contract the product asked for: the member chooses AT LEAST ONE of the
	// five platforms and enters their handle there.
	for _, p := range []string{"instagram", "facebook", "x", "youtube", "snapchat"} {
		if code := ValidatePlatforms([]PlatformInput{{Platform: p, Handle: "h"}}); code != "" {
			t.Errorf("ValidatePlatforms(%s) = %q, want \"\"", p, code)
		}
	}

	rejects := []struct {
		name string
		in   []PlatformInput
		want string
	}{
		{"none at all", nil, "platform_required"},
		{"empty list", []PlatformInput{}, "platform_required"},
		{"unknown platform", []PlatformInput{{Platform: "tiktok", Handle: "h"}}, "platform_unknown"},
		{"platform is case-folded, not rejected", []PlatformInput{{Platform: "Instagram", Handle: "h"}}, ""},
		{"blank handle", []PlatformInput{{Platform: "x", Handle: "   "}}, "handle_required"},
		{"missing handle", []PlatformInput{{Platform: "x"}}, "handle_required"},
		{"handle over 64 chars", []PlatformInput{{Platform: "x", Handle: strings.Repeat("h", 65)}}, "handle_too_long"},
		{"negative followers", []PlatformInput{{Platform: "x", Handle: "h", Followers: ptrInt64(-1)}}, "followers_invalid"},
		{"followers over the cap", []PlatformInput{{Platform: "x", Handle: "h", Followers: ptrInt64(1000000001)}}, "followers_invalid"},
		{"six platforms", []PlatformInput{
			{Platform: "x", Handle: "h"}, {Platform: "instagram", Handle: "h"},
			{Platform: "facebook", Handle: "h"}, {Platform: "youtube", Handle: "h"},
			{Platform: "snapchat", Handle: "h"}, {Platform: "x", Handle: "h2"},
		}, "too_many_platforms"},
		{"one good entry poisons the batch", []PlatformInput{
			{Platform: "instagram", Handle: "h"}, {Platform: "snapchat"},
		}, "handle_required"},
	}
	for _, tc := range rejects {
		if got := ValidatePlatforms(tc.in); got != tc.want {
			t.Errorf("ValidatePlatforms(%s) = %q, want %q", tc.name, got, tc.want)
		}
	}

	// Followers absent is fine — claimed reach is context, never a gate.
	if code := ValidatePlatforms([]PlatformInput{{Platform: "youtube", Handle: "chidi"}}); code != "" {
		t.Errorf("ValidatePlatforms(no followers) = %q, want \"\"", code)
	}
}

func ptrInt64(v int64) *int64 { return &v }
