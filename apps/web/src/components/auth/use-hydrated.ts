"use client";

import { useSyncExternalStore } from "react";

const noopSubscribe = () => () => {};

/**
 * False during server rendering and hydration, true afterwards. Submit buttons of the sign-in forms stay disabled until
 * then: a native (pre-hydration) POST from a no-referrer page arrives with `Origin: null`, which Next 16 refuses.
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(noopSubscribe, () => true, () => false);
}
