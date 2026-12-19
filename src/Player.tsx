import { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Window as DdWindow } from '@dreamdesk/ui';
import {
  clickTrack, selectAll, invertSelection, removeSelected, crop, clear,
  sortByTitle, sortByArtist, reverse, randomize, type PlaylistState, type Selection,
} from './playlist';
import '@dreamdesk/ui/style.css';
import './player.css';
import { SKINS, DEFAULT_SKIN, type Skin } from './skins';
import type { AudioSource } from './Visualizer';
import { WINDOW_ICONS } from './windowIcons';
import { readTags } from './trackTags';
import { PrevIcon, PauseIcon, PlayIcon, StopIcon, NextIcon, EjectIcon, ShuffleIcon, RepeatIcon } from './TransportIcons';
import { probeLength } from './trackLength';
import { ago, listeningRows } from './nowPlaying';
import { useNowPlaying } from './useNowPlaying';
import {
  EQ_PRESETS,
  EQ_PRESET_ORDER,
  EQ_FREQS,
  EQ_LABELS,
  drawHistogram,
  drawOscilloscope,
  nextVisualizerMode,
  AudioEngine,
} from '../core/index.js';

/** Winamp's visualizer modes: spectrum bars, oscilloscope, or nothing. */
export type VisualizerMode = 'bars' | 'scope' | 'off';
/** What the timer shows: time played, or time left (with a minus, as in Winamp). */
export type TimeMode = 'elapsed' | 'remaining';
/** Files plays audio files; Listening shows what the owner is playing on Last.fm. */
export type PlayerMode = 'files' | 'listening';

// ── Types ──────────────────────────────────────────────────────────────────

export interface Track {
  title: string;
  artist: string;
  src: string;
  /** Shown with the track on a phone's lock screen and in the system's media controls. */
  album?: string;
  /** A picture for the lock screen and media controls (a URL). */
  artwork?: string;
}

