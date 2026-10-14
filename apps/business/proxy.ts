import { NextRequest, NextResponse } from "next/server";

const PUBLIC_PREFIXES = ["/welcome", "/login", "/join", "/r", "/site", "/customer", "/marketing", "/legal"];

function loginRedirect(request: NextRequest) {
  const url = new URL("/login", request.url);
  url.searchParams.set("next", `${request.nextUrl.pathname}${request.nextUrl.search}`);
  return NextResponse.redirect(url);
}

function route(request: NextRequest, headers: Headers) {
  const path = request.nextUrl.pathname;
  const next = () => NextResponse.next({ request: { headers } });
  if (path === "/demo") return next();
  if (PUBLIC_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))) {
    return next();
  }
  if (path === "/admin" || path.startsWith("/admin/")) {
    return request.cookies.has("tappix_platform_access") || request.cookies.has("tappix_platform_csrf") ? next() : loginRedirect(request);
  }
  if (request.cookies.has("tappix_access") || request.cookies.has("tappix_csrf")) return next();
  return path === "/" ? NextResponse.redirect(new URL("/welcome", request.url)) : loginRedirect(request);
}

export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const development = process.env.NODE_ENV === "development";
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    `connect-src 'self'${development ? " ws: wss:" : ""}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join("; ");
  const headers = new Headers(request.headers);
  headers.set("content-security-policy", csp);
  headers.set("x-nonce", nonce);
  const response = route(request, headers);
  response.headers.set("Content-Security-Policy", csp);
  response.headers.set("Permissions-Policy", "camera=(self), microphone=(), geolocation=()");
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export const config = {
  matcher: ["/((?!api(?:/|$)|_next/static|_next/image|favicon.ico|icon.png|tappix-mark.png|robots.txt).*)"],
};
