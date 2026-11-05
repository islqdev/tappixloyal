export function accessCookieHeader(response) {
  const accessCookie = response?.cookies?.tappix_access?.[0]?.value;
  if (!accessCookie) {
    throw new Error("Login response did not issue the tappix access cookie");
  }
  return `tappix_access=${accessCookie}`;
}
