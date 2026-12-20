/**
 * The request's time budget. Lambda stops the function at its timeout, so every
 * upstream wait is capped by what is left, minus a reserve for sending the answer.
 */
export const RESERVE_MS = 2000;
// Without a Lambda context (local dev server), behave like the 29 s function.
export const FALLBACK_BUDGET_MS = 29000;

export const UNLIMITED = Object.freeze({ timeLeftMs: () => Infinity });

/** A budget that runs out reserveMs before totalMs from now. */
export function createBudget(totalMs, reserveMs = RESERVE_MS, now = Date.now) {
  const deadline = now() + totalMs - reserveMs;
  return Object.freeze({ timeLeftMs: () => Math.max(0, deadline - now()) });
}

/** The budget for one Lambda invocation (context.getRemainingTimeInMillis). */
export function budgetFromContext(context, now = Date.now) {
  const remaining =
    typeof context?.getRemainingTimeInMillis === 'function'
      ? context.getRemainingTimeInMillis()
      : FALLBACK_BUDGET_MS;
  return createBudget(Number.isFinite(remaining) ? remaining : FALLBACK_BUDGET_MS, RESERVE_MS, now);
}
