package integration

import (
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
)

func TestPosterRejectsOversizedArraysBeforeCanonicalization(t *testing.T) {
	for _, tc := range []struct {
		method string
		count  int
	}{{"locations", 1001}, {"customers", 101}, {"transactions", 1001}, {"transaction", 2}} {
		t.Run(tc.method, func(t *testing.T) {
			body := `{"response":[` + strings.Repeat(`{},`, tc.count-1) + `{}]}`
			client := &http.Client{Transport: posterSecurityTransport(func(r *http.Request) (*http.Response, error) {
				return &http.Response{StatusCode: 200, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body))}, nil
			})}
			p := NewPosterAdapter(client, "https://poster.invalid/api")
			c := Connection{Credentials: map[string]string{"accessToken": "synthetic"}}
			var err error
			switch tc.method {
			case "locations":
				_, err = p.ListLocations(t.Context(), c)
			case "customers":
				_, err = p.ImportCustomers(t.Context(), c, "")
			case "transactions":
				_, err = p.ImportTransactions(t.Context(), c, "")
			default:
				_, err = p.GetTransaction(t.Context(), c, "1")
			}
			if err == nil {
				t.Fatalf("accepted oversized %s array of %d", tc.method, tc.count)
			}
		})
	}
}
func TestPosterGetTransactionDoesNotRetryProviderFailure(t *testing.T) {
	calls := 0
	client := &http.Client{Transport: posterSecurityTransport(func(r *http.Request) (*http.Response, error) {
		calls++
		return &http.Response{StatusCode: 503, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(`{}`))}, nil
	})}
	_, err := NewPosterAdapter(client, "https://poster.invalid/api").GetTransaction(t.Context(), Connection{Credentials: map[string]string{"accessToken": "synthetic"}}, "1")
	if err == nil || calls != 1 {
		t.Fatal(fmt.Sprintf("provider failure: calls=%d err=%v", calls, err))
	}
}
