import { render, screen, act } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { guestMilestone, GuestRewardCelebration } from "./guest-reward-celebration";
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();vi.restoreAllMocks();localStorage.clear();});
test("celebration follows the real configured target and complete server state",()=>{
 const state={mode:"stamps",target:5,visits:5,progress:5,eligible:true,reward:"Кофе"};
 expect(guestMilestone(state)).toBe("5:1");expect(guestMilestone({...state,visits:10})).toBe("5:2");
 for(const change of [{visits:4},{target:6},{eligible:false},{progress:4},{mode:"points"},{visits:NaN},{reward:""}]) expect(guestMilestone({...state,...change})).toBeNull();
 expect(guestMilestone({...state,target:6,visits:6,progress:6})).toBe("6:1");
});
test("one celebration per card and milestone; wait until QR is closed",()=>{
 vi.useFakeTimers();const account="celebration-once";
 const view=render(<GuestRewardCelebration account={account} milestone="5:1" active={false}/>);
 act(()=>vi.advanceTimersByTime(400));expect(screen.queryByRole("status")).toBeNull();
 view.rerender(<GuestRewardCelebration account={account} milestone="5:1" active/>);
 act(()=>vi.advanceTimersByTime(200));expect(screen.getByRole("status")).toHaveTextContent("Цель достигнута");
 act(()=>vi.advanceTimersByTime(4000));expect(screen.queryByRole("status")).toBeNull();view.unmount();
 const again=render(<GuestRewardCelebration account={account} milestone="5:1" active/>);
 act(()=>vi.advanceTimersByTime(200));expect(screen.queryByRole("status")).toBeNull();
 again.rerender(<GuestRewardCelebration account={account} milestone="5:2" active/>);
 act(()=>vi.advanceTimersByTime(200));expect(screen.getByRole("status")).toBeVisible();
});
test("reduced motion shows a quiet message without confetti",()=>{
 vi.useFakeTimers();vi.stubGlobal("matchMedia",()=>({matches:true,addEventListener:vi.fn(),removeEventListener:vi.fn()}));
 render(<GuestRewardCelebration account="reduced" milestone="5:1" active/>);
 act(()=>vi.advanceTimersByTime(200));expect(screen.getByRole("status")).toBeVisible();expect(screen.queryByTestId("guest-confetti")).toBeNull();
});
test("confetti escapes transformed card containers and is removed after playback",()=>{
 vi.useFakeTimers();
 const view=render(<div style={{transform:"rotate(4deg)",overflow:"hidden"}}><GuestRewardCelebration account="portal-card" milestone="6:1" active/></div>);
 act(()=>vi.advanceTimersByTime(200));
 expect(screen.getByTestId("guest-confetti").parentElement).toBe(document.body);
 expect(view.container.querySelector('[data-testid="guest-confetti"]')).toBeNull();
 act(()=>vi.advanceTimersByTime(4000));
 expect(screen.queryByTestId("guest-confetti")).toBeNull();
});
test("development effect replay does not consume a reward; each card has its own celebration",()=>{
 vi.useFakeTimers();
 const view=render(<StrictMode><GuestRewardCelebration account="strict-card-a" milestone="5:1" active/></StrictMode>);
 act(()=>vi.advanceTimersByTime(200));expect(screen.getByRole("status")).toBeVisible();
 view.unmount();
 render(<GuestRewardCelebration account="strict-card-b" milestone="5:1" active/>);
 act(()=>vi.advanceTimersByTime(200));expect(screen.getByRole("status")).toBeVisible();
});
test("blocked browser storage does not crash or replay the same reward within a page",()=>{
 vi.useFakeTimers();
 vi.spyOn(Storage.prototype,"getItem").mockImplementation(()=>{throw new Error("Blocked");});
 vi.spyOn(Storage.prototype,"setItem").mockImplementation(()=>{throw new Error("Blocked");});
 const view=render(<GuestRewardCelebration account="blocked-storage" milestone="5:1" active/>);
 act(()=>vi.advanceTimersByTime(200));expect(screen.getByRole("status")).toBeVisible();
 view.unmount();
 render(<GuestRewardCelebration account="blocked-storage" milestone="5:1" active/>);
 act(()=>vi.advanceTimersByTime(200));expect(screen.queryByRole("status")).toBeNull();
});
