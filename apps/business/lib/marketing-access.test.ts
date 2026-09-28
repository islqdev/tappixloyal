import { NextRequest } from "next/server";
import { describe, expect, test } from "vitest";
import { proxy } from "../proxy";

describe("public marketing access", () => {
  test("serves the landing page and its images without a business session", () => {
    for (const path of ["/welcome", "/marketing/cafe-checkout.jpg", "/marketing/wallet-demo.png"]) {
      const response = proxy(new NextRequest(`https://tappix.example${path}`));
      expect(response.status).toBe(200);
      expect(response.headers.get("location")).toBeNull();
    }
  });

  test("still redirects visitors away from the business dashboard", () => {
    const response = proxy(new NextRequest("https://tappix.example/"));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("https://tappix.example/login?next=%2F");
  });
});
