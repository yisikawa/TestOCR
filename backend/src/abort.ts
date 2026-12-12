// Merges a per-request timeout with an optional caller signal, so engine
// calls stop both on their own timeout and when the page is superseded.
export function combineSignals(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([timeout, signal]) : timeout;
}
