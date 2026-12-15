import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useNowPlaying } from '../useNowPlaying';

const URL_ = 'https://np.test/';
const BODY = { nowPlaying: null, recent: [{ title: 'Near Dark', artist: 'Burial', playedAt: 1 }], fetchedAt: 2 };
const ok = (body: unknown = BODY) => new Response(JSON.stringify(body), { status: 200 });

let fetchMock: ReturnType<typeof vi.fn>;
let visibility: DocumentVisibilityState = 'visible';
const setVisibility = (v: DocumentVisibilityState) => {
  visibility = v;
  document.dispatchEvent(new Event('visibilitychange'));
};
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const calls = () => fetchMock.mock.calls.filter(([u]) => u === URL_).length;

beforeEach(() => {
  vi.useFakeTimers();
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  fetchMock = vi.fn(async () => ok());
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('useNowPlaying', () => {
  it('starts loading, fetches on start and becomes ok', async () => {
    const { result } = renderHook(() => useNowPlaying(URL_));
    expect(result.current.status).toBe('loading');
    await tick(0);
    expect(calls()).toBe(1);
    expect(result.current.status).toBe('ok');
    expect(result.current.data?.recent[0].title).toBe('Near Dark');
  });

  it('polls every pollMs', async () => {
    renderHook(() => useNowPlaying(URL_, { pollMs: 1000 }));
    await tick(0);
    await tick(3000);
    expect(calls()).toBe(4);
  });

  it('polls every 30 seconds by default', async () => {
    renderHook(() => useNowPlaying(URL_));
    await tick(0);
    await tick(29_999);
    expect(calls()).toBe(1);
    await tick(1);
    expect(calls()).toBe(2);
  });

  it('keeps the last good data on an error', async () => {
    const { result } = renderHook(() => useNowPlaying(URL_, { pollMs: 1000 }));
    await tick(0);
    fetchMock.mockImplementation(async () => new Response('{"error":"x"}', { status: 502 }));
    await tick(1000);
    expect(result.current.status).toBe('error');
    expect(result.current.data?.recent[0].title).toBe('Near Dark');
  });

  it('treats a 200 with an unusable body as an error', async () => {
    fetchMock.mockImplementation(async () => ok({ error: 'x' }));
    const { result } = renderHook(() => useNowPlaying(URL_));
    await tick(0);
    expect(result.current).toEqual({ status: 'error', data: null });
  });

  it('treats invalid JSON as an error', async () => {
    fetchMock.mockImplementation(async () => new Response('<html>', { status: 200 }));
    const { result } = renderHook(() => useNowPlaying(URL_));
    await tick(0);
    expect(result.current.status).toBe('error');
  });

  it('backs off after errors and resets on success', async () => {
    fetchMock.mockImplementation(async () => { throw new TypeError('offline'); });
    renderHook(() => useNowPlaying(URL_, { pollMs: 1000 }));
    await tick(0);
    expect(calls()).toBe(1);
    await tick(1000);
    expect(calls()).toBe(1); // waits 2000 after the first failure
    await tick(1000);
    expect(calls()).toBe(2);
    await tick(3999);
    expect(calls()).toBe(2); // then 4000
    fetchMock.mockImplementation(async () => ok());
    await tick(1);
    expect(calls()).toBe(3);
    await tick(1000);
    expect(calls()).toBe(4); // back to pollMs
  });

  it('caps the backoff at 5 minutes', async () => {
    fetchMock.mockImplementation(async () => { throw new TypeError('offline'); });
    renderHook(() => useNowPlaying(URL_, { pollMs: 100_000 }));
    await tick(0); // fail 1 → 200 s
    await tick(200_000); // fail 2 → 400 s, capped to 300 s
    expect(calls()).toBe(2);
    await tick(300_000);
    expect(calls()).toBe(3);
  });

  it('does nothing with a null endpoint', async () => {
    renderHook(() => useNowPlaying(null, { pollMs: 1000 }));
    await tick(5000);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does nothing while paused, and fetches at once when unpaused', async () => {
    const { rerender } = renderHook(({ paused }) => useNowPlaying(URL_, { pollMs: 1000, paused }), { initialProps: { paused: true } });
    await tick(5000);
    expect(calls()).toBe(0);
    rerender({ paused: false });
    await tick(0);
    expect(calls()).toBe(1);
  });

  it('stops while the tab is hidden and refetches when shown', async () => {
    renderHook(() => useNowPlaying(URL_, { pollMs: 1000 }));
    await tick(0);
    act(() => setVisibility('hidden'));
    await tick(5000);
    expect(calls()).toBe(1);
    act(() => setVisibility('visible'));
    await tick(0);
    expect(calls()).toBe(2);
  });

  it('aborts the request on unmount, without a late state update', async () => {
    const errors = vi.spyOn(console, 'error');
    let signal: AbortSignal | undefined;
    fetchMock.mockImplementation((_u: string, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>((resolve) => setTimeout(() => resolve(ok()), 500));
    });
    const { unmount } = renderHook(() => useNowPlaying(URL_));
    await tick(0);
    unmount();
    expect(signal?.aborted).toBe(true);
    await tick(1000);
    expect(errors).not.toHaveBeenCalled();
  });

  it('aborts when the endpoint goes null, and the old answer never lands', async () => {
    let signal: AbortSignal | undefined;
    fetchMock.mockImplementation((_u: string, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>((resolve) => setTimeout(() => resolve(ok()), 500));
    });
    const { result, rerender } = renderHook(({ ep }) => useNowPlaying(ep), { initialProps: { ep: URL_ as string | null } });
    await tick(0);
    rerender({ ep: null });
    expect(signal?.aborted).toBe(true);
    await tick(1000);
    expect(result.current.data).toBeNull();
  });
});
