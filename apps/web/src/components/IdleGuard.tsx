'use client';
// D-83: watches for real input, sends the heartbeat (at most once a minute), shows the 1-minute warning and
// signs out at the deadline. The server enforces the timeout on its own; this only makes it visible.
// Mouse movement alone does not count: input = click/tap, key, scroll/wheel, touch.
import { useEffect, useRef, useState } from 'react';
import { getIdleDeadline, onIdleDeadline, sendHeartbeat } from '@/lib/api';
import {
  HEARTBEAT_EVERY_MS,
  idleChannel,
  lastHeartbeatAt,
  markHeartbeat,
  shareDeadline,
  signOutIdle,
} from '@/lib/idle';

import { t } from '@/lib/i18n';

const WARN_MS = 60_000;
const INPUT_EVENTS = ['pointerdown', 'keydown', 'scroll', 'wheel', 'touchstart'] as const;

export function IdleGuard() {
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const trailing = useRef<number | null>(null);

  useEffect(() => {
    idleChannel();
    const offDeadline = onIdleDeadline(shareDeadline);

    const beat = () => {
      trailing.current = null;
      markHeartbeat(Date.now());
      void sendHeartbeat();
    };
    // First input after a quiet minute: heartbeat now. More input within the minute: one heartbeat when the
    // minute is up, so the server never lags the user by more than a minute.
    const onInput = () => {
      const since = Date.now() - lastHeartbeatAt();
      if (since >= HEARTBEAT_EVERY_MS) beat();
      else trailing.current ??= window.setTimeout(beat, HEARTBEAT_EVERY_MS - since);
    };

    const tick = () => {
      const deadline = getIdleDeadline();
      if (!deadline) return;
      const ms = deadline - Date.now();
      if (ms <= 0) {
        signOutIdle();
        return;
      }
      setSecondsLeft(ms <= WARN_MS ? Math.ceil(ms / 1000) : null);
    };

    for (const ev of INPUT_EVENTS) window.addEventListener(ev, onInput, { capture: true, passive: true });
    // Background tabs run timers late; check again as soon as the tab is visible.
    document.addEventListener('visibilitychange', tick);
    const iv = window.setInterval(tick, 1000);
    tick();
    return () => {
      offDeadline();
      for (const ev of INPUT_EVENTS) window.removeEventListener(ev, onInput, { capture: true });
      document.removeEventListener('visibilitychange', tick);
      window.clearInterval(iv);
      if (trailing.current !== null) window.clearTimeout(trailing.current);
    };
  }, []);

  if (secondsLeft === null) return null;
  return (
    <div className="idle-warn" role="alertdialog" aria-live="assertive" aria-labelledby="idle-warn-text">
      <p id="idle-warn-text">{t('idleGuard.youWillBeSignedOut', { count: secondsLeft })}</p>
      {/* The click itself is the activity: the input listener sends the heartbeat. */}
      <button className="btn primary" autoFocus>
        {t('idleGuard.staySignedIn')}
      </button>
    </div>
  );
}
