// What a Last.fm now-playing endpoint answers (the lastfm-fecth-lambda shape),
// read defensively: anything unusable is dropped, never rendered.

/** One scrobble: plain text from Last.fm, to render as text. */
export interface ScrobbledTrack {
  title: string;
  artist: string;
  album?: string;
  url?: string;
  /** When it was played, in UNIX seconds; not set for the live track. */
  playedAt?: number;
  /** Playing right now. */
  nowPlaying?: boolean;
}

export interface NowPlayingData {
  /** The live track, or null when nothing is playing. */
  nowPlaying: ScrobbledTrack | null;
  /** Recent scrobbles, newest first, never including the live track. */
  recent: ScrobbledTrack[];
  /** When the endpoint asked Last.fm, in UNIX seconds. */
  fetchedAt: number;
}

/** The most rows the Listening playlist shows. */
export const MAX_ROWS = 50;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

function parseTrack(v: unknown): ScrobbledTrack | null {
  if (!isObject(v) || typeof v.title !== 'string' || typeof v.artist !== 'string') return null;
  const t: ScrobbledTrack = { title: v.title, artist: v.artist };
  if (typeof v.album === 'string') t.album = v.album;
  if (typeof v.url === 'string') t.url = v.url;
  if (typeof v.playedAt === 'number' && Number.isFinite(v.playedAt)) t.playedAt = v.playedAt;
  if (v.nowPlaying === true) t.nowPlaying = true;
  return t;
}

/** The endpoint's JSON as `NowPlayingData`, or null when it isn't that shape (an error body, an HTML page). */
export function parseNowPlaying(json: unknown): NowPlayingData | null {
  if (!isObject(json) || !Array.isArray(json.recent)) return null;
  return {
    nowPlaying: parseTrack(json.nowPlaying),
    recent: json.recent.map(parseTrack).filter((t): t is ScrobbledTrack => t !== null),
    fetchedAt: typeof json.fetchedAt === 'number' ? json.fetchedAt : 0,
  };
}

/** How long ago `playedAt` (UNIX seconds) was: `just now`, `12 min ago`, `3 h ago`, `1 day ago`. */
export function ago(playedAt: number, nowMs: number): string {
  const s = Math.floor(nowMs / 1000 - playedAt);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  const d = Math.floor(s / 86400);
  return `${d} ${d === 1 ? 'day' : 'days'} ago`;
}

/** The Listening playlist: the live track first, then the recent ones, at most `MAX_ROWS`. */
export function listeningRows(data: NowPlayingData): ScrobbledTrack[] {
  return (data.nowPlaying ? [data.nowPlaying, ...data.recent] : data.recent).slice(0, MAX_ROWS);
}
