// Google Calendar sign-in and sync, entirely in the browser.
// By default it asks only for free/busy times, so event names never reach the app.
// Finding study sessions needs permission to read events; names are checked, then dropped.

import { mergeIntervals } from './overlap.js';
import { studyMatcher } from './ics.js';

const API = 'https://www.googleapis.com/calendar/v3';
const SCOPES = {
  busyOnly: 'https://www.googleapis.com/auth/calendar.freebusy',
  withStudy: 'https://www.googleapis.com/auth/calendar.events.readonly',
};

export function parseFreeBusy(json) {
  const calendar = json?.calendars?.primary;
  if (!calendar || calendar.errors) throw new Error('Google did not return your free/busy times.');
  return { busy: mergeIntervals(calendar.busy.map((b) => [Date.parse(b.start), Date.parse(b.end)])), study: [] };
}

export function parseEvents(items, studyWords) {
  const isStudy = studyMatcher(studyWords);
  const busy = [];
  const study = [];
  for (const item of items) {
    if (item.status === 'cancelled' || item.transparency === 'transparent') continue;
    if (!item.start?.dateTime || !item.end?.dateTime) continue; // all-day
    if (item.attendees?.some((a) => a.self && a.responseStatus === 'declined')) continue;
    (isStudy(item.summary) ? study : busy).push([Date.parse(item.start.dateTime), Date.parse(item.end.dateTime)]);
  }
  return { busy: mergeIntervals(busy), study: mergeIntervals(study) };
}

/** Add a script tag once, when the feature that needs it is first used. */
export function loadScript(src, ready, failure) {
  if (ready()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.onload = resolve;
    script.onerror = () => { script.remove(); reject(new Error(`${failure} Check your connection.`)); };
    document.head.append(script);
  });
}

export function loadGoogleScript() {
  return loadScript('https://accounts.google.com/gsi/client', () => window.google?.accounts?.oauth2, 'Could not load Google sign-in.');
}

function requestToken(clientId, scope) {
  return new Promise((resolve, reject) => {
    const client = window.google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope,
      callback: (response) => (response.error
        ? reject(new Error('Google sign-in was not completed.'))
        : resolve(response.access_token)),
      error_callback: () => reject(new Error('The Google sign-in window was closed.')),
    });
    client.requestAccessToken();
  });
}

async function call(url, token, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  });
  if (!response.ok) throw new Error(`Google Calendar answered with an error (${response.status}).`);
  return response.json();
}

export async function syncGoogle({ clientId, findStudy, studyWords, from, to }) {
  await loadGoogleScript();
  const token = await requestToken(clientId, findStudy ? SCOPES.withStudy : SCOPES.busyOnly);
  const range = { timeMin: new Date(from).toISOString(), timeMax: new Date(to).toISOString() };
  let result;
  if (findStudy) {
    const items = [];
    let pageToken = '';
    do {
      const query = new URLSearchParams({ ...range, singleEvents: 'true', maxResults: '2500' });
      if (pageToken) query.set('pageToken', pageToken);
      const page = await call(`${API}/calendars/primary/events?${query}`, token);
      items.push(...page.items);
      pageToken = page.nextPageToken || '';
    } while (pageToken);
    result = parseEvents(items, studyWords);
  } else {
    result = parseFreeBusy(await call(`${API}/freeBusy`, token, {
      method: 'POST', body: JSON.stringify({ ...range, items: [{ id: 'primary' }] }),
    }));
  }
  return { label: 'Google Calendar', from, to, ...result };
}
