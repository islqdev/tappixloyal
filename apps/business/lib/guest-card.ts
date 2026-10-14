export function guestCardHeaders(): Record<string, string> {
  if (typeof window === "undefined" || window.location.pathname !== "/customer") return {};
  const card = new URLSearchParams(window.location.search).get("card");
  return card && /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(card)
    ? { "X-Tappix-Card": card } : {};
}
