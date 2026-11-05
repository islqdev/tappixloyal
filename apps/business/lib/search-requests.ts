export const SEARCH_DEBOUNCE_MS = 300;

export function scheduleSearchRequest(
  run: (signal: AbortSignal) => void | Promise<void>,
  delay = SEARCH_DEBOUNCE_MS,
) {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    if (!controller.signal.aborted) void run(controller.signal);
  }, delay);

  return () => {
    clearTimeout(timer);
    controller.abort();
  };
}
