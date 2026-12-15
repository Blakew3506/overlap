import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MINUTE, mergeIntervals, overlapsAny, timeline, statusDuring, commonWindows, pickBest, bestTimes, expandWeekly,
} from '../src/overlap.js';
import { parseICS, studyMatcher } from '../src/ics.js';
import { makeShareCode, readShareCode } from '../src/share.js';
import { parseEvents, parseFreeBusy } from '../src/google.js';

// Fix the time zone here so the tests pass the same way on Mac, Windows and Linux.
process.env.TZ = 'America/Chicago';

const at = (day, hour, minute = 0) => new Date(2026, 11, day, hour, minute).getTime(); // December 2026
const hours = (list) => list.map(([s, e]) => [new Date(s).getHours(), new Date(e).getHours()]);

function member(id, busy = [], study = []) {
  return { id, line: { busy: mergeIntervals(busy), study: mergeIntervals(study), covers: [-Infinity, Infinity] } };
}

test('merges touching and overlapping intervals', () => {
  assert.deepEqual(mergeIntervals([[5, 7], [1, 3], [3, 4], [6, 9], [2, 2]]), [[1, 4], [5, 9]]);
});

test('overlap check treats the end of an interval as free', () => {
  const list = [[10, 20], [30, 40]];
  assert.equal(overlapsAny(list, 20, 30), false);
  assert.equal(overlapsAny(list, 19, 21), true);
  assert.equal(overlapsAny(list, 0, 100), true);
});

test('finds maximal windows, including a longer one with fewer people', () => {
  const members = [
    member('a'),
    member('b', [[at(14, 12), at(14, 13)]]),
    member('c', [[at(14, 15), at(14, 18)]]),
  ];
  const found = commonWindows({ members, start: at(14, 10), end: at(14, 18), minLength: 60 * MINUTE, accept: ['free'] });
  const summary = found.map((w) => `${new Date(w.start).getHours()}-${new Date(w.end).getHours()}:${w.ids.join('')}`).sort();
  assert.deepEqual(summary, ['10-12:abc', '10-15:ac', '13-15:abc', '13-18:ab']);
  assert.equal(pickBest(found, 1)[0].ids.length, 3);
});

test('a required person has to be in every window', () => {
  const members = [member('me', [[at(14, 0), at(15, 0)]]), member('b'), member('c')];
  const found = commonWindows({ members, start: at(14, 10), end: at(14, 12), minLength: 60 * MINUTE, accept: ['free'], requiredId: 'me' });
  assert.equal(found.length, 0);
});

test('nobody with no data is ever counted as free', () => {
  assert.equal(timeline({ weekly: { busy: [], study: [] }, feeds: {} }, at(14, 0), at(21, 0)), null);
  const line = timeline({ feeds: { f: { from: at(14, 0), to: at(16, 0), busy: [], study: [] } } }, at(14, 0), at(21, 0));
  assert.equal(statusDuring(line, at(15, 9), at(15, 10)), 'free');
  assert.equal(statusDuring(line, at(17, 9), at(17, 10)), 'unknown');
});

test('weekly template lands on the right weekday', () => {
  const monday9am = 1 * 48 + 18;
  assert.deepEqual(expandWeekly([monday9am], at(14, 0), at(28, 0)), [
    [at(14, 9), at(14, 9, 30)], [at(21, 9), at(21, 9, 30)],
  ]);
});

test('study mode reports people already studying at the same time', () => {
  const members = [
    member('me', [], [[at(15, 15), at(15, 17)]]),
    member('b', [], [[at(15, 16), at(15, 18)]]),
  ];
  const { already, open } = bestTimes({
    members, firstDay: new Date(2026, 11, 14), fromHour: 9, toHour: 23, minLength: 60 * MINUTE, mode: 'study', meId: 'me', now: at(14, 8),
  });
  assert.deepEqual(hours(already.map((w) => [w.start, w.end])), [[16, 17]]);
  assert.ok(open.length > 0);
});

test('never suggests a time that has already passed', () => {
  const { open } = bestTimes({
    members: [member('me'), member('b')], firstDay: new Date(2026, 11, 14), fromHour: 9, toHour: 23, minLength: 60 * MINUTE, mode: 'hang', meId: 'me', now: at(14, 20, 50),
  });
  assert.ok(open.every((w) => w.start >= at(14, 21)));
});

