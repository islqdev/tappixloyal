import { afterEach, expect, test, vi } from "vitest";
import { sessionFetch } from "./session-fetch";

afterEach(() => {
  document.cookie = "tappix_csrf=; Max-Age=0; Path=/";
  vi.unstubAllGlobals();
});
const response = (status: number) => new Response("{}", { status });

test("guest and platform refreshes remain separate", async () => {
  const counts = new Map<string, number>();
  const mock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    counts.set(url, (counts.get(url) || 0) + 1);
    return response(url.includes("/auth/refresh?") || counts.get(url)! > 1 ? 200 : 401);
  });
  vi.stubGlobal("fetch", mock);
  const results = await Promise.all([
    sessionFetch("/api/v1", "/customer/me", {}, "guest"),
    sessionFetch("/api/v1", "/customer/wallet", {}, "guest"),
    sessionFetch("/api/v1", "/admin/dashboard", {}, "platform"),
    sessionFetch("/api/v1", "/admin/users", {}, "platform"),
  ]);
  expect(results.every(result => result.ok)).toBe(true);
  expect(counts.get("/api/v1/auth/refresh?aud=guest")).toBe(1);
  expect(counts.get("/api/v1/auth/refresh?aud=platform")).toBe(1);
});

test("does not replay or rotate after an unknown cross-tab session change", async () => {
  document.cookie = "tappix_csrf=before; Path=/";
  const lock = vi.fn(async (_name: string, work: () => Promise<boolean>) => {
    document.cookie = "tappix_csrf=after; Path=/";
    return work();
  });
  vi.stubGlobal("navigator", { locks: { request: lock } });
  const mock = vi.fn().mockResolvedValueOnce(response(401)).mockResolvedValueOnce(response(200));
  vi.stubGlobal("fetch", mock);
  await expect(sessionFetch("/api/v1", "/customers")).rejects.toThrow(/Сессия изменилась/);
  expect(mock).toHaveBeenCalledTimes(1);
  expect(mock.mock.calls.some(([url]) => String(url).includes("/auth/refresh"))).toBe(false);
});

test("refreshes an expired session but never automatically replays a mutation", async () => {
  const mock = vi.fn().mockResolvedValueOnce(response(401)).mockResolvedValueOnce(response(200));
  vi.stubGlobal("fetch", mock);
  await expect(sessionFetch("/api/v1", "/visits", { method: "POST", body: "{}" })).rejects.toThrow(/Повторите действие/);
  expect(mock.mock.calls.filter(([url]) => String(url).endsWith("/visits"))).toHaveLength(1);
  expect(mock.mock.calls.filter(([url]) => String(url).includes("/auth/refresh"))).toHaveLength(1);
});

test("late mutation 401 is not replayed after another request refreshes", async () => {
  let finish!: (value: Response) => void;
  let reads = 0;
  const mock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/visits")) return new Promise<Response>(resolve => { finish = resolve; });
    if (url.includes("/auth/refresh")) return response(200);
    return response(++reads === 1 ? 401 : 200);
  });
  vi.stubGlobal("fetch", mock);
  const mutation = sessionFetch("/late", "/visits", { method: "POST" });
  expect((await sessionFetch("/late", "/customers")).ok).toBe(true);
  const assertion = expect(mutation).rejects.toThrow(/Повторите действие/);
  finish(response(401));
  await assertion;
  expect(mock.mock.calls.filter(([url]) => String(url).endsWith("/visits"))).toHaveLength(1);
});

test("abort prevents a refresh without turning cancellation into a logout", async () => {
  const controller = new AbortController();
  vi.stubGlobal("fetch", vi.fn(async () => { controller.abort(); return response(401); }));
  await expect(sessionFetch("/api/v1", "/customers", { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
  expect(fetch).toHaveBeenCalledTimes(1);
});

test("failed rotation is cleared so a later request can retry", async () => {
  vi.stubGlobal("fetch", vi.fn()
    .mockResolvedValueOnce(response(401)).mockResolvedValueOnce(response(503))
    .mockResolvedValueOnce(response(401)).mockResolvedValueOnce(response(200))
    .mockResolvedValueOnce(response(200)));
  await expect(sessionFetch("/api/v1", "/customers")).rejects.toThrow(/временно недоступ/);
  expect((await sessionFetch("/api/v1", "/customers")).ok).toBe(true);
});

test("drains a rejected refresh response so the browser can release the request", async () => {
  const original = response(401);
  const refresh = response(401);
  vi.stubGlobal("fetch", vi.fn()
    .mockResolvedValueOnce(original)
    .mockResolvedValueOnce(refresh));

  await expect(sessionFetch("/api/v1", "/customer/me", {}, "guest"))
    .resolves.toBe(original);
  expect(refresh.bodyUsed).toBe(true);
});
