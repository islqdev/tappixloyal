import { afterEach, describe, expect, it, vi } from "vitest";
import { SEARCH_DEBOUNCE_MS, scheduleSearchRequest } from "./search-requests";

afterEach(() => {
  vi.useRealTimers();
});

describe("scheduleSearchRequest", () => {
  it("waits for the shared pause and cancels superseded work", async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];

    const cancelFirst = scheduleSearchRequest((signal) => {
      signals.push(signal);
    });
    await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS - 1);
    expect(signals).toHaveLength(0);

    cancelFirst();
    await vi.advanceTimersByTimeAsync(1);
    expect(signals).toHaveLength(0);

    const cancelSecond = scheduleSearchRequest((signal) => {
      signals.push(signal);
    });
    await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS);
    expect(signals).toHaveLength(1);
    expect(signals[0].aborted).toBe(false);

    cancelSecond();
    expect(signals[0].aborted).toBe(true);
  });
});
