package httpapi

import (
	"context"
	"errors"
	"net"
	"net/http"
	"testing"
)

func TestOutboundIPPolicy(t *testing.T) {
	for _, ip := range []string{"127.0.0.1", "10.0.0.1", "172.16.1.1", "192.168.1.1", "169.254.169.254", "100.100.100.200", "0.0.0.0", "192.0.0.1", "192.0.2.1", "192.88.99.1", "198.18.0.1", "198.51.100.1", "203.0.113.1", "224.0.0.1", "240.0.0.1", "255.255.255.255", "::", "::1", "::ffff:127.0.0.1", "fc00::1", "fe80::1", "ff02::1", "64:ff9b::7f00:1", "2001::1", "2001:db8::1", "2002:7f00:1::", "3fff::1", "invalid"} {
		t.Run(ip, func(t *testing.T) {
			if publicOutboundIP(net.ParseIP(ip)) {
				t.Fatal("unsafe address allowed")
			}
		})
	}
	for _, ip := range []string{"93.184.216.34", "8.8.8.8", "::ffff:8.8.8.8", "2606:4700:4700::1111"} {
		if !publicOutboundIP(net.ParseIP(ip)) {
			t.Fatalf("public address blocked: %s", ip)
		}
	}
}

func TestOutboundDialPinsValidatedDNS(t *testing.T) {
	lookups, dials := 0, 0
	d := outboundDialer{
		lookup: func(context.Context, string) ([]net.IPAddr, error) {
			lookups++
			if lookups > 1 {
				return []net.IPAddr{{IP: net.ParseIP("127.0.0.1")}}, nil
			}
			return []net.IPAddr{{IP: net.ParseIP("93.184.216.34")}}, nil
		},
		dial: func(_ context.Context, network, address string) (net.Conn, error) {
			dials++
			if network != "tcp" || address != "93.184.216.34:443" {
				t.Fatalf("unvalidated dial %s %s", network, address)
			}
			return nil, errors.New("synthetic dial failure")
		},
	}
	_, _ = d.DialContext(t.Context(), "tcp", "fixture.example:443")
	if lookups != 1 || dials != 1 {
		t.Fatalf("lookups=%d dials=%d", lookups, dials)
	}
	// A fresh connection rechecks DNS rather than trusting earlier validation.
	if _, err := d.DialContext(t.Context(), "tcp", "fixture.example:443"); err == nil {
		t.Fatal("rebound target accepted")
	}
	if dials != 1 {
		t.Fatal("connected to rebound target")
	}
}

func TestOutboundDialRejectsMixedDNS(t *testing.T) {
	d := outboundDialer{
		lookup: func(context.Context, string) ([]net.IPAddr, error) {
			return []net.IPAddr{{IP: net.ParseIP("93.184.216.34")}, {IP: net.ParseIP("10.0.0.1")}}, nil
		},
		dial: func(context.Context, string, string) (net.Conn, error) {
			t.Fatal("dialed mixed public/private target")
			return nil, nil
		},
	}
	if _, err := d.DialContext(t.Context(), "tcp", "fixture.example:443"); err == nil {
		t.Fatal("mixed target accepted")
	}
}

func TestWebhookTransportCannotUseProxyOrRedirect(t *testing.T) {
	client := newWebhookClient()
	transport := client.Transport.(*http.Transport)
	defer transport.CloseIdleConnections()
	if transport.Proxy != nil || transport.DialContext == nil || transport.DialTLSContext != nil {
		t.Fatal("transport bypasses checked dialer")
	}
	if client.CheckRedirect(nil, nil) != http.ErrUseLastResponse {
		t.Fatal("redirects permitted")
	}
}
