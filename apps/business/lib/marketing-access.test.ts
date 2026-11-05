import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { describe, expect, test } from "vitest";
import { config, proxy } from "../proxy";

describe("public marketing access", () => {
  test("applies page security to API-key management, not to actual API requests", () => {
    expect(unstable_doesMiddlewareMatch({ config, url: "/api-keys" })).toBe(true);
    expect(unstable_doesMiddlewareMatch({ config, url: "/api/v1/customers" })).toBe(false);
    expect(unstable_doesMiddlewareMatch({ config, url: "/_next/static/chunks/main.js" })).toBe(false);
  });

  test("validates image optimizer input before it reaches the Next.js handler", () => {
    expect(unstable_doesMiddlewareMatch({
      config,
      url: "/_next/image?url=%2Fmarketing%2Fcafe-hero-v2.webp&w=640&q=75",
    })).toBe(true);

    const valid = proxy(new NextRequest(
      "https://tappix.example/_next/image?url=%2Fmarketing%2Fcafe-hero-v2.webp&w=640&q=75",
    ));
    expect(valid.status).toBe(200);
    expect(valid.headers.get("cache-control")).toBeNull();

    for (const url of [
      "https://tappix.example/_next/image?url=%2Fetc%2Fpasswd&w=32&q=75",
      "https://tappix.example/_next/image?url=%2Fmarketing%2F..%2F..%2Fetc%2Fpasswd.png&w=32&q=75",
      "https://tappix.example/_next/image?url=https%3A%2F%2Fevil.example%2Fimage.png&w=32&q=75",
      "https://tappix.example/_next/image?url=%2Fmarketing%2Fcafe-hero-v2.webp%00.png&w=32&q=75",
    ]) {
      const response = proxy(new NextRequest(url));
      expect(response.status).toBe(400);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
    }
  });
  test("serves the landing page and its images without a business session", () => {
    for (const path of ["/welcome", "/demo", "/marketing/cafe-checkout.jpg", "/marketing/wallet-demo.png", "/legal/privacy", "/legal/terms", "/legal/consent", "/legal/cookies"]) {
      const response = proxy(new NextRequest(`https://tappix.example${path}`));
      expect(response.status).toBe(200);
      expect(response.headers.get("location")).toBeNull();
    }
  });

  test("demo access does not expose other demo-prefixed routes", () => {
    expect(proxy(new NextRequest("https://tappix.example/demo-admin")).status).toBe(307);
    expect(proxy(new NextRequest("https://tappix.example/legal-admin")).status).toBe(307);
  });

  test("still redirects visitors away from the business dashboard", () => {
    const response = proxy(new NextRequest("https://tappix.example/"));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("https://tappix.example/welcome");
  });

  test("keeps signed-in owners on the dashboard and protects customer-like business paths", () => {
    expect(proxy(new NextRequest("https://tappix.example/", { headers: { cookie: "tappix_access=test" } })).status).toBe(200);
    expect(proxy(new NextRequest("https://tappix.example/customers")).status).toBe(307);
    expect(proxy(new NextRequest("https://tappix.example/welcome-admin")).status).toBe(307);
  });

  test("uses a fresh script nonce and allows only same-origin camera access", () => {
    const a = proxy(new NextRequest("https://tappix.example/welcome"));
    const b = proxy(new NextRequest("https://tappix.example/welcome"));
    const csp = a.headers.get("content-security-policy");
    expect(csp).toContain("'nonce-");
    expect(csp).toContain("object-src 'none'");
    expect(csp).not.toEqual(b.headers.get("content-security-policy"));
    expect(a.headers.get("permissions-policy")).toContain("camera=(self)");
  });
});