function fmtTime(s: number) {
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
/** A playlist's total: h:mm:ss once it's an hour or more. */
function fmtTotal(s: number) {
  if (s < 3600) return fmtTime(s);
  const m = Math.floor((s % 3600) / 60);
  return `${Math.floor(s / 3600)}:${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

// ── Props ──────────────────────────────────────────────────────────────────

export interface PlayerProps {
  skin?: string;
  initialTracks?: Track[];
  onClose?: () => void;
  initialX?: number;
  initialY?: number;
  disableSnap?: boolean;
  icon?: string;
  onMove?: (x: number, y: number) => void;
  /** Called when the user picks a skin, so hosts can remember it. */
  onSkinChange?: (skinId: string) => void;
  /** Start expanded, with the playlist and EQ open. */
  defaultFullscreen?: boolean;
  /** Called when the player is expanded or collapsed, so hosts can remember it. */
  onFullscreenChange?: (isFullscreen: boolean) => void;
  /** The visualizer's starting mode; a click on it cycles bars, scope, off. */
  defaultVisualizerMode?: VisualizerMode;
  /** Called when the visualizer's mode changes (e.g. to remember it). */
  onVisualizerModeChange?: (mode: VisualizerMode) => void;
  /** What the timer starts on: time played (default, as in Winamp) or time left. A click switches. */
  defaultTimeMode?: TimeMode;
  /** Called when the timer is switched (e.g. to remember it). */
  onTimeModeChange?: (mode: TimeMode) => void;
  /**
   * Called with the Player's audio once it exists, and with null when the
   * Player goes away: give it to a `<Visualizer>` elsewhere (its own window).
   */
  onAudioSource?: (source: AudioSource | null) => void;
  /** Adds Visualization to the right-click menu, calling this, e.g. to open or close a `VisualizerWindow`. */
  onVisualizerToggle?: () => void;
  /** Whether that visualizer is open, so the menu ticks it. */
  visualizerOpen?: boolean;
  /**
   * Plays this track: jumps to it if the playlist has it (same src), else adds
   * it at the end. Played when `key` changes, so the same track can be asked for again.
   */
  play?: { track: Track; key: string | number };
  /**
   * Adds a Listening mode (the FM button, and in the right-click menu) that
   * shows the live track and recent scrobbles from a Last.fm now-playing
   * endpoint (`{ nowPlaying, recent, fetchedAt }`), checked every `pollMs`
   * (30 s by default). The endpoint must allow this page's origin (CORS).
   */
  listening?: { endpoint: string; pollMs?: number };
  /** The mode to start in; Listening only counts with `listening`. */
  defaultMode?: PlayerMode;
  /** Called when the mode is switched (e.g. to remember it). */
  onModeChange?: (mode: PlayerMode) => void;
}

// ── Component ──────────────────────────────────────────────────────────────

// The playlist and EQ fold open and shut, so the window grows and shrinks
// with them. (Fading them in place left an empty block of window
// background, white or black depending on the skin, and then a jump.)
const folded = { height: '0px', opacity: 0, borderTopWidth: '0px', borderBottomWidth: '0px' };
// Follows dreamdesk-ui's pace for the whole app (--dd-motion-pace, default 1)
const pace = () => {
  const p = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--dd-motion-pace'));
  return Number.isFinite(p) && p > 0 ? p : 1;
};
// Near-instant for people who ask their system for less motion (as in dreamdesk-ui)
const reducedMotion = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
/**
 * Folds a panel open or shut. A fold in the other direction (a quick second
 * click) takes over from wherever this one has got to, rather than jumping.
 */
const fold = (el: HTMLDivElement, open: boolean) => {
  const running = el.getAnimations();
  const cs = getComputedStyle(el);
  const now = running.length
    ? { height: cs.height, opacity: cs.opacity, borderTopWidth: cs.borderTopWidth, borderBottomWidth: cs.borderBottomWidth }
    : null;
  running.forEach((a) => { a.finished.catch(() => {}); a.cancel(); });
  const shown = { height: `${el.offsetHeight}px`, opacity: 1 };
  el.style.overflow = 'hidden';
  const a = el.animate(open ? [now ?? folded, shown] : [now ?? shown, folded], {
    duration: reducedMotion() ? 1 : Math.round(400 * pace()),
    easing: 'cubic-bezier(0.4, 0, 0.2, 1)',
    // Shut stays shut until React removes the panel
    fill: open ? 'none' : 'forwards',
  });
  return a.finished.then(() => { if (open) el.style.overflow = ''; }, () => {});
};
const slideIn = (el: HTMLDivElement | null) => { if (el) void fold(el, true); };
const slideOut = (el: HTMLDivElement | null): Promise<void> => (el ? fold(el, false) : Promise.resolve());

export function Player({
  skin: initialSkinId = DEFAULT_SKIN,
  initialTracks = [],
  onClose,
  initialX = 200,
  initialY = 100,
  disableSnap = false,
  icon,
  onMove,
  onSkinChange,
  defaultFullscreen = false,
  onFullscreenChange,
  defaultVisualizerMode = 'bars',
  onVisualizerModeChange,
  defaultTimeMode = 'elapsed',
  onTimeModeChange,
  onAudioSource,
  onVisualizerToggle,
  visualizerOpen = false,
  play,
  listening,
  defaultMode = 'files',
  onModeChange,
}: PlayerProps) {
  const [skinId, setSkinId] = useState(initialSkinId);
  const skin: Skin = SKINS[skinId] ?? SKINS[DEFAULT_SKIN]!;


  // ── State ─────────────────────────────────────────────────────────────────
  const [isPlaying, setIsPlaying]       = useState(false);
  const [currentTime, setCurrentTime]   = useState(0);
  const [duration, setDuration]         = useState(0);
  const [volume, setVolume]             = useState(50);
  const [balance, setBalance]           = useState(0);
  const [shuffle, setShuffle]           = useState(false);
  const [repeat, setRepeat]             = useState(false);
  const trackLabel0 = initialTracks.length ? (initialTracks[0].artist ? `${initialTracks[0].title} — ${initialTracks[0].artist}` : initialTracks[0].title) : '';
  const [trackLabel, setTrackLabel]     = useState(trackLabel0);
  const [kbps, setKbps]                 = useState('');
  const [khz, setKhz]                   = useState('');
  const [showPlaylist, setShowPlaylist] = useState(defaultFullscreen);
  const [showEq, setShowEq]             = useState(defaultFullscreen);
  const [showPresets, setShowPresets]   = useState(false);
  // Winamp's main menu: right-click the player (transport, panels, skins)
  const [mainMenu, setMainMenu]         = useState<{ x: number; y: number } | null>(null);
  const [playlist, setPlaylist]         = useState<Track[]>(initialTracks);
  const [currentIdx, setCurrentIdx]     = useState(0);
  // Winamp's playlist: click selects, double-click (or Enter) plays
  const [selection, setSelection]       = useState<Selection>({ selected: [], anchor: null });
  const [openMenu, setOpenMenu]         = useState<'rem' | 'sel' | 'misc' | null>(null);
  const [eqBands, setEqBands]           = useState<number[]>(Array(7).fill(0));
  // Each track's length in seconds, by src, for the playlist
  const [lengths, setLengths]           = useState<Record<string, number>>({});
  // Files or Listening (only with the listening prop)
  const [mode, setMode]                 = useState<PlayerMode>(listening ? defaultMode : 'files');
  const isListening = !!listening && mode === 'listening';
  // Read by the keyboard and media-key handlers, which don't re-subscribe
  const listeningRef = useRef(isListening);
  useEffect(() => { listeningRef.current = isListening; }, [isListening]);
  const onModeChangeRef = useRef(onModeChange);
  useEffect(() => { onModeChangeRef.current = onModeChange; }, [onModeChange]);
  // No polling while the window is minimised
  const [minimised, setMinimised]       = useState(false);
  const nowPlayingState = useNowPlaying(isListening ? listening.endpoint : null, { pollMs: listening?.pollMs, paused: minimised });

  // ── Refs ──────────────────────────────────────────────────────────────────
  const audioRef      = useRef<HTMLAudioElement | null>(null);
  const canvasRef     = useRef<HTMLCanvasElement>(null);
  const [vizMode, setVizMode] = useState<VisualizerMode>(defaultVisualizerMode);
  const [timeMode, setTimeMode] = useState<TimeMode>(defaultTimeMode);
  // Read by the frame callback, which is set up once
  const vizModeRef    = useRef(vizMode);
  const waveRef       = useRef<Uint8Array<ArrayBuffer> | null>(null);
  const uploadRef     = useRef<HTMLInputElement>(null);
  const engineRef     = useRef<AudioEngine | null>(null);
  // Read by the frame callback so a skin change lands on the next frame
  // rather than waiting for playback to restart.
  const stopsRef      = useRef(skin.histogramGradient);
  const historyRef    = useRef<number[]>([]);
  const shuffleRef    = useRef(shuffle);
  const repeatRef     = useRef(repeat);
  const playlistRef   = useRef(playlist);
  const currentIdxRef = useRef(currentIdx);
  const isSeekingRef  = useRef(false);
  const preFsPlaylistRef = useRef(false);
  const preFsEqRef       = useRef(false);
  const preFsVizRef      = useRef(false);
  const playlistDomRef   = useRef<HTMLDivElement>(null);
  const eqDomRef         = useRef<HTMLDivElement>(null);
  const bytesCacheRef    = useRef<Map<string, Promise<number>>>(new Map());
  // Read by the audio-graph effect, which runs once
  const onAudioSourceRef = useRef(onAudioSource);
  useEffect(() => { onAudioSourceRef.current = onAudioSource; }, [onAudioSource]);
  // Expanding opens the visualizer along with the playlist and EQ; collapsing
  // puts it back the way it was, like them
  const vizRef = useRef({ open: visualizerOpen, toggle: onVisualizerToggle });
  useEffect(() => { vizRef.current = { open: visualizerOpen, toggle: onVisualizerToggle }; }, [visualizerOpen, onVisualizerToggle]);
  const onFullscreen = useCallback((isFullscreen: boolean) => {
    onFullscreenChange?.(isFullscreen);
    const viz = vizRef.current;
    if (!viz.toggle) return;
    if (isFullscreen) {
      preFsVizRef.current = viz.open;
      // Nothing to visualize in Listening mode
      if (!viz.open && !listeningRef.current) viz.toggle();
    } else if (viz.open && !preFsVizRef.current) viz.toggle();
  }, [onFullscreenChange]);

  useEffect(() => { shuffleRef.current = shuffle; },  [shuffle]);
  useEffect(() => { repeatRef.current = repeat; },    [repeat]);
  useEffect(() => { playlistRef.current = playlist; },[playlist]);
  useEffect(() => { currentIdxRef.current = currentIdx; }, [currentIdx]);

  // The visualizer fills the whole display, under the timer. Its drawing
  // height follows the display's (which is as tall as the rows beside it), so
  // bars use all of it instead of stopping at a fixed 35px.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === 'undefined') return;
    const fit = () => {
      const h = Math.round(canvas.clientHeight);
      if (h > 0 && canvas.height !== h) canvas.height = h;
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

  // ── Audio graph (imperative to survive StrictMode double-invoke) ──────────
  // The graph itself lives in core/audio-engine.js, shared with the vanilla
  // player. This effect owns only its lifetime: one engine per mount, disposed
  // on unmount. loop is off because the repeat and next-track logic below
  // needs 'ended' to fire, and no onMeta is passed because the audio-events
  // effect tracks duration, kHz and kbps itself, with its own byte cache.
  useEffect(() => {
    const engine = new AudioEngine(null, {
      loop: false,
      crossOrigin: null,
      onFrame: (data, prevData) => {
        const canvas = canvasRef.current;
        const ctx2d = canvas?.getContext('2d');
        if (!canvas || !ctx2d) return;
        const mode = vizModeRef.current;
        if (mode === 'bars') drawHistogram(ctx2d, canvas, data, prevData, stopsRef.current);
        else if (mode === 'scope') {
          const analyser = engineRef.current?.analyser;
          if (!analyser) return;
          if (waveRef.current?.length !== analyser.fftSize) waveRef.current = new Uint8Array(analyser.fftSize);
          analyser.getByteTimeDomainData(waveRef.current);
          drawOscilloscope(ctx2d, canvas, waveRef.current, stopsRef.current);
        }
      },
    });
    engineRef.current = engine;

    const audio = engine.audio!;
    audio.volume = 0.5;
    audioRef.current = audio;
    onAudioSourceRef.current?.({ analyser: engine.analyser, audio });

    return () => {
      onAudioSourceRef.current?.(null);
      engine.dispose();
      engineRef.current = null;
      audioRef.current = null;
    };
  }, []);

  useEffect(() => { stopsRef.current = skin.histogramGradient; }, [skin.histogramGradient]);

  // ── Load manifest ─────────────────────────────────────────────────────────
  useEffect(() => {
    if (initialTracks.length) return;
    fetch('/public/tracks/manifest.json', { cache: 'no-store' })
      .then(r => r.ok ? r.json() : null)
      .then((files: unknown) => {
        if (!Array.isArray(files)) return;
        const tracks = (files as unknown[]).flatMap(e => {
          if (typeof e === 'string') return [{ title: e.replace(/\.(mp3|wav|ogg|m4a)$/i, ''), artist: '', src: `/public/tracks/${e}` }];
          if (e && typeof e === 'object') {
            const o = e as Record<string, string>;
            const file = o.file || o.name || '';
            return [{ title: o.title || file.replace(/\.(mp3|wav|ogg|m4a)$/i, ''), artist: o.artist || '', src: `/public/tracks/${file}` }];
          }
          return [];
        }).filter(t => /\.(mp3|wav|ogg|m4a)$/i.test(t.src));
        if (tracks.length) {
          setPlaylist(tracks);
          playlistRef.current = tracks;
          setTrackLabel(tracks[0].artist ? `${tracks[0].title} — ${tracks[0].artist}` : tracks[0].title);
          // Prefetch sizes now, before playback starts — once a track is
          // actually streaming, its own range requests saturate the
          // connection pool and starve a same-URL HEAD fetch for a long time.
          tracks.forEach(t => fetchBytes(t.src));
        }
      })
      .catch(() => {});
  }, [initialTracks.length]);

  useEffect(() => {
    initialTracks.forEach(t => fetchBytes(t.src));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Animation ─────────────────────────────────────────────────────────────
  // The engine owns the frame loop and the analyser read; onFrame does the
  // drawing. Callers start it with engineRef.current.start(), which also
  // resumes the context and plays.
  const stopAnimation = useCallback(() => {
    engineRef.current?.cancelAnimation();
  }, []);

  // ── Play track ────────────────────────────────────────────────────────────
  const playTrack = useCallback(async (index: number, list?: Track[]) => {
    const tracks = list ?? playlistRef.current;
    const audio = audioRef.current;
    if (!audio || !tracks.length) return;
    const i = ((index % tracks.length) + tracks.length) % tracks.length;
    audio.pause();
    audio.src = tracks[i].src;
    fetchBytes(tracks[i].src);
    setCurrentIdx(i);
    currentIdxRef.current = i;
    setTrackLabel(tracks[i].artist ? `${tracks[i].title} — ${tracks[i].artist}` : tracks[i].title);
    await engineRef.current?.start();
  }, []);

  // ── Asked to play a track ─────────────────────────────────────────────────
  const playKey = play?.key;
  const playRef = useRef(play);
  useEffect(() => { playRef.current = play; }, [play]);
  useEffect(() => {
    const track = playRef.current?.track;
    if (!track) return;
    // A track to play needs Files mode
    if (listeningRef.current) {
      listeningRef.current = false;
      setMode('files');
      onModeChangeRef.current?.('files');
    }
    const list = playlistRef.current;
    const at = list.findIndex((t) => t.src === track.src);
    if (at >= 0) { playTrack(at); return; }
    const next = [...list, track];
    playlistRef.current = next;
    setPlaylist(next);
    playTrack(next.length - 1, next);
  }, [playKey, playTrack]);

  // ── Navigation ────────────────────────────────────────────────────────────
  const goNext = useCallback(() => {
    const list = playlistRef.current;
    if (!list.length) return;
    const cur = currentIdxRef.current;
    let next: number;
    if (shuffleRef.current) {
      next = list.length > 1 ? Math.floor(Math.random() * list.length) : 0;
      if (next === cur && list.length > 1) next = (next + 1) % list.length;
    } else {
      next = cur + 1;
      if (next >= list.length) { if (repeatRef.current) next = 0; else return; }
    }
    historyRef.current.push(cur);
    if (historyRef.current.length > 50) historyRef.current.shift();
    playTrack(next);
  }, [playTrack]);

  const goPrev = useCallback(() => {
    if (shuffleRef.current && historyRef.current.length) { playTrack(historyRef.current.pop()!); return; }
    playTrack(Math.max(0, currentIdxRef.current - 1));
  }, [playTrack]);

  // ── Audio events ──────────────────────────────────────────────────────────
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const onPlay      = () => setIsPlaying(true);
    const onPause     = () => setIsPlaying(false);
    const onTimeUpdate = () => { if (!isSeekingRef.current) setCurrentTime(Math.floor(audio.currentTime)); };
    const onMeta = () => {
      const d = isFinite(audio.duration) ? Math.floor(audio.duration) : 0;
      setDuration(d);
      const playing = playlistRef.current[currentIdxRef.current];
      if (playing && d > 0) setLengths((l) => (l[playing.src] === d ? l : { ...l, [playing.src]: d }));
      const k = engineRef.current?.sampleRateKhz() ?? 0;
      if (k) setKhz(String(k));
      if (audio.src && d > 0) computeKbps(audio.src, d);
    };
    const onEnded = () => {
      if (shuffleRef.current || repeatRef.current) { goNext(); return; }
      if (currentIdxRef.current < playlistRef.current.length - 1) goNext();
      else { setIsPlaying(false); stopAnimation(); }
    };
    audio.addEventListener('play', onPlay);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('timeupdate', onTimeUpdate);
    audio.addEventListener('loadedmetadata', onMeta);
    audio.addEventListener('ended', onEnded);
    return () => {
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('timeupdate', onTimeUpdate);
      audio.removeEventListener('loadedmetadata', onMeta);
      audio.removeEventListener('ended', onEnded);
    };
    // computeKbps only uses refs and a state setter, so the first render's is fine
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goNext, stopAnimation]);

  // ── Track lengths ─────────────────────────────────────────────────────────
  // Read from each file's header as the playlist changes; the playing track's
  // own metadata (onMeta) has the final say.
  const lengthsRef = useRef(lengths);
  useEffect(() => { lengthsRef.current = lengths; }, [lengths]);
  useEffect(() => {
    const probing = new AbortController();
    for (const src of new Set(playlist.map((t) => t.src))) {
      if (lengthsRef.current[src]) continue;
      void probeLength(src, probing.signal).then((seconds) => {
        if (seconds && !probing.signal.aborted) setLengths((l) => ({ ...l, [src]: seconds }));
      });
    }
    return () => probing.abort();
  }, [playlist]);

  // ── Volume / balance / EQ ─────────────────────────────────────────────────
  useEffect(() => { if (audioRef.current) audioRef.current.volume = volume / 100; }, [volume]);
  useEffect(() => { engineRef.current?.setPan(balance / 100); }, [balance]);
  useEffect(() => {
    eqBands.forEach((gain, i) => engineRef.current?.setEqGain(i, gain));
  }, [eqBands]);

  function fetchBytes(rawSrc: string): Promise<number> {
    // Normalize: audio.src always reads back as an absolute URL, while
    // playlist entries store relative paths — without this, prefetch and
    // the loadedmetadata-triggered lookup use different cache keys and
    // the prefetch never gets hit.
    const src = new URL(rawSrc, window.location.href).href;
    let p = bytesCacheRef.current.get(src);
    if (!p) {
      p = (async () => {
        // A blob: or data: address (a song from the visitor's own files) has no HEAD: it's in memory, read it
        if (!/^(blob|data):/.test(src)) {
          try {
            const h = await fetch(src, { method: 'HEAD', cache: 'force-cache' });
            const n = parseInt(h.headers.get('content-length') ?? '0', 10) || 0;
            if (n) return n;
          } catch (_) { /* some servers refuse HEAD: download it instead */ }
        }
        try { return (await (await fetch(src, { cache: 'force-cache' })).blob()).size; } catch (_) { return 0; }
      })();
      bytesCacheRef.current.set(src, p);
    }
    return p;
  }

  async function computeKbps(src: string, dur: number) {
    const bytes = await fetchBytes(src);
    if (!bytes) return;
    setKbps(String(Math.max(1, Math.round((bytes * 8) / 1000 / Math.max(1, dur)))));
  }

  // ── Transport ─────────────────────────────────────────────────────────────
  const handlePlay = useCallback(async () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (!audio.src && playlistRef.current.length) {
      audio.src = playlistRef.current[0].src;
      fetchBytes(playlistRef.current[0].src);
    }
    await engineRef.current?.start();
  }, []);

  const handlePause = useCallback(() => { audioRef.current?.pause(); stopAnimation(); }, [stopAnimation]);

  const handleStop = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.pause(); audio.currentTime = 0;
    stopAnimation(); setCurrentTime(0);
  }, [stopAnimation]);

  // ── Keyboard: Winamp's Z X C V B ──────────────────────────────────────────
  // Only while the Player is the window in use (last clicked, or holding
  // focus), so typing elsewhere on the page doesn't skip tracks; never while
  // typing in a field.
  const bodyRef = useRef<HTMLDivElement>(null);
  const inUseRef = useRef(false);
  useEffect(() => {
    const win = () => bodyRef.current?.closest('.dd-window') ?? null;
    const onPointerDown = (e: PointerEvent) => { inUseRef.current = !!win()?.contains(e.target as Node); };
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || listeningRef.current) return;
      if (!inUseRef.current && !win()?.contains(document.activeElement)) return;
      const t = e.target as HTMLElement;
      if (t.isContentEditable || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || (t.tagName === 'INPUT' && (t as HTMLInputElement).type !== 'range')) return;
      const keys: Record<string, () => unknown> = {
        z: goPrev,
        x: handlePlay,
        // Winamp's C pauses, and unpauses
        c: () => (audioRef.current?.paused && audioRef.current.currentTime ? handlePlay() : handlePause()),
        v: handleStop,
        b: goNext,
      };
      const run = keys[e.key.toLowerCase()];
      if (run) { e.preventDefault(); void run(); }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [goPrev, handlePlay, handlePause, handleStop, goNext]);

  // ── Media Session: media keys, and the track on a phone's lock screen ─────
  useEffect(() => {
    const session = navigator.mediaSession;
    if (!session) return;
    const handlers: [MediaSessionAction, MediaSessionActionHandler][] = [
      ['play', () => void handlePlay()],
      ['pause', handlePause],
      ['stop', handleStop],
      ['previoustrack', goPrev],
      ['nexttrack', goNext],
      ['seekto', (d) => {
        const audio = audioRef.current;
        if (audio && d.seekTime !== undefined && isFinite(audio.duration)) audio.currentTime = d.seekTime;
      }],
    ];
    // A browser that doesn't know an action throws: skip that one
    // Nothing plays in Listening mode, so media keys do nothing there
    for (const [action, run] of handlers) {
      try { session.setActionHandler(action, (d) => { if (!listeningRef.current) run(d); }); } catch { /* unsupported */ }
    }
    return () => { for (const [action] of handlers) { try { session.setActionHandler(action, null); } catch { /* unsupported */ } } };
  }, [handlePlay, handlePause, handleStop, goPrev, goNext]);

  const nowPlaying = playlist[currentIdx];
  useEffect(() => {
    const session = navigator.mediaSession;
    if (!session || typeof MediaMetadata === 'undefined') return;
    session.metadata = nowPlaying ? new MediaMetadata({
      title: nowPlaying.title,
      artist: nowPlaying.artist,
      album: nowPlaying.album ?? '',
      artwork: nowPlaying.artwork ? [{ src: nowPlaying.artwork }] : [],
    }) : null;
  }, [nowPlaying]);
  useEffect(() => () => { if (navigator.mediaSession) navigator.mediaSession.metadata = null; }, []);

  useEffect(() => {
    const session = navigator.mediaSession;
    if (!session) return;
    session.playbackState = isPlaying ? 'playing' : currentTime ? 'paused' : 'none';
    // The lock screen's progress bar
    if (duration > 0 && session.setPositionState) {
      try { session.setPositionState({ duration, position: Math.min(currentTime, duration), playbackRate: 1 }); } catch { /* out of range */ }
    }
  }, [isPlaying, currentTime, duration]);

  // ── Upload ────────────────────────────────────────────────────────────────
  const handleUpload = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.target;
    const file = input.files?.[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    // Title and artist from the file's tags; the file name when it has none
    const tags = await readTags(file);
    const title = tags.title || file.name.replace(/\.(mp3|wav|ogg|m4a)$/i, '');
    setPlaylist(prev => {
      const next = [...prev, { title, artist: tags.artist || '', src: url }];
      playlistRef.current = next;
      playTrack(next.length - 1, next);
      return next;
    });
    input.value = '';
  }, [playTrack]);

  // ── Playlist menus (REM, SEL, MISC) ───────────────────────────────────────
  const listState = (): PlaylistState<Track> => ({ list: playlistRef.current, current: currentIdxRef.current });
  const changeList = (next: PlaylistState<Track>) => {
    playlistRef.current = next.list;
    currentIdxRef.current = next.current;
    setPlaylist(next.list);
    setCurrentIdx(next.current);
    setSelection({ selected: [], anchor: null });
  };
  const selected = selection.selected.filter((i) => i < playlist.length);
  const setSelected = (indices: number[]) => setSelection({ selected: indices, anchor: null });

  // A click elsewhere, or Escape, closes the open menu
  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!(e.target as Element).closest?.('.dd-player__menu-wrap')) setOpenMenu(null);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpenMenu(null); };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [openMenu]);

  type MenuItem = [label: string, run: () => void, disabled?: boolean];
  const menu = (id: 'rem' | 'sel' | 'misc', label: string, title: string, items: MenuItem[]) => (
    <div className="dd-player__menu-wrap">
      <button className="dd-player__statusbar-btn" title={title} aria-haspopup="menu" aria-expanded={openMenu === id}
        onClick={() => { setMainMenu(null); setOpenMenu((m) => (m === id ? null : id)); }}>
        {label}
      </button>
      <div role="menu" className={`dd-player__dropdown-menu dd-player__dropdown-menu--up dd-player__dropdown-menu--left${openMenu === id ? ' open' : ''}`}>
        {items.map(([text, run, disabled]) => (
          <button key={text} role="menuitem" disabled={disabled} onClick={() => { run(); setOpenMenu(null); }}>{text}</button>
        ))}
      </div>
    </div>
  );

  // ── Visualizer mode (click the display, as in Winamp) ─────────────────────
  const cycleViz = () => {
    const next = nextVisualizerMode(vizModeRef.current);
    vizModeRef.current = next;
    setVizMode(next);
    onVisualizerModeChange?.(next);
    // Off: clear what's drawn now, since no more frames will
    if (next === 'off') {
      const canvas = canvasRef.current;
      canvas?.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
    }
  };

  // ── Main menu (right-click) ───────────────────────────────────────────────
  const openMainMenu = (e: React.MouseEvent) => {
    // Inputs and buttons keep the browser's menu (copy, paste)
    if ((e.target as Element).closest('input, select, textarea')) return;
    e.preventDefault();
    e.stopPropagation();
    setOpenMenu(null);
    setMainMenu({ x: e.clientX, y: e.clientY });
  };
  const mainMenuRef = useRef<HTMLDivElement>(null);
  // Kept on screen: flip left/up if it would spill over an edge
  useLayoutEffect(() => {
    const el = mainMenuRef.current;
    if (!el || !mainMenu) return;
    const r = el.getBoundingClientRect();
    const left = mainMenu.x + r.width > window.innerWidth ? Math.max(0, mainMenu.x - r.width) : mainMenu.x;
    const top = mainMenu.y + r.height > window.innerHeight ? Math.max(0, mainMenu.y - r.height) : mainMenu.y;
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  }, [mainMenu]);
  useEffect(() => {
    if (!mainMenu) return;
    const close = () => setMainMenu(null);
    const onPointerDown = (e: PointerEvent) => { if (!mainMenuRef.current?.contains(e.target as Node)) close(); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKey);
    window.addEventListener('blur', close);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', close);
      window.removeEventListener('resize', close);
    };
  }, [mainMenu]);

  const chooseSkin = (id: string) => { setSkinId(id); onSkinChange?.(id); };
  // Listening pauses the song: there are no controls to stop it from there
  const switchMode = (next: PlayerMode) => {
    if (next === 'listening') handlePause();
    listeningRef.current = next === 'listening';
    setMode(next);
    onModeChange?.(next);
  };
  const toggleMode = () => switchMode(isListening ? 'files' : 'listening');
  type MainItem = { label: string; run: () => void; checked?: boolean; disabled?: boolean } | 'separator' | { heading: string };
  const mainItems: MainItem[] = [
    // Nothing plays in Listening mode: the same menu, with the transport and EQ disabled
    { label: 'Play', run: () => void handlePlay(), disabled: isListening || isPlaying || !playlist.length },
    { label: 'Pause', run: handlePause, disabled: isListening || !isPlaying },
    { label: 'Stop', run: handleStop, disabled: isListening },
    { label: 'Previous', run: goPrev, disabled: isListening || !playlist.length },
    { label: 'Next', run: goNext, disabled: isListening || !playlist.length },
    'separator',
    { label: 'Playlist', run: () => togglePanel('playlist'), checked: showPlaylist },
    { label: 'Equalizer', run: () => togglePanel('eq'), checked: showEq, disabled: isListening },
    ...(listening ? [{ label: 'Listening', run: toggleMode, checked: isListening }] : []),
    // Winamp started its visualization plugin (MilkDrop) from here, not a button
    ...(onVisualizerToggle ? [{ label: 'Visualization', run: onVisualizerToggle, checked: visualizerOpen, disabled: isListening }] : []),
    'separator',
    { heading: 'Skins' },
    ...Object.values(SKINS).map(sk => ({ label: sk.label, run: () => chooseSkin(sk.id), checked: sk.id === skinId })),
  ];

  // ── EQ presets ────────────────────────────────────────────────────────────
  const applyPreset = useCallback((name: string) => {
    const v = EQ_PRESETS[name];
    if (v) setEqBands([...v]);
    setShowPresets(false);
  }, []);

  // ── Opening and closing the playlist and EQ ─────────────────────────────
  // PL, EQ, the menu and expanding all go through showPanel, so every way of
  // opening or closing a panel folds it the same way.

  type Panel = 'playlist' | 'eq';
  const panelDom = useCallback((p: Panel) => (p === 'playlist' ? playlistDomRef : eqDomRef).current, []);
  const setPanel = useCallback((p: Panel, show: boolean) => (p === 'playlist' ? setShowPlaylist : setShowEq)(show), []);
  // Panels just mounted, to fold open once they're in the DOM
  const slideInNextRef = useRef(new Set<Panel>());
  // Each panel's latest open/close, so a close finishing late can't undo a reopen
  const panelTargetRef = useRef<Record<Panel, boolean>>({ playlist: showPlaylist, eq: showEq });

  const showPanel = useCallback((p: Panel, show: boolean) => {
    if (panelTargetRef.current[p] === show) return;
    panelTargetRef.current[p] = show;
    const el = panelDom(p);
    if (show && el) slideIn(el); // still folding shut: open it again from there
    else if (show) { slideInNextRef.current.add(p); setPanel(p, true); }
    else void slideOut(el).then(() => { if (!panelTargetRef.current[p]) setPanel(p, false); });
  }, [panelDom, setPanel]);
  const togglePanel = (p: Panel) => showPanel(p, !panelTargetRef.current[p]);

  // Runs after React commits the newly mounted panels to the DOM
  useEffect(() => {
    for (const p of slideInNextRef.current) {
      const el = panelDom(p);
      if (el) { slideIn(el); slideInNextRef.current.delete(p); }
    }
  }, [showPlaylist, showEq, panelDom]);

  // Expanding opens both; collapsing puts each back the way it was
  const fullscreenAnimation = useCallback((_el: HTMLElement, { isFullscreen }: { isFullscreen: boolean; defaultFn: () => void }) => {
    if (isFullscreen) {
      preFsPlaylistRef.current = panelTargetRef.current.playlist;
      preFsEqRef.current = panelTargetRef.current.eq;
      showPanel('playlist', true);
      showPanel('eq', true);
    } else {
      showPanel('playlist', preFsPlaylistRef.current);
      showPanel('eq', preFsEqRef.current);
    }
  }, [showPanel]);

  // ── Render ────────────────────────────────────────────────────────────────
  const { minimizeIcon, fullscreenIcon, closeIcon } = WINDOW_ICONS;

  const timer = timeMode === 'remaining' ? `-${fmtTime(Math.max(0, duration - currentTime))}` : fmtTime(currentTime);
  // Winamp's selected/total, with a + while some lengths aren't known yet
  const sum = (tracks: Track[]) => tracks.reduce((n, t) => n + (lengths[t.src] ?? 0), 0);
  const allKnown = playlist.every((t) => lengths[t.src]);
  const playlistTime = `${fmtTotal(sum(selected.map((i) => playlist[i]).filter((t): t is Track => !!t)))}/${fmtTotal(sum(playlist))}${allKnown ? '' : '+'}`;
  const switchTime = () => {
    const next: TimeMode = timeMode === 'elapsed' ? 'remaining' : 'elapsed';
    setTimeMode(next);
    onTimeModeChange?.(next);
  };

  // Listening: the live track (or the last one) in the ticker, the rest in the playlist
  const np = nowPlayingState;
  const scrobbles = np.data ? listeningRows(np.data) : [];
  const latest = scrobbles[0];
  const nowMs = Date.now();
  // While the endpoint isn't answering, the last live track may be long over: no LIVE then
  const offline = np.status === 'error';
  const when = (t: { nowPlaying?: boolean; playedAt?: number }) =>
    (t.nowPlaying ? (offline ? '' : 'LIVE') : t.playedAt !== undefined ? ago(t.playedAt, nowMs) : '');
  const tickerText = !isListening ? trackLabel
    : latest ? `${latest.artist} - ${latest.title}`
    : np.status === 'loading' ? 'connecting to last.fm…'
    : np.status === 'error' ? "couldn't reach last.fm"
    : 'nothing played yet';

  return (
    <>
    <DdWindow
      title="player"
      movable
      resizable={false}
      disableSnap={disableSnap}
      icon={icon}
      fullscreenMode="expand"
      // On phones (compact desktops) keep the player's own size instead of
      // stretching it over the whole screen
      compactLayout="fit"
      width="297px"
      minimizeIcon={minimizeIcon}
      fullscreenIcon={fullscreenIcon}
      closeIcon={closeIcon}
      onClose={onClose}
      onMove={onMove}
      fullscreenAnimation={fullscreenAnimation}
      defaultFullscreen={defaultFullscreen}
      onFullscreen={onFullscreen}
      onMinimize={setMinimised}
      style={{ position: 'absolute', left: initialX, top: initialY, ...skin.vars as React.CSSProperties }}
      className="dd-player"
    >
      {/* Player body */}
      <div className="dd-player__body" ref={bodyRef} onContextMenu={openMainMenu}>
        <div className="dd-player__display">

          <div className="dd-player__viz">
            {isListening ? (
              <span className={`dd-player__live${latest?.nowPlaying && !offline ? ' dd-player__live--on' : ''}`}>{offline && latest ? 'offline' : latest ? when(latest) : ''}</span>
            ) : (
            <button type="button" className="dd-player__timer" onClick={switchTime}
              title={timeMode === 'elapsed' ? 'Time played (click for time left)' : 'Time left (click for time played)'}
              aria-label={`${timeMode === 'elapsed' ? 'Time played' : 'Time left'} ${timer} (click to switch)`}>{timer}</button>
            )}
            {/* Still there in Listening (same layout), but nothing plays, so it can't be clicked */}
            <canvas ref={canvasRef} width={100} height={35}
              className="dd-player__viz-canvas" role="button" tabIndex={isListening ? -1 : 0} aria-disabled={isListening || undefined}
              aria-label={`Visualizer: ${vizMode === 'bars' ? 'spectrum' : vizMode === 'scope' ? 'oscilloscope' : 'off'} (click to change)`}
              title={isListening ? undefined : 'Click to change the visualizer'}
              onClick={isListening ? undefined : cycleViz}
              onKeyDown={e => { if (!isListening && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); cycleViz(); } }} />
          </div>

          <div className="dd-player__track">
            <p className="dd-player__neon" data-text={tickerText}>{tickerText || ' '}</p>
          </div>

          {/* In Listening every control stays where it is, disabled: nothing plays */}
          <div className="dd-player__screen dd-player__kbps">
            <span className="dd-player__screen-value">{isListening ? '' : kbps}</span>
            <span className="dd-player__screen-unit">kbps</span>
          </div>
          <div className="dd-player__screen dd-player__khz">
            <span className="dd-player__screen-value">{isListening ? '' : khz}</span>
            <span className="dd-player__screen-unit">kHz</span>
          </div>

          <div className="dd-player__panels">
            <button className="dd-player__mini-btn" onClick={() => togglePanel('eq')} disabled={isListening}>EQ</button>
            <button className="dd-player__mini-btn" onClick={() => togglePanel('playlist')}>PL</button>
          </div>

          <div className="dd-player__row dd-player__vol">
            <span className="dd-player__row-label">vol</span>
            <input type="range" min={0} max={100} value={volume} className="dd-player__volume" aria-label="Volume" disabled={isListening}
              onChange={e => setVolume(Number(e.target.value))} />
            <span className="dd-player__row-value">{volume}</span>
          </div>
          <div className="dd-player__row dd-player__bal">
            <span className="dd-player__row-label">bal</span>
            <input type="range" min={-100} max={100} value={balance} step={1} className="dd-player__balance" disabled={isListening}
              title="Balance" aria-label="Balance" onChange={e => setBalance(Number(e.target.value))} />
            <span className="dd-player__row-value">{balance === 0 ? 'C' : `${balance < 0 ? 'L' : 'R'}${Math.abs(balance)}`}</span>
          </div>

          <div className="dd-player__seek">
            <span className="dd-player__seek-time">{fmtTime(isListening ? 0 : currentTime)}</span>
            <input type="range" min={0} max={duration || 100} value={isListening ? 0 : currentTime} step={1} disabled={isListening}
              className="dd-player__seek-slider"
              onPointerDown={() => { isSeekingRef.current = true; }}
              onPointerUp={() => { isSeekingRef.current = false; }}
              onChange={e => {
                const v = Number(e.target.value);
                setCurrentTime(v);
                const audio = audioRef.current;
                if (audio && isFinite(audio.duration)) audio.currentTime = v;
              }} />
            <span className="dd-player__seek-time">-{fmtTime(isListening ? 0 : Math.max(0, duration - currentTime))}</span>
          </div>

          {/* FM sits with the transport (there's no room beside EQ / PL) */}
          <div className="dd-player__controls">
            <button onClick={goPrev} disabled={isListening} title="Previous (Z)" aria-label="Previous"><PrevIcon /></button>
            <button className={isPlaying ? 'dd-player__is-pressed' : undefined} onClick={handlePause} disabled={!isPlaying || isListening} title="Pause (C)" aria-label="Pause"><PauseIcon /></button>
            <button onClick={handlePlay} disabled={isListening} title="Play (X)" aria-label="Play"><PlayIcon /></button>
            <button onClick={handleStop} disabled={isListening} title="Stop (V)" aria-label="Stop"><StopIcon /></button>
            <button onClick={goNext} disabled={isListening} title="Next (B)" aria-label="Next"><NextIcon /></button>
            <button className="dd-player__upload-btn" onClick={() => uploadRef.current?.click()} disabled={isListening} title="Open file" aria-label="Open file"><EjectIcon /></button>
            <input ref={uploadRef} type="file" accept="audio/*" style={{ display: 'none' }} onChange={handleUpload} />
            {listening && (
              <button className="dd-player__toggle dd-player__fm" aria-pressed={isListening}
                onClick={toggleMode} title="Listening (last.fm)">FM</button>
            )}
            <button
              className={`dd-player__toggle dd-player__shuffle${shuffle ? ' dd-player__toggle--on' : ''}`}
              aria-pressed={shuffle} onClick={() => setShuffle(v => !v)} disabled={isListening}
              title="Shuffle" aria-label="Shuffle"
            ><ShuffleIcon /></button>
            <button
              className={`dd-player__toggle dd-player__repeat${repeat ? ' dd-player__toggle--on' : ''}`}
              aria-pressed={repeat} onClick={() => setRepeat(v => !v)} disabled={isListening}
              title="Repeat" aria-label="Repeat"
            ><RepeatIcon /></button>
          </div>

        </div>
      </div>

      {/* EQ: under the main window, above the playlist, as in Winamp */}
      {showEq && (
        <div className="dd-player__eq" ref={eqDomRef} onContextMenu={openMainMenu}>
          <div className="dd-player__eq-panel">
            <div className="dd-player__eq-header"><span>equalizer</span></div>
            <div className="dd-player__eq-presets">
              <div className="dd-player__eq-side">
                <button className="dd-player__mini-btn" onClick={() => setShowPresets(v => !v)} disabled={isListening}>presets ▾</button>
                <div className={`dd-player__dropdown-menu${showPresets ? ' open' : ''}`}>
                  {EQ_PRESET_ORDER.map(key => (
                    <button key={key} role="menuitem" onClick={() => applyPreset(key)} disabled={isListening}>
                      {key.replace(/\b\w/g, m => m.toUpperCase())}
                    </button>
                  ))}
                </div>
              </div>
              <div className="dd-player__eq-sliders">
                {EQ_FREQS.map((_, i) => (
                  <label key={i}>
                    <span>{EQ_LABELS[i]}</span>
                    <input className="dd-player__eq-slider" type="range" min={-12} max={12}
                      value={eqBands[i]} data-band={i} disabled={isListening}
                      onChange={e => {
                        const v = Number(e.target.value);
                        setEqBands(prev => { const n = [...prev]; n[i] = v; return n; });
                      }} />
                  </label>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
      {/* Playlist */}
      {showPlaylist && (
        <div className="dd-player__playlist" ref={playlistDomRef} onContextMenu={openMainMenu}>
          <div className="dd-player__playlist-header">{isListening ? 'recently played' : 'playlist'}</div>
          <div className="dd-player__track-list">
            <ol className="dd-player__track-items">
              {/* Scrobbles: text only, nothing to play */}
              {isListening && scrobbles.map((t, i) => (
                <li key={`${i}-${t.playedAt ?? 'live'}`} className={t.nowPlaying ? 'active' : undefined}>
                  <span className={`dd-player__track-length${t.nowPlaying && !offline ? ' dd-player__live--on' : ''}`}>{when(t)}</span>
                  {`${t.artist} - ${t.title}`}
                </li>
              ))}
              {!isListening && playlist.map((t, i) => (
                <li key={i}
                  className={[i === currentIdx && 'active', selected.includes(i) && 'selected'].filter(Boolean).join(' ')}
                  aria-selected={selected.includes(i)}
                  tabIndex={0}
                  // Shift-click selects a range, not the text
                  onMouseDown={e => { if (e.shiftKey) e.preventDefault(); }}
                  onClick={e => setSelection(sel => clickTrack(sel, i, { toggle: e.ctrlKey || e.metaKey, range: e.shiftKey }))}
                  onDoubleClick={() => playTrack(i)}
                  onKeyDown={e => e.key === 'Enter' && playTrack(i)}>
                  {/* First, so it floats to the right of the first line */}
                  {lengths[t.src] ? <span className="dd-player__track-length">{fmtTime(lengths[t.src]!)}</span> : null}
                  {t.artist ? `${t.title} — ${t.artist}` : t.title}
                </li>
              ))}
            </ol>
          </div>
          {isListening ? (
          <div className="dd-player__playlist-statusbar">
            <span className="dd-player__playlist-time">{np.status === 'error' ? "couldn't reach last.fm" : 'last.fm'}</span>
          </div>
          ) : (
          <div className="dd-player__playlist-statusbar">
            <div className="dd-player__playlist-statusbar-btns">
              <button className="dd-player__statusbar-btn" title="Add" onClick={() => uploadRef.current?.click()}>ADD</button>
              {menu('rem', 'REM', 'Remove', [
                ['Remove selected', () => changeList(removeSelected(listState(), selected)), !selected.length],
                ['Crop (keep selected)', () => changeList(crop(listState(), selected)), !selected.length],
                ['Clear playlist', () => changeList(clear(listState())), !playlist.length],
              ])}
              {menu('sel', 'SEL', 'Select', [
                ['Select all', () => setSelected(selectAll(playlist.length)), !playlist.length],
                ['Select none', () => setSelected([]), !selected.length],
                ['Invert selection', () => setSelected(invertSelection(playlist.length, selected)), !playlist.length],
              ])}
              {menu('misc', 'MISC', 'Misc', [
                ['Sort by title', () => changeList(sortByTitle(listState())), playlist.length < 2],
                ['Sort by artist', () => changeList(sortByArtist(listState())), playlist.length < 2],
                ['Randomize list', () => changeList(randomize(listState())), playlist.length < 2],
                ['Reverse list', () => changeList(reverse(listState())), playlist.length < 2],
              ])}
            </div>
            <span className="dd-player__playlist-time" title="Selected / total length">{playlistTime}</span>
          </div>
          )}
        </div>
      )}

    </DdWindow>
    {mainMenu && createPortal(
      <div
        ref={mainMenuRef}
        role="menu"
        className="dd-player__dropdown-menu dd-player__main-menu open"
        style={{ ...(skin.vars as React.CSSProperties), left: mainMenu.x, top: mainMenu.y }}
        onContextMenu={e => e.preventDefault()}
      >
        {mainItems.map((item, i) =>
          item === 'separator' ? <div key={i} className="dd-player__menu-separator" role="separator" />
          : 'heading' in item ? <div key={i} className="dd-player__menu-heading">{item.heading}</div>
          : (
            <button key={i} role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
              aria-checked={item.checked} disabled={item.disabled}
              onClick={() => { item.run(); setMainMenu(null); }}>
              <span className="dd-player__menu-check" aria-hidden>{item.checked ? '✓' : ''}</span>{item.label}
            </button>
          ))}
      </div>,
      document.body,
    )}
    </>
  );
}
