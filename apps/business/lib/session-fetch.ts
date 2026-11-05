import { csrfHeaders, csrfToken } from "./csrf";
import { guestCardHeaders } from "./guest-card";

type Audience = "business" | "platform" | "guest";
type RefreshState = { generation: number; pending?: Promise<boolean> };
const states = new Map<string, RefreshState>();

export async function drainResponse(response: Response) {
  if (response.bodyUsed || !response.body) return;
  try {
    await response.arrayBuffer();
  } catch {
    // The caller already has the status it needs. Draining is best-effort so a
    // disconnected response cannot replace the original authentication result.
  }
}

// One rotation per audience. The generation also covers late 401 responses
// that started before a completed refresh, not just overlapping refresh calls.
export async function sessionFetch(base: string, path: string, init: RequestInit = {}, audience: Audience = "business"): Promise<Response> {
  const key = `${base}:${audience}`;
  const state = states.get(key) ?? { generation: 0 };
  states.set(key, state);
  const generation = state.generation;
  const csrf = csrfToken(audience);
  const cardHeaders = audience === "guest" && path.startsWith("/customer/") && path !== "/customer/cards" ? guestCardHeaders() : {};
  const send = () => {
    const headers = new Headers(init.headers);
    Object.entries(csrfHeaders(audience)).forEach(([name, value]) => headers.set(name, value));
    Object.entries(cardHeaders).forEach(([name, value]) => headers.set(name, value));
    return fetch(`${base}${path}`, { ...init, credentials: "include", headers });
  };
  const replay = () => {
    // A workspace/account can change while the request waits. Never repeat a
    // write with newly issued cookies on the caller's behalf.
    if (!["GET", "HEAD"].includes((init.method ?? "GET").toUpperCase())) {
      throw new Error("Сессия обновилась. Проверьте открытый аккаунт. Повторите действие.");
    }
    return send();
  };
  const response = await send();
  if (response.status !== 401) return response;
  init.signal?.throwIfAborted();
  if (state.generation !== generation) return replay();
  if (!state.pending) {
    const rotate = async () => {
      // A changed nonce may mean login/workspace switching, not just refresh.
      // Without a verified identity binding, require an explicit reload.
      if (csrfToken(audience) !== csrf) {
        throw new Error("Сессия изменилась в другой вкладке. Обновите страницу.");
      }
      const suffix = audience === "business" ? "" : `?aud=${audience}`;
      const refreshed = await fetch(`${base}/auth/refresh${suffix}`, {
        method: "POST", credentials: "include", headers: csrfHeaders(audience),
      });
      const refreshOK = refreshed.ok;
      const refreshStatus = refreshed.status;
      await drainResponse(refreshed);
      if (refreshOK) {
        state.generation++;
        return true;
      }
      if (refreshStatus === 401) return false;
      throw new Error("Обновление сессии временно недоступно. Повторите попытку.");
    };
    const rotateWithLock = async () => {
      if (typeof navigator !== "undefined" && navigator.locks) {
        return await navigator.locks.request(`tappix-refresh:${key}`, rotate);
      }
      return rotate();
    };
    state.pending = rotateWithLock().finally(() => { state.pending = undefined; });
  }
  const refreshed = await state.pending;
  init.signal?.throwIfAborted();
  return refreshed ? replay() : response;
}
