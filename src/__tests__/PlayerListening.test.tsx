import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AudioEngine } from '../../core/index.js';
import { Player } from '../Player';

// Stand-in for @dreamdesk/ui's Window that records its props (as in Player.test.tsx)
const windowProps = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock('@dreamdesk/ui', () => ({
  Window: (props: Record<string, unknown> & { children?: ReactNode }) => {
    windowProps.current = props;
    return <div data-testid="window">{props.children}</div>;
  },
}));

const TRACKS = [{ title: 'Rival Dealer', artist: 'Burial', src: '/rival.mp3' }];
const EP = 'https://np.test/';
const LISTENING = { endpoint: EP };
const NOW_S = 1765750000;
const LIVE_BODY = {
  nowPlaying: { title: 'Archangel', artist: 'Burial', nowPlaying: true },
  recent: [{ title: 'Near Dark', artist: 'Burial', playedAt: NOW_S - 12 * 60 }],
  fetchedAt: NOW_S,
};

// The endpoint answers `answer()`; anything else (track bytes) as the setup does
let answer: () => Promise<Response>;
const realFetch = globalThis.fetch;
const fetchMock = vi.fn((url: RequestInfo | URL, init?: RequestInit) =>
  (String(url) === EP ? answer() : realFetch(url, init)));
const json = (body: unknown, status = 200) => async () => new Response(JSON.stringify(body), { status });
const endpointCalls = () => fetchMock.mock.calls.filter(([u]) => String(u) === EP).length;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

let frames: FrameRequestCallback[] = [];
beforeEach(() => {
  frames = [];
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.push(cb); return frames.length; });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockClear();
  answer = json(LIVE_BODY);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const neon = () => document.querySelector('.dd-player__neon')?.textContent;
const live = () => document.querySelector('.dd-player__live')?.textContent;
const playBtn = () => screen.queryByRole('button', { name: 'Play' });
const rows = () => [...document.querySelectorAll('.dd-player__track-items li')];

