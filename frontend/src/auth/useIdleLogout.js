// NFR08: sign the user out after 30 minutes without activity (GP1 Fig. 22:
// "the session ends either through manual logout or a 30-minute inactivity
// timeout").
//
//   const idle = useIdleLogout(onTimeout);
//   idle.secondsLeft   null, or the countdown shown in the warning
//   idle.stayActive()  "Stay signed in"
//
// Activity = mouse, keyboard, touch or scroll in the app. The time of the
// last activity is kept in localStorage, so every open tab shares it: working
// in one tab keeps the others signed in, and they all time out together.
//
// Background requests (the notification bell polls every minute) do not
// count, so the timer measures the person, not the page. This runs in the
// browser: the token itself stays valid until it expires (JWT_EXPIRES_IN),
// but it is removed from the browser at the timeout, so it can no longer be
// used from here.
import { useCallback, useEffect, useRef, useState } from 'react';

export const IDLE_TIMEOUT_MINUTES = Number(import.meta.env.VITE_IDLE_TIMEOUT_MINUTES) || 30;
const TIMEOUT_MS = IDLE_TIMEOUT_MINUTES * 60 * 1000;
const WARNING_MS = Math.min(2 * 60 * 1000, TIMEOUT_MS / 2);   // warn 2 minutes before
const KEY = 'rj.lastActivity';
const SAVE_EVERY_MS = 5000;        // write to storage at most this often
const CHECK_EVERY_MS = 1000;
const EVENTS = ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll', 'wheel'];

// null when nothing is stored (or storage is blocked). A time in the future
// (another tab's clock was off) counts as now, so it cannot delay the timeout.
function readLast() {
  try {
    const value = Number(localStorage.getItem(KEY)) || null;
    return value && Math.min(value, Date.now());
  } catch {
    return null;
  }
}

function saveLast(time) {
  try {
    localStorage.setItem(KEY, String(time));
  } catch {
    // Storage blocked: this tab still times out on its own clock.
  }
}

// Called on sign-in, so an old time left by an earlier session never counts.
export function markActive() {
  saveLast(Date.now());
}

export default function useIdleLogout(onTimeout) {
  const [secondsLeft, setSecondsLeft] = useState(null);
  const lastSaved = useRef(0);
  const local = useRef(0);   // fallback when storage is blocked (set on mount)
  const warning = useRef(false);
  const timeoutRef = useRef(onTimeout);
  useEffect(() => { timeoutRef.current = onTimeout; }, [onTimeout]);

  const record = useCallback((force = false) => {
    const now = Date.now();
    local.current = now;
    if (force || now - lastSaved.current > SAVE_EVERY_MS) {
      lastSaved.current = now;
      saveLast(now);
    }
  }, []);

  useEffect(() => {
    // Coming back to a remembered session after a long break (laptop closed,
    // browser reopened) is a timeout too, not a fresh start.
    const stored = readLast();
    if (stored && Date.now() - stored >= TIMEOUT_MS) {
      timeoutRef.current();
      return undefined;
    }
    record(true);   // opening the app counts as activity

    // While the warning is open, only "Stay signed in" keeps the session:
    // moving the mouse towards the button should not hide it.
    const onActivity = () => { if (!warning.current) record(); };
    EVENTS.forEach((e) => window.addEventListener(e, onActivity, { passive: true }));

    const timer = setInterval(() => {
      const last = Math.max(readLast() ?? 0, local.current);
      const idle = Date.now() - last;
      if (idle >= TIMEOUT_MS) {
        clearInterval(timer);
        timeoutRef.current();
      } else if (idle >= TIMEOUT_MS - WARNING_MS) {
        warning.current = true;
        setSecondsLeft(Math.ceil((TIMEOUT_MS - idle) / 1000));
      } else if (warning.current) {
        // Another tab was used: close this tab's warning too.
        warning.current = false;
        setSecondsLeft(null);
      }
    }, CHECK_EVERY_MS);

    return () => {
      clearInterval(timer);
      EVENTS.forEach((e) => window.removeEventListener(e, onActivity));
    };
  }, [record]);

  const stayActive = useCallback(() => {
    warning.current = false;
    setSecondsLeft(null);
    record(true);
  }, [record]);

  return { secondsLeft, stayActive };
}