const CALENDAR = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//test//EN
BEGIN:VTIMEZONE
TZID:America/New_York
BEGIN:STANDARD
DTSTART:19701101T020000
RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU
TZOFFSETFROM:-0400
TZOFFSETTO:-0500
END:STANDARD
BEGIN:DAYLIGHT
DTSTART:19700308T020000
RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU
TZOFFSETFROM:-0500
TZOFFSETTO:-0400
END:DAYLIGHT
END:VTIMEZONE
BEGIN:VEVENT
UID:class
SUMMARY:Secret class name
DTSTART;TZID=America/New_York:20261207T100000
DTEND;TZID=America/New_York:20261207T110000
RRULE:FREQ=WEEKLY;COUNT=4
EXDATE;TZID=America/New_York:20261221T100000
END:VEVENT
BEGIN:VEVENT
UID:class
RECURRENCE-ID;TZID=America/New_York:20261214T100000
SUMMARY:Secret class name
DTSTART;TZID=America/New_York:20261214T140000
DTEND;TZID=America/New_York:20261214T150000
END:VEVENT
BEGIN:VEVENT
UID:study
SUMMARY:Study: data structures
DTSTART:20261215T210000Z
DTEND:20261215T230000Z
END:VEVENT
BEGIN:VEVENT
UID:free
SUMMARY:Reminder
TRANSP:TRANSPARENT
DTSTART:20261216T180000Z
DTEND:20261216T190000Z
END:VEVENT
BEGIN:VEVENT
UID:gone
SUMMARY:Cancelled thing
STATUS:CANCELLED
DTSTART:20261216T200000Z
DTEND:20261216T210000Z
END:VEVENT
BEGIN:VEVENT
UID:holiday
SUMMARY:Holiday
DTSTART;VALUE=DATE:20261217
DTEND;VALUE=DATE:20261218
END:VEVENT
BEGIN:VEVENT
UID:due
SUMMARY:Homework due
DTSTART:20261218T055900Z
DTEND:20261218T055900Z
END:VEVENT
END:VCALENDAR`;

test('reads repeats, moved and removed classes, time zones, and ignores non-blocking events', () => {
  const result = parseICS(CALENDAR, { from: at(14, 0), to: at(31, 0) });
  // New York 2-3 PM is 1-2 PM in Chicago. Dec 21 was removed. Dec 28 is 10 AM NY = 9 AM Chicago.
  assert.deepEqual(result.busy, [[at(14, 13), at(14, 14)], [at(28, 9), at(28, 10)]]);
  assert.deepEqual(result.study, [[at(15, 15), at(15, 17)]]);
  assert.equal(result.skippedAllDay, 1);
  assert.ok(!JSON.stringify(result).includes('Secret'), 'event names must not be kept');
});

test('study words match whole words only', () => {
  const isStudy = studyMatcher('study, hw');
  assert.equal(isStudy('CS study sesh'), true);
  assert.equal(isStudy('HW 5'), true);
  assert.equal(isStudy('Showcase'), false);
});

test('rejects files that are not calendars', () => {
  assert.throws(() => parseICS('hello', { from: 0, to: 1 }), /calendar file/);
});

test('share codes survive a round trip through a chat message', () => {
  const me = {
    id: 'p_1', name: 'Zoë 🎸',
    feeds: { a: { from: at(14, 0), to: at(30, 0), busy: [[at(15, 9), at(15, 10, 3)]], study: [[at(16, 14), at(16, 16)]] } },
  };
  const code = makeShareCode(me, at(14, 12));
  const wrapped = `here you go!\n${code.slice(0, 30)}\n${code.slice(30)}\n`;
  for (const text of [code, wrapped, `mine: ${code} thanks`]) {
    const got = readShareCode(text);
    assert.equal(got.name, 'Zoë 🎸');
    assert.deepEqual(got.feed.busy, [[at(15, 9), at(15, 10, 5)]]); // rounded up, never down
    assert.deepEqual(got.feed.study, [[at(16, 14), at(16, 16)]]);
    assert.equal(got.feed.to, at(30, 0));
  }
});

test('damaged share codes give a readable error', () => {
  assert.throws(() => readShareCode('nothing here'), /No share code/);
  assert.throws(() => readShareCode('OVL1:eyJpIjoi'), /incomplete/);
});

test('turns Google responses into busy and study times', () => {
  const free = parseFreeBusy({ calendars: { primary: { busy: [{ start: '2026-12-15T15:00:00Z', end: '2026-12-15T16:00:00Z' }] } } });
  assert.equal(free.busy.length, 1);
  const time = (h) => ({ dateTime: `2026-12-15T${h}:00:00Z` });
  const events = parseEvents([
    { summary: 'Library', start: time('15'), end: time('16') },
    { summary: 'Lab', start: time('17'), end: time('18') },
    { summary: 'Skipped', start: time('19'), end: time('20'), attendees: [{ self: true, responseStatus: 'declined' }] },
  ], 'library');
  assert.equal(events.study.length, 1);
  assert.equal(events.busy.length, 1);
});

test('shows friends who are studying when you are free to join, not when you are busy', () => {
  const friends = [
    member('b', [], [[at(15, 10), at(15, 12)], [at(16, 10), at(16, 12)]]),
    member('c', [], [[at(15, 10), at(15, 12)], [at(16, 10), at(16, 12)]]),
  ];
  const { already } = bestTimes({
    members: [member('me', [[at(16, 11), at(16, 12)]]), ...friends],
    firstDay: new Date(2026, 11, 14), fromHour: 9, toHour: 23, minLength: 60 * MINUTE, mode: 'study', meId: 'me', now: at(14, 8),
  });
  assert.deepEqual(already.map((w) => new Date(w.start).getDate()), [15]);
});
