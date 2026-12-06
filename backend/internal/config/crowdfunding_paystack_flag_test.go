package config

// FEATURE_CROWDFUNDING_PAYSTACK_CHECKOUT_ENABLED gates the card/bank-transfer
// donation rail (crowdfunding/paystackcheckout), mounted in finance_routes.go
// only when a Paystack client also exists.
//
// Default OFF is the money-safety posture, not timidity: a rail that captures a
// card must not come into existence in an environment because a variable was
// forgotten. The same rule holds for the estate dues, restaurant and transport
// rails (config.go:299-305, :347-355, :391-398), and the release gate reads these
// names out of here, so the name itself is the contract.

import "testing"

func TestLoad_CrowdfundingPaystackCheckoutFlagDefaultsOffAndReadsEnv(t *testing.T) {
	t.Setenv("FEATURE_CROWDFUNDING_PAYSTACK_CHECKOUT_ENABLED", "")
	if Load().FeatureCrowdfundingPaystackCheckoutEnabled {
		t.Fatal("the crowdfunding card rail must default OFF")
	}
	t.Setenv("FEATURE_CROWDFUNDING_PAYSTACK_CHECKOUT_ENABLED", "true")
	if !Load().FeatureCrowdfundingPaystackCheckoutEnabled {
		t.Fatal("FEATURE_CROWDFUNDING_PAYSTACK_CHECKOUT_ENABLED=true was not read")
	}
}
