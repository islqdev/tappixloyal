# Production Network Boundary

Prepared 2026-10-09. This is a deployment contract, not evidence that a provider
firewall, domain, certificate or DDoS service has been configured.

## Repository Gate

Deployment and rollback must validate resolved Compose JSON with
`infrastructure/scripts/check-production-network.mjs` before any mutations. It
allows published TCP 80/443 on Caddy only, rejects host networking, privileged
containers, extra capabilities and Docker socket mounts. Data/monitoring ports
must not be published, including loopback bindings in the production stack.
This checks the selected Compose model only, not other containers or host daemons.
The same pre-mutation gate rejects `MIGRATION_DATABASE_URL` in resolved service
environments so an accidental runtime env-file entry cannot pass the release
check. Supply migration credentials only to the deployment process, never to the
API's runtime env file.

Production Compose does not provision PostgreSQL or Redis. Their endpoints need
separate private-network/access-list configuration. The example env requires
PostgreSQL certificate verification and Redis TLS/authentication. Do not deploy
the development Compose file as a shortcut to provision production databases.

## Before Enabling Internet Access

1. Choose the host, domain, approved administrator IP/VPN and edge provider.
2. Provider firewall: default deny inbound for BOTH IPv4 and IPv6. Permit SSH
   only from the approved admin IP/VPN, not the whole Internet. Preserve console
   recovery access and test a second SSH session before closing the first.
3. Allow HTTPS to the origin only from the chosen edge provider where supported.
   Document how certificate issuance/renewal works before restricting port 80.
   Database/Redis listeners must accept only the application's private clients.
4. Caddy obtains/renews the origin certificate. Verify public HTTPS, redirect from
   HTTP, valid certificate chain and expiry from a separate machine. Do not use
   `curl -k`, disable CA checking or use edge-to-origin plaintext to pass a test.
5. Configure edge DDoS/WAF controls and origin restrictions together. A proxied
   DNS record alone does not prevent requests directly to the origin IP.
6. Current Caddy overwrites `X-Real-IP` with the socket peer. Before introducing a
   CDN, configure its exact trusted proxy ranges and authenticated client-IP
   handling; otherwise clients share an edge-IP rate quota. Do not blindly trust
   `X-Forwarded-For`, `CF-Connecting-IP` or private address ranges from the Internet.
7. Never cache authentication, API, customer-card or recovery responses at the
   edge. Confirm QR/scanner requests, cookies and webhook delivery still work.

No firewall is applied by this repository automatically: the operator must first
know the admin source range, private database network and certificate strategy.
Do not disable Docker's firewall management. Published Docker ports can bypass
UFW's normal input rules, so UFW status alone is not proof of isolation.

## External Acceptance Record

Run checks only against your approved server/domain. Record UTC time and source
network, without credentials or customer data:

- Public hostname: valid HTTPS and the expected `/welcome` and `/health` bodies.
- Origin IP: direct HTTP/HTTPS access denied except explicitly approved sources.
- IPv4 AND IPv6: ports 5432, 6379, 8080, 3000, 9090, 9093, 9115 and 2019 closed
  or filtered externally; review every other listening port with `ss -lntup`.
- SSH works from admin IP/VPN and fails from an unauthorized source.
- Forged forwarding headers do not reset quotas; separate legitimate client IPs
  do not incorrectly share the CDN's quota after trusted-proxy configuration.
- A separate-host observer receives failure and recovery notifications.
- Provider overage rules, outbound traffic allowance, auto-top-up and budget
  hard stops are recorded. DDoS protection and rate limits are not invoice caps.

These are non-destructive reachability checks, not authorization for traffic
floods. A volumetric attack cannot be meaningfully tested from local Compose.

## Official References

Checked 2026-10-09:

- [Docker firewall and UFW interactions](https://docs.docker.com/engine/network/packet-filtering-firewalls/)
- [Origin protection options](https://developers.cloudflare.com/fundamentals/security/protect-your-origin-server/)
- [Caddy trusted proxy configuration](https://caddyserver.com/docs/caddyfile/options#trusted-proxies)

Cloudflare is an example, not a selected provider or an enabled integration.
