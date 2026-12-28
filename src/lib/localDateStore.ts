/**
 * Shared local "today" for date-dependent views.
 *
 * Pages read today's local calendar date through `useLocalToday()` instead of
 * reading the clock once when they render, so an app left open across
 * midnight (or resumed the next day) recalculates. The value is always read
 * fresh from the clock; this module only decides WHEN to tell React to look
 * again: at local midnight and whenever the app returns to the foreground.
 */
import { useSyncExternalStore } from "react";
import { localToday } from "@/lib/taxYearContext";

let lastSeen: string | null = null;
const listeners = new Set<() => void>();

/** Today's local calendar date (YYYY-MM-DD), read from the clock. */
export function getLocalToday(): string {
  return localToday();
}

export function subscribeLocalToday(cb: () => void): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

/** Re-reads the clock; notifies subscribers only when the date has changed. */
export function refreshLocalToday(): boolean {
  const next = getLocalToday();
  if (lastSeen === null) { lastSeen = next; return false; }
  if (next === lastSeen) return false;
  lastSeen = next;
  for (const l of [...listeners]) l();
  return true;
}

/** Milliseconds until just after the next local midnight. */
export function msUntilNextLocalMidnight(now: Date = new Date()): number {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 250);
  return Math.max(250, next.getTime() - now.getTime());
}

// Background tabs throttle timers, so the midnight timer is re-armed at most
// this far ahead and resume events cover the rest.
const MAX_WAIT_MS = 15 * 60 * 1000;

/**
 * Starts the refresh: a timer for local midnight plus foreground/resume
 * events. Call once from the app root; returns a stop function.
 */
export function startLocalDateRefresh(): () => void {
  lastSeen = getLocalToday();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    timer = setTimeout(() => { refreshLocalToday(); arm(); }, Math.min(msUntilNextLocalMidnight(), MAX_WAIT_MS));
  };
  const onResume = () => {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    refreshLocalToday();
  };
  arm();
  if (typeof window !== "undefined") {
    document.addEventListener("visibilitychange", onResume);
    window.addEventListener("focus", onResume);
    window.addEventListener("pageshow", onResume);
    window.addEventListener("online", onResume);
  }
  return () => {
    if (timer) clearTimeout(timer);
    if (typeof window !== "undefined") {
      document.removeEventListener("visibilitychange", onResume);
      window.removeEventListener("focus", onResume);
      window.removeEventListener("pageshow", onResume);
      window.removeEventListener("online", onResume);
    }
  };
}

/** Today's local date; the component re-renders when the date changes. */
export function useLocalToday(): string {
  return useSyncExternalStore(subscribeLocalToday, getLocalToday, getLocalToday);
}
