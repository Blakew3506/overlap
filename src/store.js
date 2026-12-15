// Everything is saved in this browser only.

import { DEFAULT_STUDY_WORDS } from './ics.js';

const KEY = 'overlap.v1';

export function newId(prefix) {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return `${prefix}_${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export function emptyPerson(id, name) {
  return { id, name, weekly: { busy: [], study: [] }, feeds: {} };
}

export function emptyState() {
  const me = emptyPerson(newId('p'), 'You');
  return {
    version: 1,
    meId: me.id,
    people: { [me.id]: me },
    groups: [],
    activeGroupId: null,
    settings: { fromHour: 9, toHour: 23, minMinutes: 60, studyWords: DEFAULT_STUDY_WORDS },
  };
}

export function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY));
    return saved?.version === 1 ? saved : null;
  } catch {
    return null;
  }
}

/** Returns false if the browser refused, so the app can warn instead of losing data silently. */
export function save(state) {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}
