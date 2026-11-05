import { csrfHeaders } from "./csrf";
import { sessionFetch } from "./session-fetch";

// Single source for where the API lives. Behind the production proxy this is a
// relative path; in development it names the API origin explicitly.
export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8080/api/v1";

// Uploaded files come back as absolute paths under /api/v1. They resolve as they
// are when the API shares the origin, and need the API origin in front when it
// does not. Derived from API_URL rather than from the port the panel happens to
// be served on.
export function assetUrlFrom(base: string, path: string) {
  try {
    return new URL(base).origin + path;
  } catch {
    return path;
  }
}

export const assetUrl = (path: string) => assetUrlFrom(API_URL, path);

export const OFFLINE_MESSAGE="Нет связи с сервером. Проверьте подключение и повторите.";
export const API_CONTRACT_VERSION = 1;
export type ApiCompatibility = "compatible" | "outdated" | "unavailable";

const ERROR_MESSAGES: Record<string, string> = {
  SLOT_UNAVAILABLE: "Это время уже занято. Выберите другое.",
  RATE_LIMITED: "Слишком много попыток. Попробуйте немного позже.",
  FORBIDDEN: "У вас нет доступа к этой операции.",
  ENTITLEMENT_REQUIRED: "Функция недоступна на текущем тарифе.",
};

// fetch rejects with a bare "Failed to fetch" when the request never reaches the
// API. That string used to surface straight into the panel, so translate it once
// here instead of in every caller.
async function send(url:string, init:RequestInit){try{return await fetch(url,init)}catch{throw new Error(OFFLINE_MESSAGE)}}

export async function checkApiCompatibility(): Promise<ApiCompatibility> {
  try {
    const response = await send(`${API_URL}/system/compatibility`, { credentials: "include" });
    if (response.status === 404) return "outdated";
    if (!response.ok) return "unavailable";
    const result = await response.json().catch(() => null);
    return result?.success && result.data?.contractVersion === API_CONTRACT_VERSION ? "compatible" : "outdated";
  } catch {
    return "unavailable";
  }
}

export type Pagination = { limit: number; hasMore: boolean; nextCursor?: string };
export type ApiPage<T> = { data: T; meta?: { pagination?: Pagination } };

async function request<T>(path:string, init:RequestInit={}): Promise<ApiPage<T>> {
	const makeHeaders=()=>({...(init.body instanceof FormData?{}:{"Content-Type":"application/json"}),...csrfHeaders(),...init.headers});
	let response: Response;
  try { response = await sessionFetch(API_URL, path, { ...init, headers: makeHeaders() }); }
  catch (error) {
    if (error instanceof TypeError) throw new Error(OFFLINE_MESSAGE);
    throw error;
  }
	// Drop the authenticated history entry and in-memory state at this boundary.
	if(response.status===401){window.location.replace("/login");throw new Error("Сессия истекла. Войдите заново.")}
	const result = await response.json().catch(()=>null);
	if (!result) throw new Error("Сервер вернул неожиданный ответ. Обновите страницу.");
	if (!result.success) {
    const error = result.error ?? {};
    throw new Error(ERROR_MESSAGES[error.code] ?? error.message ?? "Не удалось выполнить операцию.");
  }
	return { data: result.data as T, ...(result.meta ? { meta: result.meta } : {}) };
}

export async function api<T>(path:string, init:RequestInit={}) {
  return (await request<T>(path, init)).data;
}

export async function apiPage<T>(path:string, init:RequestInit={}) {
  return request<T>(path, init);
}

export async function revokeSession(audience: "business" | "platform" | "guest" = "business") {
  const suffix = audience === "business" ? "" : `?aud=${audience}`;
  const controller = new AbortController();
  // Keep the deadline active through the body read, not only response headers.
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await send(`${API_URL}/auth/logout${suffix}`, {
      method: "POST",
      credentials: "include",
      headers: csrfHeaders(audience),
      signal: controller.signal,
    });
    const result = await response.json().catch(() => null);
    controller.signal.throwIfAborted();
    if (!response.ok || result?.success !== true || result.data?.loggedOut !== true) {
      throw new Error("Не удалось выйти из аккаунта. Повторите попытку.");
    }
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error("Сервер не подтвердил выход вовремя. Повторите попытку.");
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

export async function logout(audience: "business" | "platform" = "business") {
  await revokeSession(audience);
  window.location.replace("/login");
}

export async function download(path:string, filename:string){const response=await fetch(`${API_URL}${path}`,{credentials:"include"});if(!response.ok)throw new Error("Не удалось скачать файл");const blob=await response.blob();const url=URL.createObjectURL(blob);const link=document.createElement("a");link.href=url;link.download=filename;link.click();URL.revokeObjectURL(url)}
