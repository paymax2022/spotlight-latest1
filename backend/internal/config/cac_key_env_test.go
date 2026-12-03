package config

// CAC credential-name tests. backend/.env carries the CAC VAS key as CAC_API_KEY,
// and the deployment hosts the same way; the config historically read only
// CAC_VAS_API_KEY, so a fully-populated CAC_API_KEY was ignored and cac.New fell
// back to the deterministic sandbox (dev) or the fail-closed disabled provider
// (prod). Same bug class as QUIDAX_API_KEY (see quidax_key_env_test.go): the
// deployed name and the consumed name disagreed.
//
// The base URL is documented in the CAC "VAS Validation API" collection
// (https://documenter.getpostman.com/view/54596520/2sBY4VJcUc): staging
// https://vasapp.oasisproducts.ng, production https://vasapp.cac.gov.ng — note the
// host is `vasapp`, not the `vas.cac.gov.ng` that the old field comment suggested.

import "testing"

func clearCACEnv(t *testing.T) {
	t.Helper()
	for _, k := range []string{"CAC_API_KEY", "CAC_VAS_API_KEY", "CAC_VAS_BASE_URL", "CAC_VAS_CONSUMER_SECRET"} {
		t.Setenv(k, "")
	}
}

func TestLoad_CACKeyEnvNames(t *testing.T) {
	t.Run("plain CAC_API_KEY feeds the provider", func(t *testing.T) {
		clearCACEnv(t)
		t.Setenv("CAC_API_KEY", "key-from-backend-dotenv")
		cfg := Load()
		if cfg.CACVASApiKey != "key-from-backend-dotenv" {
			t.Fatalf("CACVASApiKey = %q, want the CAC_API_KEY value", cfg.CACVASApiKey)
		}
	})
	t.Run("the prefixed name still wins when both are set", func(t *testing.T) {
		clearCACEnv(t)
		t.Setenv("CAC_API_KEY", "plain")
		t.Setenv("CAC_VAS_API_KEY", "explicit")
		if got := Load().CACVASApiKey; got != "explicit" {
			t.Fatalf("CACVASApiKey = %q, want the explicit CAC_VAS_API_KEY", got)
		}
	})
	t.Run("no key means no key", func(t *testing.T) {
		clearCACEnv(t)
		if got := Load().CACVASApiKey; got != "" {
			t.Fatalf("CACVASApiKey = %q, want empty so the provider fails closed", got)
		}
	})
}

// With a key present but no base URL configured, the provider must still be able
// to reach CAC — an empty base URL is what kept every deployment on the sandbox.
func TestLoad_CACBaseURLDefaultsToTheDocumentedHost(t *testing.T) {
	t.Run("development and staging use the CAC staging host", func(t *testing.T) {
		for _, env := range []string{"development", "staging"} {
			clearCACEnv(t)
			t.Setenv("APP_ENV", env)
			t.Setenv("CAC_API_KEY", "k")
			if got := Load().CACVASBaseURL; got != "https://vasapp.oasisproducts.ng" {
				t.Errorf("APP_ENV=%s base = %q, want https://vasapp.oasisproducts.ng", env, got)
			}
		}
	})
	t.Run("production uses the live CAC registry host", func(t *testing.T) {
		clearCACEnv(t)
		t.Setenv("APP_ENV", "production")
		t.Setenv("CAC_API_KEY", "k")
		if got := Load().CACVASBaseURL; got != "https://vasapp.cac.gov.ng" {
			t.Fatalf("base = %q, want https://vasapp.cac.gov.ng", got)
		}
	})
	t.Run("an explicit base URL beats the default", func(t *testing.T) {
		clearCACEnv(t)
		t.Setenv("APP_ENV", "production")
		t.Setenv("CAC_API_KEY", "k")
		t.Setenv("CAC_VAS_BASE_URL", "https://mock.example.test")
		if got := Load().CACVASBaseURL; got != "https://mock.example.test" {
			t.Fatalf("base = %q, want the configured CAC_VAS_BASE_URL", got)
		}
	})
	t.Run("no key means no base URL — the sandbox stays offline-functional", func(t *testing.T) {
		clearCACEnv(t)
		t.Setenv("APP_ENV", "development")
		if got := Load().CACVASBaseURL; got != "" {
			t.Fatalf("base = %q, want empty without a key so provider selection is unchanged", got)
		}
	})
}
