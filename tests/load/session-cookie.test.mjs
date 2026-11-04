import assert from "node:assert/strict";
import test from "node:test";

import { accessCookieHeader } from "./session-cookie.mjs";

test("load sessions use the HttpOnly access cookie returned by login", () => {
  const header = accessCookieHeader({
    cookies: {
      tappix_access: [{ value: "signed-session" }],
    },
  });

  assert.equal(header, "tappix_access=signed-session");
});

test("load sessions fail closed when login did not issue an access cookie", () => {
  assert.throws(
    () => accessCookieHeader({ cookies: {} }),
    /access cookie/i,
  );
});
