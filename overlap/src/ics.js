// Reads .ics files (Google Calendar export, Apple Calendar export, Canvas feed)
// and keeps only WHEN you are busy or studying. Event names are never stored.

import ICAL from '../vendor/ical.js';
import { mergeIntervals } from './overlap.js';

export const DEFAULT_STUDY_WORDS = 'study, studying, library, homework, hw, review session, tutoring';

/** Build a whole-word, case-insensitive matcher from a comma separated list. */
export function studyMatcher(words) {
  const parts = words.split(',').map((w) => w.trim()).filter(Boolean)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!parts.length) return () => false;
  const pattern = new RegExp(`(^|[^\\p{L}\\p{N}])(${parts.join('|')})($|[^\\p{L}\\p{N}])`, 'iu');
  return (title) => pattern.test(title || '');
}

export function parseICS(text, { from, to, studyWords = DEFAULT_STUDY_WORDS, countAllDay = false }) {
  let calendar;
  try {
    calendar = new ICAL.Component(ICAL.parse(text));
  } catch {
    throw new Error('That file is not a calendar file. Choose one ending in .ics.');
  }
  if (calendar.name !== 'vcalendar') throw new Error('That file is not a calendar file.');
  for (const zone of calendar.getAllSubcomponents('vtimezone')) ICAL.TimezoneService.register(zone);

  const isStudy = studyMatcher(studyWords);
  const busy = [];
  const study = [];
  let skippedAllDay = 0;

  const add = (item, startTime, endTime) => {
    const s = startTime.toJSDate().getTime();
    const e = endTime.toJSDate().getTime();
    if (!(e > s) || e <= from || s >= to) return; // zero length = a deadline, not a time block
    const value = (name) => String(item.component.getFirstPropertyValue(name) || '').toUpperCase();
    if (value('status') === 'CANCELLED' || value('transp') === 'TRANSPARENT') return;
    if (startTime.isDate && !countAllDay) { skippedAllDay++; return; }
    (isStudy(item.summary) ? study : busy).push([Math.max(s, from), Math.min(e, to)]);
  };

  for (const component of calendar.getAllSubcomponents('vevent')) {
    if (!component.getFirstPropertyValue('dtstart')) continue;
    const event = new ICAL.Event(component);
    if (event.isRecurrenceException()) {
      add(event, event.startDate, event.endDate); // one moved or edited occurrence
    } else if (!event.isRecurring()) {
      add(event, event.startDate, event.endDate);
    } else {
      const iterator = event.iterator();
      let next;
      let guard = 0;
      while ((next = iterator.next()) && guard++ < 20000) {
        if (next.toJSDate().getTime() >= to) break;
        const occurrence = event.getOccurrenceDetails(next);
        if (occurrence.item !== event) continue; // handled above as an exception
        add(event, occurrence.startDate, occurrence.endDate);
      }
    }
  }

  return { busy: mergeIntervals(busy), study: mergeIntervals(study), from, to, skippedAllDay };
}
