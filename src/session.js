// Keeps shared groups current: who is signed in, what the database says, and
// publishing this person's times. The screens in app.js read `session` and nothing here
// touches the page.

import { call, fromServer, firstName, startCloud, signOut } from './cloud.js';
import { makeShareCode } from './share.js';

const SHARED_DAYS = 56;
const CHECK_EVERY = 20 * 1000;

/**
 * state()      the saved local data
 * hasData(p)   whether a person has any calendar or painted times
 * changed()    redraw, the server data is different
 * gone(name)   the group on screen was deleted, or you were removed from it
 * signedIn()   called once after each sign-in
 * failed(msg)  show an error
 */
export function createSession({ state, hasData, changed, gone, signedIn, failed }) {
  const session = { user: null, status: 'loading', groups: [], people: {}, mine: null };
  let snapshot = '';
  let published = null;
  let timer;

  const me = () => state().people[state().meId];
  const displayName = () => ((me().shareName || '').trim() || firstName(session.user)).slice(0, 30);

  async function refresh() {
    const user = session.user;
    if (!user) return;
    const rows = await call('my_groups');
    if (session.user !== user) return; // signed out while waiting
    const next = JSON.stringify(rows);
    if (next === snapshot && session.status === 'ready') return;
    const open = session.groups.find((g) => g.id === state().activeGroupId);
    snapshot = next;
    Object.assign(session, fromServer(rows, user.id, state().meId), { status: 'ready' });
    if (open && !session.groups.some((g) => g.id === open.id)) gone(open.name);
    changed();
    publishSoon();
  }

  async function publish() {
    if (!session.user || !session.groups.length) return;
    const person = me();
    let schedule = null; // null leaves whatever the server already has (maybe from another device)
    if (!person.sample && hasData(person)) {
      try {
        schedule = makeShareCode({ ...person, name: displayName() }, Date.now(), SHARED_DAYS);
      } catch {
        schedule = ''; // the calendar data has run out
      }
    } else if (state().publishedFromHere) {
      schedule = ''; // this device shared times before and they have since been removed
    }
    const key = `${displayName()}|${schedule}`;
    if (key === published) return;
    published = key;
    try {
      await call('save_profile', { p_name: displayName(), p_schedule: schedule });
      if (schedule) state().publishedFromHere = true;
      else if (schedule === '') delete state().publishedFromHere;
      await refresh();
    } catch (error) {
      published = null;
      failed(error.message);
    }
  }

  function publishSoon() {
    if (!session.user) return;
    clearTimeout(timer);
    timer = setTimeout(publish, 500);
  }

  async function setUser(user) {
    if (user && session.user?.id === user.id) return;
    clearTimeout(timer);
    snapshot = '';
    published = null;
    Object.assign(session, { user, status: user ? 'loading' : 'signed-out', groups: [], people: {}, mine: null });
    changed();
    if (!user) return;
    try {
      await refresh();
      await signedIn();
    } catch (error) {
      failed(error.message);
    }
  }

  async function start() {
    try {
      await setUser(await startCloud(setUser));
    } catch (error) {
      session.status = 'error';
      failed(error.message);
      return;
    }
    const check = () => { if (!document.hidden) refresh().catch(() => {}); };
    setInterval(check, CHECK_EVERY);
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
  }

  return {
    session,
    start,
    displayName,
    publishSoon,
    /** Run a database function, then pick up the result. */
    async run(name, args) {
      const result = await call(name, args);
      await refresh();
      return result;
    },
    peek: (invite) => call('peek_invite', { p_invite: invite }),
    async signOut() {
      await signOut();
      await setUser(null);
    },
  };
}
