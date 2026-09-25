package httpapi

import "testing"

func TestCustomerEmailNormalization(t *testing.T) {
	for _, value := range []string{"Name <a@example.com>", "a@example.com\r\nBcc: victim@example.com", "not-email", ""} {
		if _, ok := normalizedCustomerEmail(value); ok {
			t.Fatalf("invalid email accepted: %q", value)
		}
	}
	if email, ok := normalizedCustomerEmail(" User@Example.com "); !ok || email != "user@example.com" {
		t.Fatal("normalization failed")
	}
}
func TestCustomerEmailKeysSeparatePurposeAndTenant(t *testing.T) {
	key := customerEmailKey("login", "first", "same@example.com")
	if key == customerEmailKey("login", "second", "same@example.com") || key == customerEmailKey("verify", "first", "same@example.com") {
		t.Fatal("email keys overlap")
	}
}
func TestCustomerEmailMailpitIsTestDelivery(t *testing.T) {
	t.Setenv("SMTP_HOST", "mailpit")
	if customerEmailDelivery() != "test" {
		t.Fatal("Mailpit is not real delivery")
	}
}
