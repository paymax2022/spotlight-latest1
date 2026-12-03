// The aggregate provider surface, and the helper the domain uses to reach it.
//
// BusinessRegistryProvider stays EXACTLY as it was: five methods, the shape the
// verify rail depends on. Everything added here is an OPTIONAL widening, discovered by
// type assertion, so the ~40 existing test stubs and any other implementation keep
// compiling and simply report "capability unavailable" instead of the full CAC surface.
package cac

import "fmt"

// VAS is the complete documented CAC VAS surface: the legacy registry port plus the
// open validation plane, the VRC plane, business-name registration, LLC registration and
// annual returns. Only an implementation wired to real credentials can offer it —
// see AsVAS.
type VAS interface {
	BusinessRegistryProvider
	LookupAPI
	SecureAPI
	BusinessNameAPI
	LLCAPI
	AnnualReturnsAPI
}

// AsVAS widens a configured provider to the full VAS surface. ok is false for the
// disabled provider and for any minimal stub, and the caller MUST then answer 503
// (ErrUnavailable) rather than fabricating a registry result — a missing capability is a
// configuration fact, not a data answer.
func AsVAS(p BusinessRegistryProvider) (VAS, bool) {
	v, ok := p.(VAS)
	if !ok || p == nil {
		return nil, false
	}
	return v, true
}

// MustVAS is AsVAS with the reason in the error, for handler code paths that would
// otherwise return a bare 503 with nothing to log.
func MustVAS(p BusinessRegistryProvider) (VAS, error) {
	v, ok := AsVAS(p)
	if !ok {
		name := ProviderNameDisabled
		if p != nil {
			name = p.Name()
		}
		return nil, fmt.Errorf("%w: provider %q does not implement the full CAC VAS surface", ErrUnavailable, name)
	}
	return v, nil
}

var (
	_ VAS = (*httpProvider)(nil)
	_ VAS = (*sandboxProvider)(nil)
)
