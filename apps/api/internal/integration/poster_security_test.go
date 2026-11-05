package integration

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
)

type posterSecurityTransport func(*http.Request) (*http.Response, error)

func (f posterSecurityTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestPosterErrorsDoNotExposeCredentials(t *testing.T) {
	const secret = "synthetic-poster-credential"
	for _, scenario := range []string{"network", "timeout", "canceled", "provider", "decode", "body"} {
		t.Run(scenario, func(t *testing.T) {
			client := &http.Client{Transport: posterSecurityTransport(func(r *http.Request) (*http.Response, error) {
				if scenario == "network" {
					return nil, errors.New(secret)
				}
				if scenario == "timeout" {
					return nil, context.DeadlineExceeded
				}
				if scenario == "canceled" {
					return nil, context.Canceled
				}
				body := `{"response":null,"error":{"message":"` + secret + `"}}`
				if scenario == "decode" {
					body = `{"response":[{"spot_id":{},"spot_name":"` + secret + `"}]}`
				}
				response := &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body)), Request: r}
				if scenario == "body" {
					response.Body = posterErrorBody{}
				}
				return response, nil
			})}
			adapter := NewPosterAdapter(client, "https://poster.invalid/api")
			_, err := adapter.ListLocations(t.Context(), Connection{Credentials: map[string]string{"accessToken": secret}})
			if err == nil {
				t.Fatal("expected failure")
			}
			if strings.Contains(err.Error(), secret) {
				t.Fatal("credential escaped in adapter error")
			}
			if scenario == "timeout" && !errors.Is(err, context.DeadlineExceeded) {
				t.Fatal("timeout classification lost")
			}
			if scenario == "canceled" && !errors.Is(err, context.Canceled) {
				t.Fatal("cancellation classification lost")
			}
		})
	}
}

type posterErrorBody struct{}

func (posterErrorBody) Read([]byte) (int, error) { return 0, &posterBodyError{} }
func (posterErrorBody) Close() error             { return nil }

type posterBodyError struct{}

func (*posterBodyError) Error() string { return "synthetic-poster-credential" }
