// Boot-time self-description of the provider registry.
//
// Context: a member's BVN check failed with the app's generic "couldn't reach the
// verification service". The cause was a sandbox Dojah pair deployed to production
// with DOJAH_PROD unset, so the adapter called https://sandbox.dojah.io and every
// call 401'd. Nothing on either side of that could be read without comparing the
// deploy's environment by hand against a constant in the adapter: the routing table
// said `dojah,youverify,mock`, and the registry said dojah was registered — which is
// true whether or not the credentials are valid for the host being called.
//
// providerModes turns that into one log line. These tests pin the three properties
// that matter: the mode is reported per provider, an unconfigured provider is
// distinguishable from a sandbox-keyed one, and no credential material — value,
// length or fingerprint — can ride along.
package kycverify

import (
	"bytes"
	"log"
	"strings"
	"testing"

	"spotlight/backend/internal/config"
	"spotlight/backend/internal/provider"
)

// The shape this incident actually had: dojah present, pointed at the sandbox, and no
// second provider at all. `dojah=sandbox` is the whole diagnosis in one word.
func TestProviderModes_SandboxKeyInProductionIsNamedSandbox(t *testing.T) {
	cfg := config.Config{
		AppEnv:         "production",
		DojahAppID:     "APPID-sentinel-a1b2c3",
		DojahSecretKey: "SECRET-sentinel-d4e5f6",
		DojahProd:      false,
	}
	got := strings.Join(providerModes(cfg), " ")
	if want := "dojah=sandbox youverify=unconfigured smileid=unconfigured mock=unavailable"; got != want {
		t.Fatalf("modes:\n got %q\nwant %q", got, want)
	}
}

func TestProviderModes_LiveFlagSwitchesTheReportedEnvironment(t *testing.T) {
	cfg := config.Config{
		AppEnv:         "production",
		DojahAppID:     "APPID-sentinel-a1b2c3",
		DojahSecretKey: "SECRET-sentinel-d4e5f6",
		DojahProd:      true,
	}
	if got := providerModes(cfg)[0]; got != "dojah=live" {
		t.Fatalf("with DOJAH_PROD=true want dojah=live, got %q", got)
	}
}

// "Registered but doomed" and "never registered" are different failures needing
// different fixes; the modes separate them, and the registry confirms that a sandbox
// key really does register a port (so a passing registration proves nothing).
func TestProviderModes_SeparatesUnconfiguredFromSandboxAndBothRegister(t *testing.T) {
	unconfigured := providerModes(config.Config{AppEnv: "production"})[0]
	if unconfigured != "dojah=unconfigured" {
		t.Fatalf("no creds: want dojah=unconfigured, got %q", unconfigured)
	}

	sandboxed := config.Config{
		AppEnv:         "production",
		DojahAppID:     "APPID-sentinel-a1b2c3",
		DojahSecretKey: "SECRET-sentinel-d4e5f6",
	}
	if _, ok := BuildRegistry(sandboxed).PortFor("dojah", provider.KycIDNumber); !ok {
		t.Fatal("a sandbox-keyed dojah must still register a port — which is exactly why the mode is logged too")
	}
	if _, ok := BuildRegistry(config.Config{AppEnv: "production"}).PortFor("dojah", provider.KycIDNumber); ok {
		t.Fatal("dojah without credentials must not register a port")
	}
}

// The log stream is shared and this line is unconditional, so nothing derived from a
// secret may appear in it.
func TestProviderModes_CarriesNoCredentialMaterial(t *testing.T) {
	sentinels := []string{
		"APPID-sentinel-a1b2c3", "SECRET-sentinel-d4e5f6", "PARTNER-sentinel-7788",
		"SMILEKEY-sentinel-9900", "YVTOKEN-sentinel-1122", "WEBHOOK-sentinel-3344",
	}
	cfg := config.Config{
		AppEnv:                 "production",
		DojahAppID:             sentinels[0],
		DojahSecretKey:         sentinels[1],
		SmileIDPartnerID:       sentinels[2],
		SmileIDAPIKey:          sentinels[3],
		YouverifyToken:         sentinels[4],
		YouverifyProd:          true,
		DojahWebhookSecret:     sentinels[5],
		YouverifyWebhookSecret: sentinels[5],
	}
	line := strings.Join(providerModes(cfg), " ")
	for _, s := range sentinels {
		if strings.Contains(line, s) {
			t.Fatalf("modes leaked credential material %q in %q", s, line)
		}
	}
	for _, frag := range []string{"sentinel", "-a1b2", "33", "24"} {
		if strings.Contains(line, frag) {
			t.Fatalf("modes must not carry credential-derived data (%q) in %q", frag, line)
		}
	}
	// smileid has credentials but no SmileIDProd flag in this fixture, which is the
	// sandbox case — the same default that put dojah on sandbox.dojah.io.
	if want := "dojah=sandbox youverify=live smileid=sandbox mock=unavailable"; line != want {
		t.Fatalf("modes:\n got %q\nwant %q", line, want)
	}
}

// BuildRegistry is the only place that knows which providers made it, so that is where
// the line belongs.
func TestBuildRegistry_LogsOneRegistryBuiltLine(t *testing.T) {
	var buf bytes.Buffer
	prev := log.Writer()
	log.SetOutput(&buf)
	defer log.SetOutput(prev)

	BuildRegistry(config.Config{
		AppEnv:         "production",
		DojahAppID:     "APPID-sentinel-a1b2c3",
		DojahSecretKey: "SECRET-sentinel-d4e5f6",
	})

	out := buf.String()
	if n := strings.Count(out, "event=registry_built"); n != 1 {
		t.Fatalf("want exactly one registry_built line, got %d in %q", n, out)
	}
	if !strings.Contains(out, "providers=dojah=sandbox youverify=unconfigured smileid=unconfigured mock=unavailable") {
		t.Fatalf("registry_built line missing the mode list: %q", out)
	}
	for _, s := range []string{"APPID-sentinel-a1b2c3", "SECRET-sentinel-d4e5f6", "sentinel"} {
		if strings.Contains(out, s) {
			t.Fatalf("boot log leaked %q", s)
		}
	}
}

// mock registers only in development, and the log must say so rather than let an
// operator read a missing mock as a misconfiguration.
func TestProviderModes_MockFollowsAppEnv(t *testing.T) {
	if got := providerModes(config.Config{AppEnv: "development"}); got[3] != "mock=available" {
		t.Fatalf("development: want mock=available, got %q", got[3])
	}
	if got := providerModes(config.Config{AppEnv: "PRODUCTION"}); got[3] != "mock=unavailable" {
		t.Fatalf("production: want mock=unavailable, got %q", got[3])
	}
}
