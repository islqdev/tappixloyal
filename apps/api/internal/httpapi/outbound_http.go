package httpapi

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/netip"
	"time"
)

var blockedOutboundRanges = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"),
	netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("192.0.2.0/24"),
	netip.MustParsePrefix("192.88.99.0/24"),
	netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("198.51.100.0/24"),
	netip.MustParsePrefix("203.0.113.0/24"),
	netip.MustParsePrefix("240.0.0.0/4"),
	// Exclude transition, protocol-assignment and documentation IPv6 ranges.
	netip.MustParsePrefix("2001::/23"),
	netip.MustParsePrefix("2001:db8::/32"),
	netip.MustParsePrefix("2002::/16"),
	netip.MustParsePrefix("3fff::/20"),
}

var outboundIPv6Global = netip.MustParsePrefix("2000::/3")

func publicOutboundIP(ip net.IP) bool {
	address, ok := netip.AddrFromSlice(ip)
	if !ok {
		return false
	}
	address = address.Unmap()
	if !address.IsGlobalUnicast() || address.IsPrivate() || address.IsLoopback() || address.IsLinkLocalUnicast() {
		return false
	}
	if address.Is6() && !outboundIPv6Global.Contains(address) {
		return false
	}
	for _, prefix := range blockedOutboundRanges {
		if prefix.Contains(address) {
			return false
		}
	}
	return true
}

type outboundDialer struct {
	lookup func(context.Context, string) ([]net.IPAddr, error)
	dial   func(context.Context, string, string) (net.Conn, error)
}

func (d outboundDialer) addresses(ctx context.Context, host string) ([]net.IPAddr, error) {
	addresses, err := d.lookup(ctx, host)
	if err != nil || len(addresses) == 0 {
		return nil, errors.New("outbound webhook host cannot be resolved")
	}
	for _, address := range addresses {
		if address.Zone != "" || !publicOutboundIP(address.IP) {
			return nil, errors.New("outbound webhook requires a public address")
		}
	}
	return addresses, nil
}

func (d outboundDialer) DialContext(ctx context.Context, network, address string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(address)
	if err != nil {
		return nil, errors.New("invalid outbound address")
	}
	addresses, err := d.addresses(ctx, host)
	if err != nil {
		return nil, err
	}
	// Dial only the IPs just validated. Passing the hostname would allow a
	// second DNS resolution to turn a public host into an internal target.
	for _, address := range addresses {
		conn, err := d.dial(ctx, network, net.JoinHostPort(address.IP.String(), port))
		if err == nil {
			return conn, nil
		}
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
	}
	return nil, errors.New("outbound connection failed")
}

func newWebhookClient() *http.Client {
	d := outboundDialer{
		lookup: net.DefaultResolver.LookupIPAddr,
		dial:   (&net.Dialer{Timeout: 5 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
	}
	return &http.Client{
		Timeout:       10 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		Transport: &http.Transport{
			// No environment proxy: it could resolve the original hostname again.
			Proxy:                 nil,
			DialContext:           d.DialContext,
			ForceAttemptHTTP2:     true,
			TLSHandshakeTimeout:   5 * time.Second,
			ResponseHeaderTimeout: 5 * time.Second,
			IdleConnTimeout:       30 * time.Second,
			MaxIdleConns:          20,
			MaxConnsPerHost:       4,
		},
	}
}
