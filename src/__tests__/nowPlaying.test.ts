import { describe, expect, it } from 'vitest';
import { ago, listeningRows, parseNowPlaying } from '../nowPlaying';

describe('parseNowPlaying', () => {
  it('keeps a well-formed answer', () => {
    const d = parseNowPlaying({
      nowPlaying: { title: 'Archangel', artist: 'Burial', nowPlaying: true },
      recent: [{ title: 'Near Dark', artist: 'Burial', playedAt: 1765750000 }],
      fetchedAt: 1765750100,
    });
    expect(d).toEqual({
      nowPlaying: { title: 'Archangel', artist: 'Burial', nowPlaying: true },
      recent: [{ title: 'Near Dark', artist: 'Burial', playedAt: 1765750000 }],
      fetchedAt: 1765750100,
    });
  });

  it('keeps album and url, and drops art and unknown keys', () => {
    const d = parseNowPlaying({
      nowPlaying: null,
      recent: [{ title: 't', artist: 'a', album: 'Untrue', url: 'https://last.fm/x', art: 'https://img', extra: 1 }],
      fetchedAt: 1,
    });
    expect(d?.recent[0]).toEqual({ title: 't', artist: 'a', album: 'Untrue', url: 'https://last.fm/x' });
  });

  it('returns null for an error body, a string, or no recent array', () => {
    expect(parseNowPlaying({ error: 'last.fm unreachable' })).toBeNull();
    expect(parseNowPlaying('<html>')).toBeNull();
    expect(parseNowPlaying(null)).toBeNull();
    expect(parseNowPlaying({ nowPlaying: null })).toBeNull();
  });

  it('drops items without a string title or artist, and a bad nowPlaying becomes null', () => {
    const d = parseNowPlaying({ nowPlaying: { artist: 'x' }, recent: [{ title: 'ok', artist: 'a' }, { title: 3 }, null], fetchedAt: 1 });
    expect(d).toEqual({ nowPlaying: null, recent: [{ title: 'ok', artist: 'a' }], fetchedAt: 1 });
  });

  it('falls back to 0 for a missing fetchedAt', () => {
    expect(parseNowPlaying({ nowPlaying: null, recent: [] })?.fetchedAt).toBe(0);
  });
});

describe('ago', () => {
  const nowS = 1765750000;
  const now = nowS * 1000;
  it.each([
    [nowS - 30, 'just now'],
    [nowS - 12 * 60, '12 min ago'],
    [nowS - 3 * 3600, '3 h ago'],
    [nowS - 86400, '1 day ago'],
    [nowS - 5 * 86400, '5 days ago'],
    [nowS + 20, 'just now'],
  ])('%s → %s', (t, s) => expect(ago(t, now)).toBe(s));
});

describe('listeningRows', () => {
  it('puts the live track first and caps at 50', () => {
    const recent = Array.from({ length: 50 }, (_, i) => ({ title: `t${i}`, artist: 'a', playedAt: i }));
    const rows = listeningRows({ nowPlaying: { title: 'live', artist: 'a', nowPlaying: true }, recent, fetchedAt: 0 });
    expect(rows).toHaveLength(50);
    expect(rows[0].title).toBe('live');
    expect(rows[1].title).toBe('t0');
  });

  it('is just the recent tracks when nothing is live', () => {
    const rows = listeningRows({ nowPlaying: null, recent: [{ title: 'x', artist: 'a' }], fetchedAt: 0 });
    expect(rows.map((r) => r.title)).toEqual(['x']);
  });
});
