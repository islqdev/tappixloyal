import { afterEach, expect, test } from "vitest";
import { guestCardHeaders } from "./guest-card";
afterEach(()=>window.history.replaceState({},"","/"));
test("only an explicit valid wallet card ID scopes requests",()=>{
 window.history.replaceState({},"","/customer?card=bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb");
 expect(guestCardHeaders()).toEqual({"X-Tappix-Card":"bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"});
 window.history.replaceState({},"","/customer?card=arbitrary");expect(guestCardHeaders()).toEqual({});
 window.history.replaceState({},"","/login?card=bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb");expect(guestCardHeaders()).toEqual({});
});
