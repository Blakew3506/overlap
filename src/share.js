// "Share codes" let friends compare calendars with no server: each person copies a
// short text into the group chat. It holds times only, never event names.

import { MINUTE, mergeIntervals, timeline } from './overlap.js';

const PREFIX = 'OVL1:';
const UNIT = 5 * MINUTE;
export const SHARE_DAYS = 28;

// Each interval is stored as "gap since the last one . length", in 5-minute steps, base 36.
function pack(intervals, origin) {
  let cursor = 0;
  const out = [];
  for (const [s, e] of intervals) {
    const start = Math.max(cursor, Math.floor((s - origin) / UNIT));
    const end = Math.ceil((e - origin) / UNIT); // round outward so nobody looks freer than they are
    if (end <= start) continue;
    out.push(`${(start - cursor).toString(36)}.${(end - start).toString(36)}`);
    cursor = end;
  }
  return out.join(',');
}

function unpack(text, origin) {
  if (!text) return [];
  const parts = text.split(',');
  if (parts.length > 3000) throw new Error('too long');
  let cursor = 0;
  return parts.map((part) => {
    const [gap, length] = part.split('.').map((n) => parseInt(n, 36));
    if (!Number.isFinite(gap) || !Number.isFinite(length)) throw new Error('bad interval');
    const start = cursor + gap;
    cursor = start + length;
    return [origin + start * UNIT, origin + cursor * UNIT];
  });
}

const toBase64 = (text) => btoa(String.fromCharCode(...new TextEncoder().encode(text)))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromBase64 = (code) => new TextDecoder().decode(
  Uint8Array.from(atob(code.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)));

export function makeShareCode(person, now, days = SHARE_DAYS) {
  const day = new Date(now);
  const from = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  let to = from + days * 24 * 60 * MINUTE;
  const line = timeline(person, from, to);
  if (!line) throw new Error('Add your calendar or paint your week first.');
  to = Math.min(to, line.covers[1]);
  if (to <= from) throw new Error('Your calendar data is out of date. Import it again.');
  const clip = (list) => list.map(([s, e]) => [Math.max(s, from), Math.min(e, to)]).filter(([s, e]) => e > s);
  const payload = {
    i: person.id, n: person.name, f: from, t: to,
    b: pack(mergeIntervals(clip(line.busy)), from),
    s: pack(mergeIntervals(clip(line.study)), from),
  };
  return PREFIX + toBase64(JSON.stringify(payload));
}

/** Accepts the code on its own or buried in a chat message with line breaks. */
export function readShareCode(text) {
  const start = text.indexOf(PREFIX);
  if (start < 0) throw new Error('No share code found. It starts with "OVL1:".');
  // Chat apps may wrap long codes, so try the run of code characters with and without the breaks.
  const rest = text.slice(start + PREFIX.length);
  const candidates = [rest.replace(/\s+/g, ''), rest.trim().split(/\s+/)[0]]
    .map((c) => (c.match(/^[A-Za-z0-9_-]*/) || [''])[0]);
  for (const code of candidates) {
    try {
      const p = JSON.parse(fromBase64(code));
      if (typeof p.i !== 'string' || typeof p.n !== 'string' || !(p.t > p.f)) continue;
      return {
        id: p.i.slice(0, 40),
        name: p.n.trim().slice(0, 30) || 'Friend',
        feed: { label: 'Share code', from: p.f, to: p.t, busy: unpack(p.b, p.f), study: unpack(p.s, p.f) },
      };
    } catch { /* try the next reading */ }
  }
  throw new Error('That code is incomplete. Ask your friend to copy the whole thing again.');
}
