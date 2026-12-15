// The matching engine. Plain functions on intervals, no DOM, so it can be tested.
// An interval is [startMs, endMs). Lists are kept sorted and non-overlapping.

export const MINUTE = 60_000;

export function mergeIntervals(list) {
  const sorted = list.filter(([s, e]) => e > s).sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const [s, e] of sorted) {
    const last = out[out.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}

/** Binary search: does any interval in a merged list intersect [s, e)? */
export function overlapsAny(merged, s, e) {
  let lo = 0;
  let hi = merged.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (merged[mid][1] <= s) lo = mid + 1;
    else hi = mid;
  }
  return lo < merged.length && merged[lo][0] < e;
}

/** Local wall-clock time on a given date. Stays correct across daylight saving. */
export function atTime(date, minutesAfterMidnight) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, minutesAfterMidnight).getTime();
}

export function addDays(date, n) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + n);
}

/** Turn a repeating weekly template (half-hour slot numbers, Sunday = 0) into real intervals. */
export function expandWeekly(slots, from, to) {
  const out = [];
  if (!slots.length) return out;
  const byDay = Array.from({ length: 7 }, () => []);
  for (const slot of slots) byDay[Math.floor(slot / 48)].push(slot % 48);
  for (let day = new Date(from); day.getTime() < to; day = addDays(day, 1)) {
    for (const half of byDay[day.getDay()]) {
      out.push([atTime(day, half * 30), atTime(day, (half + 1) * 30)]);
    }
  }
  return out;
}

/**
 * Combine everything known about one person between `from` and `to`.
 * Returns null when there is no data at all, so nobody looks "free" by accident.
 * `covers` is the span the data is good for.
 */
export function timeline(person, from, to) {
  const feeds = Object.values(person.feeds || {});
  const weekly = person.weekly || { busy: [], study: [] };
  if (!feeds.length && !weekly.busy.length && !weekly.study.length) return null;

  const covers = feeds.length
    ? [Math.max(...feeds.map((f) => f.from)), Math.min(...feeds.map((f) => f.to))]
    : [-Infinity, Infinity];

  const busy = expandWeekly(weekly.busy, from, to);
  const study = expandWeekly(weekly.study, from, to);
  for (const feed of feeds) {
    for (const [list, source] of [[busy, feed.busy], [study, feed.study]]) {
      for (const iv of source) if (iv[1] > from && iv[0] < to) list.push(iv);
    }
  }
  return { busy: mergeIntervals(busy), study: mergeIntervals(study), covers };
}

/** 'busy' beats 'study' beats 'free'. 'unknown' means we have no data for that time. */
export function statusDuring(line, s, e) {
  if (!line || s < line.covers[0] || e > line.covers[1]) return 'unknown';
  if (overlapsAny(line.busy, s, e)) return 'busy';
  if (overlapsAny(line.study, s, e)) return 'study';
  return 'free';
}

/**
 * Find every maximal stretch of [start, end) where a set of people qualifies.
 * "Maximal" means you can't make it longer without losing somebody.
 *
 * 1. Cut the window at every moment anyone's status changes (a sweep line).
 * 2. Record who qualifies inside each piece.
 * 3. For each run of pieces, intersect those sets and keep the run only if
 *    neither neighbour contains the whole set.
 */
export function commonWindows({ members, start, end, minLength, accept, requiredId, minPeople = 2 }) {
  if (end - start < minLength) return [];
  const cuts = new Set([start, end]);
  for (const { line } of members) {
    if (!line) continue;
    for (const iv of [...line.busy, ...line.study, line.covers]) {
      for (const t of iv) if (t > start && t < end) cuts.add(t);
    }
  }
  const times = [...cuts].sort((a, b) => a - b);
  const sets = times.slice(0, -1).map((s, i) =>
    members.filter((m) => accept.includes(statusDuring(m.line, s, times[i + 1]))).map((m) => m.id));

  const contains = (set, ids) => ids.every((id) => set.includes(id));
  const found = [];
  for (let i = 0; i < sets.length; i++) {
    let ids = sets[i];
    for (let j = i; j < sets.length; j++) {
      ids = ids.filter((id) => sets[j].includes(id));
      if (ids.length < minPeople || (requiredId && !ids.includes(requiredId))) break;
      const growsLeft = i > 0 && contains(sets[i - 1], ids);
      const growsRight = j < sets.length - 1 && contains(sets[j + 1], ids);
      if (!growsLeft && !growsRight && times[j + 1] - times[i] >= minLength) {
        found.push({ start: times[i], end: times[j + 1], ids });
      }
    }
  }
  return found;
}

/** More people first, then longer (up to 3 hours), then sooner. Skip near-duplicates. */
export function pickBest(windows, limit) {
  const length = (w) => Math.min(w.end - w.start, 180 * MINUTE);
  const ranked = [...windows].sort((a, b) =>
    b.ids.length - a.ids.length || length(b) - length(a) || a.start - b.start);
  const picked = [];
  for (const w of ranked) {
    const repeat = picked.some((p) => {
      const shared = Math.min(p.end, w.end) - Math.max(p.start, w.start);
      return shared > 0.5 * Math.min(p.end - p.start, w.end - w.start);
    });
    if (!repeat) picked.push(w);
    if (picked.length === limit) break;
  }
  return picked;
}

/**
 * Best times for a group over the seven days starting at `firstDay`.
 * mode 'hang': people who are free. mode 'study': people free or already studying,
 * plus the times two or more are studying anyway.
 */
export function bestTimes({ members, firstDay, fromHour, toHour, minLength, mode, meId, now, limit = 4 }) {
  const open = [];
  const already = [];
  const quarter = 15 * MINUTE;
  const earliest = Math.ceil(now / quarter) * quarter;
  const requiredId = members.some((m) => m.id === meId && m.line) ? meId : undefined;

  for (let d = 0; d < 7; d++) {
    const day = addDays(firstDay, d);
    const start = Math.max(atTime(day, fromHour * 60), earliest);
    const end = atTime(day, toHour * 60);
    const base = { members, start, end, requiredId };
    open.push(...commonWindows({ ...base, minLength, accept: mode === 'study' ? ['free', 'study'] : ['free'] }));
    if (mode === 'study') {
      // Friends studying without you still count, as long as you're free to join them.
      const studying = commonWindows({ ...base, requiredId: undefined, minLength: 30 * MINUTE, accept: ['study'] });
      const me = requiredId && members.find((m) => m.id === meId);
      already.push(...studying.filter((w) =>
        !me || w.ids.includes(meId) || statusDuring(me.line, w.start, w.end) === 'free'));
    }
  }
  return { open: pickBest(open, limit), already: pickBest(already, limit) };
}
