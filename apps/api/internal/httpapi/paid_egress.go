package httpapi

import (
	"errors"
	"os"
	"strings"
)

var errPaidEgressDisabled = errors.New("paid outbound delivery is unavailable: disabled by policy")

// Production requires explicit opt-in at every paid sender. This kill switch
// does not account for costs or cancel requests already accepted by a provider.
func requirePaidEgress() error {
	enabled := strings.TrimSpace(os.Getenv("PAID_EGRESS_ENABLED"))
	if strings.EqualFold(enabled, "true") {
		return nil
	}
	if enabled == "" && !strings.EqualFold(strings.TrimSpace(envOr("APP_ENV", "development")), "production") {
		return nil
	}
	return errPaidEgressDisabled
}
