package httpapi

import "testing"

func TestCampaignEmailTransport(t *testing.T) {
	for _, test := range []struct {
		host string
		want string
	}{
		{"mailpit", "test"},
		{" Mailpit ", "test"},
		{"smtp.example.com", "external"},
	} {
		if got := campaignEmailTransport(test.host); got != test.want {
			t.Errorf("campaignEmailTransport(%q) = %q, want %q", test.host, got, test.want)
		}
	}
}
