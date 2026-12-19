import { useEffect, useState } from 'react';
import { parseNowPlaying, type NowPlayingData } from './nowPlaying';

export type NowPlayingStatus = 'loading' | 'ok' | 'error';

export interface NowPlayingState {
  status: NowPlayingStatus;
  /** The last good answer: kept through errors, so the list doesn't vanish when Last.fm hiccups. */
  data: NowPlayingData | null;
}

/** The longest wait between tries after errors. */
const MAX_BACKOFF_MS = 5 * 60_000;

/**
 * Polls a now-playing endpoint every `pollMs` (30 s by default), only while
 * it's wanted: no requests with a null `endpoint`, while `paused` (e.g. the
 * window is minimised) or while the tab is hidden; coming back fetches at
 * once. After an error the wait doubles, up to 5 minutes, and a success
 * resets it.
 */
export function useNowPlaying(
  endpoint: string | null,
  { pollMs = 30_000, paused = false }: { pollMs?: number; paused?: boolean } = {},
): NowPlayingState {
  const [state, setState] = useState<NowPlayingState>({ status: 'loading', data: null });
  const [visible, setVisible] = useState(() => document.visibilityState !== 'hidden');

  useEffect(() => {
    const onChange = () => setVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);

  useEffect(() => {
    if (!endpoint || paused || !visible) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;

    const poll = async () => {
      let data: NowPlayingData | null = null;
      try {
        const res = await fetch(endpoint, { signal: controller.signal, headers: { accept: 'application/json' } });
        if (res.ok) data = parseNowPlaying(await res.json());
      } catch { /* offline, aborted or not JSON: an error unless aborted, checked next */ }
      if (controller.signal.aborted) return;
      if (data) {
        failures = 0;
        setState({ status: 'ok', data });
      } else {
        failures += 1;
        setState((s) => ({ status: 'error', data: s.data }));
      }
      timer = setTimeout(poll, data ? pollMs : Math.min(pollMs * 2 ** failures, MAX_BACKOFF_MS));
    };
    void poll();

    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [endpoint, pollMs, paused, visible]);

  return state;
}