describe('Player Listening mode', () => {
  it('shows no FM toggle without the listening prop, even with defaultMode="listening"', () => {
    render(<Player initialTracks={TRACKS} defaultMode="listening" />);
    expect(screen.queryByText('FM')).toBeNull();
    expect(playBtn()).not.toBeNull();
    expect(fetchMock.mock.calls.some(([u]) => String(u) === EP)).toBe(false);
  });

  it('FM switches to Listening and back, and reports it', async () => {
    const onModeChange = vi.fn();
    render(<Player initialTracks={TRACKS} listening={LISTENING} onModeChange={onModeChange} />);
    expect(endpointCalls()).toBe(0); // nothing fetched in Files mode
    const fm = screen.getByText('FM');
    expect(fm.getAttribute('aria-pressed')).toBe('false');
    await act(async () => { fireEvent.click(fm); });
    expect(onModeChange).toHaveBeenLastCalledWith('listening');
    expect(fm.getAttribute('aria-pressed')).toBe('true');
    expect(playBtn()).toHaveProperty('disabled', true);
    await act(async () => { fireEvent.click(fm); });
    expect(onModeChange).toHaveBeenLastCalledWith('files');
    expect(playBtn()).toHaveProperty('disabled', false);
    expect(neon()).toBe('Rival Dealer — Burial');
  });

  it('puts FM in the bottom row of buttons, leaving EQ and PL alone in theirs (it does not fit there)', () => {
    render(<Player initialTracks={TRACKS} listening={LISTENING} />);
    const fm = screen.getByText('FM');
    expect(fm.closest('.dd-player__controls')).not.toBeNull();
    expect(fm.className).toContain('dd-player__toggle');
    expect([...document.querySelectorAll('.dd-player__panels button')].map((b) => b.textContent)).toEqual(['EQ', 'PL']);
  });

  it('the right-click menu has a Listening checkbox', async () => {
    const onModeChange = vi.fn();
    render(<Player initialTracks={TRACKS} listening={LISTENING} onModeChange={onModeChange} />);
    await act(async () => { fireEvent.contextMenu(document.querySelector('.dd-player__body')!); });
    const item = screen.getByRole('menuitemcheckbox', { name: 'Listening' });
    expect(item.getAttribute('aria-checked')).toBe('false');
    await act(async () => { fireEvent.click(item); });
    expect(onModeChange).toHaveBeenCalledWith('listening');
    expect(playBtn()).toHaveProperty('disabled', true);
  });

  it('shows the live track with LIVE', async () => {
    render(<Player listening={LISTENING} defaultMode="listening" />);
    await settle();
    expect(neon()).toBe('Burial - Archangel');
    expect(live()).toBe('LIVE');
  });

  it('shows how long ago when nothing is live', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW_S * 1000);
    answer = json({ ...LIVE_BODY, nowPlaying: null });
    render(<Player listening={LISTENING} defaultMode="listening" />);
    await settle();
    expect(neon()).toBe('Burial - Near Dark');
    expect(live()).toBe('12 min ago');
  });

  it('lists the live track then recent scrobbles, not playable', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW_S * 1000);
    render(<Player initialTracks={TRACKS} listening={LISTENING} defaultMode="listening" defaultFullscreen />);
    await settle();
    expect(document.querySelector('.dd-player__playlist-header')?.textContent).toBe('recently played');
    const [first, second] = rows();
    expect(rows()).toHaveLength(2);
    expect(first.className).toContain('active');
    expect(first.textContent).toBe('LIVEBurial - Archangel');
    expect(second.textContent).toBe('12 min agoBurial - Near Dark');
    expect(first.getAttribute('tabindex')).toBeNull();
    const play = vi.mocked(HTMLMediaElement.prototype.play);
    play.mockClear();
    await act(async () => { fireEvent.doubleClick(second); });
    expect(play).not.toHaveBeenCalled();
    expect(screen.queryByText('ADD')).toBeNull();
    expect(document.querySelector('.dd-player__playlist-time')?.textContent).toBe('last.fm');
  });

  it('shows connecting while the first answer is on its way', () => {
    answer = () => new Promise<Response>(() => {});
    render(<Player listening={LISTENING} defaultMode="listening" />);
    expect(neon()).toBe('connecting to last.fm…');
  });

  it('shows nothing played yet for an empty answer', async () => {
    answer = json({ nowPlaying: null, recent: [], fetchedAt: NOW_S });
    render(<Player listening={LISTENING} defaultMode="listening" />);
    await settle();
    expect(neon()).toBe('nothing played yet');
    expect(live()).toBe('');
  });

  it("shows couldn't reach last.fm when the endpoint fails", async () => {
    answer = json({ error: 'last.fm unreachable' }, 502);
    render(<Player listening={LISTENING} defaultMode="listening" defaultFullscreen />);
    await settle();
    expect(neon()).toBe("couldn't reach last.fm");
    expect(document.querySelector('.dd-player__playlist-time')?.textContent).toBe("couldn't reach last.fm");
  });

  it('keeps the last good list when a later poll fails', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    render(<Player listening={{ endpoint: EP, pollMs: 1000 }} defaultMode="listening" defaultFullscreen />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    answer = json({ error: 'x' }, 502);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(neon()).toBe('Burial - Archangel');
    expect(rows()).toHaveLength(2);
    expect(document.querySelector('.dd-player__playlist-time')?.textContent).toBe("couldn't reach last.fm");
  });

  it('keeps the Files layout in Listening, with everything but PL and FM disabled', async () => {
    render(<Player initialTracks={TRACKS} listening={LISTENING} defaultMode="listening" defaultFullscreen />);
    await settle();
    // Same pieces as in Files mode
    expect(document.querySelector('canvas')).not.toBeNull();
    expect(document.querySelector('.dd-player__kbps')).not.toBeNull();
    expect(document.querySelector('.dd-player__eq')).not.toBeNull();
    expect([...document.querySelectorAll('.dd-player__controls button')].map((b) => b.getAttribute('aria-label') ?? b.textContent))
      .toEqual(['Previous', 'Pause', 'Play', 'Stop', 'Next', 'Open file', 'FM', 'Shuffle', 'Repeat']);
    // Only PL and FM still work
    const enabled = [...document.querySelectorAll<HTMLButtonElement | HTMLInputElement>('[data-testid="window"] button, [data-testid="window"] input')]
      .filter((el) => !el.disabled && el.type !== 'file')
      .map((el) => el.getAttribute('aria-label') ?? el.textContent);
    expect(enabled).toEqual(['PL', 'FM']);
    // Nothing of the paused song's time or bitrate
    expect([...document.querySelectorAll('.dd-player__seek-time')].map((e) => e.textContent)).toEqual(['0:00', '-0:00']);
    expect(document.querySelector('.dd-player__kbps .dd-player__screen-value')?.textContent).toBe('');
  });

  it('disables the transport, Equalizer and Visualization in the right-click menu in Listening', async () => {
    render(<Player initialTracks={TRACKS} listening={LISTENING} defaultMode="listening" onVisualizerToggle={vi.fn()} />);
    await act(async () => { fireEvent.contextMenu(document.querySelector('.dd-player__body')!); });
    for (const name of ['Play', 'Pause', 'Stop', 'Previous', 'Next']) {
      expect(screen.getByRole('menuitem', { name })).toHaveProperty('disabled', true);
    }
    for (const name of ['Equalizer', 'Visualization']) {
      expect(screen.getByRole('menuitemcheckbox', { name })).toHaveProperty('disabled', true);
    }
    expect(screen.getByRole('menuitemcheckbox', { name: 'Playlist' })).toHaveProperty('disabled', false);
  });

  it('pauses the song when switching to Listening, and ignores Z X C V B', async () => {
    // Inside the Player means inside its window (as in Player.test.tsx), so keys reach it
    vi.spyOn(Element.prototype, 'closest').mockImplementation(function (this: Element, sel: string) {
      if (sel === '.dd-window') return document.querySelector('[data-testid="window"]');
      return Element.prototype.matches.call(this, sel) ? this : null;
    });
    render(<Player initialTracks={TRACKS} listening={LISTENING} />);
    await act(async () => { fireEvent.click(playBtn()!); });
    const pause = vi.mocked(HTMLMediaElement.prototype.pause);
    const play = vi.mocked(HTMLMediaElement.prototype.play);
    pause.mockClear();
    await act(async () => { fireEvent.click(screen.getByText('FM')); });
    expect(pause).toHaveBeenCalled();
    play.mockClear();
    const start = vi.spyOn(AudioEngine.prototype, 'start');
    const body = document.querySelector('.dd-player__body')!;
    fireEvent.pointerDown(body);
    for (const key of ['x', 'c', 'b', 'z']) await act(async () => { fireEvent.keyDown(body, { key }); });
    expect(start).not.toHaveBeenCalled();
    expect(play).not.toHaveBeenCalled();
    // Back in Files, X plays again (so the check above isn't vacuous)
    await act(async () => { fireEvent.click(screen.getByText('FM')); });
    await act(async () => { fireEvent.keyDown(body, { key: 'x' }); });
    expect(start).toHaveBeenCalled();
  });

  it('the media keys do nothing in Listening', async () => {
    const session = { metadata: null, playbackState: 'none', setActionHandler: vi.fn(), setPositionState: vi.fn() };
    Object.defineProperty(navigator, 'mediaSession', { value: session, configurable: true });
    vi.stubGlobal('MediaMetadata', class { constructor(init: object) { Object.assign(this, init); } });
    const handler = (action: string) => {
      const set = session.setActionHandler.mock.calls.filter(([a, h]) => a === action && h);
      return set[set.length - 1]![1] as () => void;
    };
    try {
      const start = vi.spyOn(AudioEngine.prototype, 'start');
      render(<Player initialTracks={TRACKS} listening={LISTENING} defaultMode="listening" />);
      await act(async () => { handler('play')(); handler('nexttrack')(); });
      expect(start).not.toHaveBeenCalled();
      await act(async () => { fireEvent.click(screen.getByText('FM')); });
      await act(async () => { handler('play')(); });
      expect(start).toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(navigator, 'mediaSession');
    }
  });

  it('drops LIVE and says offline when the endpoint stops answering', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    render(<Player listening={{ endpoint: EP, pollMs: 1000 }} defaultMode="listening" defaultFullscreen />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(live()).toBe('LIVE');
    answer = json({ error: 'x' }, 502);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(live()).toBe('offline');
    expect(document.querySelector('.dd-player__live--on')).toBeNull();
    expect(rows()[0].textContent).toBe('Burial - Archangel');
  });

  it('keeps the visualizer window shut in Listening: expanding does not open it', async () => {
    const onVisualizerToggle = vi.fn();
    render(<Player listening={LISTENING} defaultMode="listening" onVisualizerToggle={onVisualizerToggle} />);
    act(() => (windowProps.current.onFullscreen as (fs: boolean) => void)(true));
    expect(onVisualizerToggle).not.toHaveBeenCalled();
  });

  it('switches back to Files when the host asks to play a track', async () => {
    const onModeChange = vi.fn();
    const { rerender } = render(<Player initialTracks={TRACKS} listening={LISTENING} defaultMode="listening" onModeChange={onModeChange} />);
    await settle();
    rerender(<Player initialTracks={TRACKS} listening={LISTENING} defaultMode="listening" onModeChange={onModeChange}
      play={{ track: TRACKS[0], key: 1 }} />);
    await settle();
    expect(playBtn()).not.toBeNull();
    expect(onModeChange).toHaveBeenCalledWith('files');
  });

  it('stops polling while minimised', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    render(<Player listening={{ endpoint: EP, pollMs: 1000 }} defaultMode="listening" />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(endpointCalls()).toBe(1);
    act(() => (windowProps.current.onMinimize as (m: boolean) => void)(true));
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(endpointCalls()).toBe(1);
    act(() => (windowProps.current.onMinimize as (m: boolean) => void)(false));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(endpointCalls()).toBe(2);
  });
});
