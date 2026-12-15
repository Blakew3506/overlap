// The screens. All calendar logic lives in overlap.js, ics.js, share.js and google.js.

import { MINUTE, addDays, atTime, timeline, statusDuring, bestTimes } from './overlap.js';
import { parseICS } from './ics.js';
import { makeShareCode, readShareCode } from './share.js';
import { syncGoogle } from './google.js';
import { GOOGLE_CLIENT_ID } from './config.js';
import { cloudConfigured, signInButton } from './cloud.js';
import { createSession } from './session.js';
import { load, save, newId, emptyPerson, emptyState } from './store.js';
import { demoState } from './demo.js';

// The single-file preview build sets this; the preview can't reach Google or download files.
const PREVIEW = typeof __PREVIEW__ !== 'undefined' && __PREVIEW__;
const DAY = 24 * 60 * MINUTE;
const IMPORT_DAYS = 56;
const SHARED = !PREVIEW && cloudConfigured; // shared groups are on
const INVITE_KEY = 'overlap.invite';

let state = load() || demoState();
const ui = {
  view: 'group', mode: 'study', week: 0, cell: null, personId: null, brush: 'busy', code: '', message: null,
  confirmErase: false, renaming: null, draft: '', invite: null, stale: false,
};

/* ---------- small helpers ---------- */

/** Build an element. Text always goes in as text, so names from share codes can't inject HTML. */
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  let value;
  for (const [key, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), v);
    else if (key === 'value') value = v;
    else el.setAttribute(key, v === true ? '' : v);
  }
  el.append(...kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false));
  if (value !== undefined) el.value = value;
  return el;
}

const me = () => state.people[state.meId];
const today = () => addDays(new Date(), 0);

// Shared groups come from the database (session); local ones are saved in this browser (state).
const cloud = SHARED ? createSession({
  state: () => state,
  hasData: (person) => hasData(person),
  changed: () => { save(state); renderWhenIdle(); },
  gone: (name) => { state.activeGroupId = null; ui.message = { text: `You’re no longer in ${name}.` }; },
  signedIn: () => offerJoin(),
  failed: (text) => say(text),
}) : null;
const session = cloud?.session || { user: null, status: 'off', groups: [], people: {}, mine: null };

const allGroups = () => [...session.groups, ...state.groups];
const personOf = (id) => session.people[id] || state.people[id];
const nameOf = (id) => (id === state.meId ? 'You' : personOf(id)?.name || 'Someone');
const activeGroup = () => allGroups().find((g) => g.id === state.activeGroupId) || allGroups()[0] || null;

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const dateFormat = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
const shortDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
const range = (s, e) => `${timeFormat.format(s)} – ${timeFormat.format(e)}`;

function dayName(ms) {
  const diff = Math.round((atTime(new Date(ms), 0) - today().getTime()) / DAY);
  return diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : dateFormat.format(ms);
}

function list(names) {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

function avatar(person) {
  let hue = 0;
  for (const c of person.id) hue = (hue * 31 + c.charCodeAt(0)) % 360;
  const label = person.id === state.meId ? 'Me' : person.name.slice(0, 2);
  return h('span', { class: 'avatar', style: `--hue:${hue}`, 'aria-hidden': 'true' }, label);
}

function commit() {
  if (!save(state)) ui.message = { text: 'This browser is not saving data. Changes will be lost when you close the page.', stay: true };
  render();
  cloud?.publishSoon();
}

/** Redraw for news from the server, but never while someone is typing or painting. */
function renderWhenIdle() {
  ui.stale = painting !== null || Boolean(document.activeElement?.matches('input:not([type=checkbox]):not([type=file]), textarea, select'));
  if (!ui.stale) render();
}
setInterval(() => { if (ui.stale) renderWhenIdle(); }, 1000);

async function attempt(task) {
  try {
    await task();
  } catch (error) {
    say(error.message);
  }
}

function say(text, undo) {
  ui.message = { text, undo };
  render();
}

/** Run a change that can be undone from the message bar. */
function undoable(text, change) {
  const before = structuredClone(state);
  change();
  ui.message = { text, undo: () => { state = before; ui.message = null; commit(); } };
  commit();
}

/** The first time you add real data, the example schedule goes away. */
function claimMe() {
  if (!me().sample) return;
  me().weekly = { busy: [], study: [] };
  delete me().sample;
}

function hasData(person) {
  return Object.keys(person.feeds).length > 0 || person.weekly.busy.length + person.weekly.study.length > 0;
}

/** In a shared group, "you" means your real calendar: never the example one. */
function memberIn(group, id) {
  if (!group.shared || id !== state.meId) return personOf(id);
  if (!me().sample && hasData(me())) return me();
  return session.mine || emptyPerson(id, 'You');
}

function membersWithTimelines(group, from, to) {
  return group.memberIds.filter((id) => personOf(id)).map((id) => {
    const person = memberIn(group, id);
    return { id, person, line: timeline(person, from, to) };
  });
}

function suggestionsFor(group, firstDay) {
  const from = firstDay.getTime();
  const members = membersWithTimelines(group, from, addDays(firstDay, 7).getTime());
  const { fromHour, toHour, minMinutes } = state.settings;
  return {
    members,
    ...bestTimes({ members, firstDay, fromHour, toHour, minLength: minMinutes * MINUTE, mode: ui.mode, meId: state.meId, now: Date.now() }),
  };
}

/* ---------- group list ---------- */

function brand() {
  return h('div', { class: 'brand' },
    h('span', { class: 'mark', 'aria-hidden': 'true' }, h('i'), h('i')),
    h('span', {}, 'Overlap'));
}

function rail() {
  const current = activeGroup();
  return h('aside', { class: 'rail' },
    brand(),
    h('nav', { 'aria-label': 'Your groups', class: 'groups' },
      allGroups().map((group) => {
        const next = suggestionsFor(group, today()).open.slice().sort((a, b) => a.start - b.start)[0];
        const size = group.memberIds.length;
        return h('button', {
          id: `group-${group.id}`,
          class: 'group-item',
          'aria-current': ui.view === 'group' && current?.id === group.id ? 'page' : false,
          onclick: () => openGroup(group.id),
        },
        h('span', { class: 'group-name' }, group.name),
        h('span', { class: 'stack' }, group.memberIds.slice(0, 5).map((id) => personOf(id) && avatar(personOf(id)))),
        h('span', { class: 'preview' }, group.shared && 'Shared · ', size < 2 ? (group.shared ? 'Invite friends to compare' : 'Add people to compare')
          : next ? `${weekday.format(next.start)} ${timeFormat.format(next.start)} · ${next.ids.length === size ? 'everyone' : `${next.ids.length} of ${size}`}`
            : 'No shared time this week'));
      })),
    h('button', { id: 'new-group', class: 'quiet', onclick: newGroupDialog }, '+ New group'),
    h('button', {
      id: 'my-calendar', class: 'me-link', 'aria-current': ui.view === 'me' ? 'page' : false,
      onclick: () => { Object.assign(ui, { view: 'me', code: '', confirmErase: false }); render(); window.scrollTo(0, 0); },
    }, avatar(me()), h('span', {}, 'My calendar'),
    me().feeds.google && h('span', { class: 'tick', title: 'Google Calendar connected' }, '✓')));
}

function openGroup(id) {
  state.activeGroupId = id;
  Object.assign(ui, { view: 'group', cell: null, renaming: null });
  commit();
  window.scrollTo(0, 0);
}

/* ---------- one group ---------- */

function select(id, label, value, options, onchange) {
  return h('label', { class: 'field' }, h('span', {}, label),
    h('select', { id, value: String(value), onchange: (e) => onchange(Number(e.target.value)) },
      options.map(([v, text]) => h('option', { value: String(v) }, text))));
}

function controls() {
  const hourName = (hour) => (hour === 24 ? 'Midnight' : timeFormat.format(new Date(2026, 0, 1, hour)).replace(':00', ''));
  const hourOptions = (first, last) => Array.from({ length: last - first + 1 }, (_, i) => [first + i, hourName(first + i)]);
  const s = state.settings;
  const set = (key) => (v) => { s[key] = v; ui.cell = null; commit(); };
  const tab = (mode, text) => h('button', {
    id: `mode-${mode}`, 'aria-pressed': String(ui.mode === mode), onclick: () => { ui.mode = mode; ui.cell = null; render(); },
  }, text);
  return h('div', { class: 'controls' },
    h('div', { class: 'segmented', role: 'group', 'aria-label': 'What are you planning?' }, tab('study', 'Study'), tab('hang', 'Hang out')),
    select('from-hour', 'From', s.fromHour, hourOptions(6, 18), (v) => set('fromHour')(Math.min(v, s.toHour - 1))),
    select('to-hour', 'To', s.toHour, hourOptions(12, 24), (v) => set('toHour')(Math.max(v, s.fromHour + 1))),
    select('min-length', 'At least', s.minMinutes, [[30, '30 min'], [60, '1 hour'], [90, '1.5 hours'], [120, '2 hours']], set('minMinutes')));
}

function googleLink(title, window_) {
  const stamp = (ms) => new Date(ms).toISOString().replace(/[-:]|\.\d{3}/g, '');
  const query = new URLSearchParams({ action: 'TEMPLATE', text: title, dates: `${stamp(window_.start)}/${stamp(window_.end)}` });
  return `https://calendar.google.com/calendar/render?${query}`;
}

function downloadIcs(title, window_) {
  const stamp = (ms) => new Date(ms).toISOString().replace(/[-:]|\.\d{3}/g, '');
  const safe = title.replace(/[\\;,]/g, '\\$&').replace(/\n/g, ' ');
  const text = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Overlap//EN', 'BEGIN:VEVENT', `UID:${newId('e')}@overlap`,
    `DTSTAMP:${stamp(Date.now())}`, `DTSTART:${stamp(window_.start)}`, `DTEND:${stamp(window_.end)}`, `SUMMARY:${safe}`,
    'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  const link = h('a', { href: URL.createObjectURL(new Blob([text], { type: 'text/calendar' })), download: 'overlap.ics' });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

async function copy(text, done) {
  try {
    await navigator.clipboard.writeText(text);
    say(done);
  } catch {
    ui.message = { text: `Copy this: ${text}`, stay: true };
    render();
  }
}

function suggestion(group, window_, key, studying) {
  const everyone = group.memberIds.length;
  const missing = group.memberIds.filter((id) => !window_.ids.includes(id)).map(nameOf);
  const title = ui.mode === 'study' ? `Study: ${group.name}` : `Hang out: ${group.name}`;
  const others = window_.ids.filter((id) => id !== state.meId).map(nameOf);
  const invite = `${ui.mode === 'study' ? 'Study' : 'Hang out'} ${dateFormat.format(window_.start)}, ${range(window_.start, window_.end)}? `
    + `Looks open for ${list([...(window_.ids.includes(state.meId) ? ['me'] : []), ...others])}.`;
  const who = studying
    ? `${list(window_.ids.map(nameOf))} ${window_.ids.length > 1 || window_.ids[0] === state.meId ? 'are' : 'is'} studying${window_.ids.includes(state.meId) ? '' : ' · you’re free to join'}`
    : window_.ids.length === everyone ? `Everyone (${everyone})` : `${window_.ids.length} of ${everyone} · not ${list(missing)}`;

  return h('li', { class: `slot${studying ? ' studying' : ''}${window_.ids.length === everyone ? ' full' : ''}` },
    h('div', { class: 'what' },
      h('div', { class: 'when' }, h('strong', {}, dayName(window_.start)), ' ', h('span', {}, range(window_.start, window_.end))),
      h('div', { class: 'who' }, who)),
    h('div', { class: 'actions' },
      h('button', { id: `copy-${key}`, onclick: () => copy(invite, 'Invite copied. Paste it in your group chat.') }, 'Copy invite'),
      h('span', {}, 'Add to ',
        h('a', { href: googleLink(title, window_), target: '_blank', rel: 'noopener' }, 'Google'),
        !PREVIEW && [' · ', h('button', { id: `ics-${key}`, class: 'link', onclick: () => downloadIcs(title, window_) }, 'Apple')])));
}

function weekGrid(group, members, firstDay) {
  const { fromHour, toHour } = state.settings;
  const now = Date.now();
  const size = group.memberIds.length;
  const days = Array.from({ length: 7 }, (_, d) => addDays(firstDay, d));

  const cellInfo = (day, half) => {
    const start = atTime(day, half * 30);
    const end = atTime(day, (half + 1) * 30);
    const by = { free: [], study: [], busy: [], unknown: [] };
    for (const m of members) by[statusDuring(m.line, start, end)].push(m.id);
    return { start, end, by };
  };

  const grid = h('div', { class: 'week', role: 'group', 'aria-label': 'Shared week' },
    h('span'),
    days.map((d) => h('span', { class: 'day-head' }, weekday.format(d), h('b', {}, String(d.getDate())))));

  for (let half = fromHour * 2; half < toHour * 2; half++) {
    grid.append(h('span', { class: 'hour' }, half % 2 ? '' : timeFormat.format(new Date(2026, 0, 1, half / 2)).replace(':00', '')));
    days.forEach((day, d) => {
      const { start, end, by } = cellInfo(day, half);
      const available = by.free.length + (ui.mode === 'study' ? by.study.length : 0);
      const full = size > 1 && available === size;
      const studying = ui.mode === 'study' && by.study.length >= 2;
      const level = available < 2 ? 0 : 0.18 + 0.34 * ((available - 2) / Math.max(1, size - 2));
      const key = `${d}-${half}`;
      grid.append(h('button', {
        id: `cell-${key}`,
        class: ['cell', half % 2 === 0 && 'on-hour', full && 'full', studying && 'studying', end <= now && 'past', ui.cell === key && 'picked'].filter(Boolean).join(' '),
        style: `--level:${Math.round(level * 100)}%`,
        'aria-label': `${dateFormat.format(start)} ${timeFormat.format(start)}: ${available} of ${size} available${studying ? `, ${by.study.length} studying` : ''}`,
        onclick: () => { ui.cell = ui.cell === key ? null : key; render(); },
      }));
    });
  }

  let detail = h('p', { class: 'hint' }, 'Tap a square to see who’s free.');
  if (ui.cell) {
    const [d, half] = ui.cell.split('-').map(Number);
    if (half >= fromHour * 2 && half < toHour * 2) {
      const { start, end, by } = cellInfo(days[d], half);
      const row = (label, ids) => ids.length > 0 && h('div', {}, h('dt', {}, label), h('dd', {}, ids.map(nameOf).join(', ')));
      detail = h('div', { class: 'detail' },
        h('strong', {}, `${dateFormat.format(start)}, ${range(start, end)}`),
        h('dl', {}, row('Free', by.free), row('Studying', by.study), row('Busy', by.busy), row('No data', by.unknown)));
    }
  }

  return [grid, h('div', { class: `detail-bar${ui.cell ? ' open' : ''}`, 'aria-live': 'polite' }, detail)];
}

function groupView(group) {
  const firstDay = addDays(today(), ui.week * 7);
  const { members, open, already } = suggestionsFor(group, firstDay);
  const lastDay = addDays(firstDay, 6);
  const weekEnd = addDays(firstDay, 7).getTime();
  const missing = members.filter((m) => !m.line);
  const stale = members.filter((m) => m.line && m.line.covers[1] < weekEnd);
  const weekButton = (step, text, label) => h('button', {
    id: `week-${label}`, class: 'quiet', 'aria-label': `${label} week`, disabled: ui.week + step < 0 || ui.week + step > 7,
    onclick: () => { ui.week += step; ui.cell = null; render(); },
  }, text);

  return [
    h('header', { class: 'top' },
      groupTitle(group),
      group.shared && h('p', {}, group.isAdmin
        ? 'Shared group. You created it, so you can rename it, delete it and remove people.'
        : `Shared group run by ${nameOf(group.adminId)}.`),
      memberChips(group),
      removedList(group)),
    group.shared && members.some((m) => m.id === state.meId && !m.line) && h('div', { class: 'notice row' },
      h('span', {}, 'Friends can’t see your times yet.'),
      h('button', { id: 'add-my-calendar', onclick: () => { ui.view = 'me'; render(); window.scrollTo(0, 0); } }, 'Add my calendar')),
    controls(),
    missing.length > 0 && h('p', { class: 'notice' }, `No calendar yet for ${list(missing.map((m) => nameOf(m.id)))}, so they aren’t counted as free.`),
    stale.length > 0 && h('p', { class: 'notice' }, `${list(stale.map((m) => nameOf(m.id)))}: calendar data ends before this week does. ${group.shared ? 'It updates when they next open Overlap.' : 'Ask for a new code or import again.'}`),
    group.memberIds.length < 2
      ? h('p', { class: 'empty' }, group.shared ? 'Invite at least one friend to see when your times line up.' : 'Add at least one person to see when your times line up.')
      : [
        ui.mode === 'study' && already.length > 0 && h('section', {},
          h('h2', {}, 'Studying at the same time'),
          h('ul', { class: 'slots' }, already.slice(0, 3).map((w, i) => suggestion(group, w, `a${i}`, true)))),
        h('section', {},
          h('h2', {}, ui.mode === 'study' ? 'Good times to study together' : 'Good times to hang out'),
          open.length ? h('ul', { class: 'slots' }, open.slice(0, 3).map((w, i) => suggestion(group, w, `o${i}`, false)))
            : h('p', { class: 'empty' }, 'No shared time in these seven days. Try shorter sessions, wider hours or next week.')),
      ],
    h('section', { class: 'calendar' },
      h('div', { class: 'week-nav' },
        h('h2', {}, `${shortDate.format(firstDay)} – ${shortDate.format(lastDay)}`),
        weekButton(-1, '‹', 'Previous'), weekButton(1, '›', 'Next')),
      h('ul', { class: 'legend' },
        h('li', {}, h('i', { class: 'some' }), 'Some available'),
        h('li', {}, h('i', { class: 'all' }), 'Everyone available'),
        ui.mode === 'study' && h('li', {}, h('i', { class: 'now' }), '2+ already studying')),
      weekGrid(group, members, firstDay)),
  ];
}

/* ---------- managing a group ---------- */

function groupTitle(group) {
  if (ui.renaming === group.id) {
    const cancel = () => { ui.renaming = null; render(); };
    return h('form', {
      class: 'row rename',
      onsubmit: (e) => { e.preventDefault(); rename(group, ui.draft.trim()); },
      onkeydown: (e) => { if (e.key === 'Escape') cancel(); },
    },
    h('input', { id: 'rename-input', class: 'grow', 'aria-label': 'Group name', maxlength: '40', autocomplete: 'off', value: ui.draft, oninput: (e) => { ui.draft = e.target.value; } }),
    h('button', { id: 'rename-save', class: 'primary' }, 'Save'),
    h('button', { id: 'rename-cancel', type: 'button', class: 'quiet', onclick: cancel }, 'Cancel'));
  }
  const manage = !group.shared || group.isAdmin;
  return h('div', { class: 'title' },
    h('h1', {}, group.name),
    manage && h('button', {
      id: 'rename-group', class: 'quiet',
      onclick: () => {
        Object.assign(ui, { renaming: group.id, draft: group.name });
        render();
        document.getElementById('rename-input').select();
      },
    }, 'Rename'),
    manage && h('button', { id: 'delete-group', class: 'quiet danger', onclick: () => deleteGroup(group) }, 'Delete group'),
    !manage && h('button', { id: 'leave-group', class: 'quiet danger', onclick: () => leaveGroup(group) }, 'Leave group'));
}

function rename(group, name) {
  if (!name) return say('A group needs a name.');
  ui.renaming = null;
  if (!group.shared) {
    group.name = name;
    return commit();
  }
  render();
  return attempt(() => cloud.run('rename_group', { p_group: group.serverId, p_name: name }));
}

function deleteGroup(group) {
  if (!group.shared) {
    // Local groups can be brought back with Undo, so there is nothing to confirm.
    return undoable(`Deleted ${group.name}.`, () => {
      state.groups = state.groups.filter((g) => g.id !== group.id);
      state.activeGroupId = null;
      ui.cell = null;
    });
  }
  return confirmDialog(`Delete ${group.name}?`, 'This removes the group for everyone in it. There is no undo.', 'Delete for everyone', async () => {
    state.activeGroupId = null; // so it is not reported as taken away from you
    await cloud.run('delete_group', { p_group: group.serverId });
    ui.message = { text: `Deleted ${group.name}.` };
  });
}

function leaveGroup(group) {
  confirmDialog(`Leave ${group.name}?`, 'The others will stop seeing your times here. You can rejoin with the invite link.', 'Leave group', async () => {
    state.activeGroupId = null;
    await cloud.run('leave_group', { p_group: group.serverId });
    ui.message = { text: `You left ${group.name}.` };
  });
}

function removeMember(group, id) {
  const name = nameOf(id);
  if (!group.shared) {
    return undoable(`Removed ${name} from ${group.name}.`, () => { group.memberIds = group.memberIds.filter((m) => m !== id); ui.cell = null; });
  }
  return confirmDialog(`Remove ${name}?`, `${name} will lose access to ${group.name} and the invite link will not let them back in unless you allow it.`, 'Remove', async () => {
    await cloud.run('remove_member', { p_group: group.serverId, p_user: id.slice(2) });
    ui.cell = null;
    ui.message = { text: `Removed ${name} from ${group.name}.` };
  });
}

function memberChips(group) {
  const canRemove = !group.shared || group.isAdmin;
  return h('ul', { class: 'members' },
    group.memberIds.filter((id) => personOf(id)).map((id) => h('li', {},
      h('button', {
        id: `member-${id}`, class: 'member', title: `See ${nameOf(id)}`,
        onclick: () => { Object.assign(ui, id === state.meId ? { view: 'me', code: '' } : { view: 'person', personId: id }); render(); window.scrollTo(0, 0); },
      }, avatar(personOf(id)), nameOf(id), group.shared && id === group.adminId && h('span', { class: 'tag' }, 'admin')),
      canRemove && id !== state.meId && h('button', {
        id: `remove-${id}`, class: 'x', 'aria-label': `Remove ${nameOf(id)} from ${group.name}`, onclick: () => removeMember(group, id),
      }, '×'))),
    h('li', {}, group.shared
      ? h('button', { id: 'invite-people', class: 'add', onclick: () => inviteDialog(group) }, '+ Invite people')
      : h('button', { id: 'add-people', class: 'add', onclick: () => addPeopleDialog(group) }, '+ Add people')));
}

/** The server only sends this list to the group's creator. */
function removedList(group) {
  if (!group.shared || !group.removed.length) return false;
  return h('ul', { class: 'removed', 'aria-label': 'Removed people' }, group.removed.map((person) => h('li', {},
    h('span', {}, `Removed: ${person.name}`),
    h('button', {
      id: `allow-${person.id}`, class: 'quiet',
      onclick: () => attempt(async () => {
        await cloud.run('allow_back', { p_group: group.serverId, p_user: person.id });
        say(`${person.name} can rejoin with the invite link.`);
      }),
    }, 'Let back in'))));
}

/* ---------- painting a weekly schedule ---------- */

let painting = null;
let pointer = '';
window.addEventListener('pointerup', () => { if (painting !== null) { painting = null; commit(); } });

function paintGrid(person) {
  const shown = person.sample && person.id === state.meId ? { busy: [], study: [] } : person.weekly;
  const sets = { busy: new Set(shown.busy), study: new Set(shown.study) };
  const kind = (slot) => (sets.study.has(slot) ? 'study' : sets.busy.has(slot) ? 'busy' : '');

  const apply = (cell, slot, value) => {
    if (person.id === state.meId) claimMe();
    delete person.sample;
    sets.busy.delete(slot);
    sets.study.delete(slot);
    if (value !== 'erase') sets[value].add(slot);
    person.weekly = { busy: [...sets.busy], study: [...sets.study] };
    cell.className = `cell paint ${kind(slot)}${slot % 2 === 0 ? ' on-hour' : ''}`;
    cell.setAttribute('aria-label', `${cell.dataset.when}: ${kind(slot) || 'free'}`);
  };
  const next = (slot) => (kind(slot) === ui.brush ? 'erase' : ui.brush);

  const order = [1, 2, 3, 4, 5, 6, 0]; // Monday first
  const names = order.map((d) => weekday.format(new Date(2026, 1, 1 + d))); // Feb 1, 2026 is a Sunday
  const grid = h('div', { class: 'week', role: 'group', 'aria-label': 'Weekly schedule' }, h('span'), names.map((n) => h('span', { class: 'day-head' }, n)));
  for (let half = 16; half < 48; half++) {
    grid.append(h('span', { class: 'hour' }, half % 2 ? '' : timeFormat.format(new Date(2026, 0, 1, half / 2)).replace(':00', '')));
    order.forEach((day, i) => {
      const slot = day * 48 + half;
      const when = `${names[i]} ${timeFormat.format(new Date(2026, 0, 1, 0, half * 30))}`;
      const cell = h('button', {
        id: `paint-${slot}`,
        class: `cell paint ${kind(slot)}${half % 2 === 0 ? ' on-hour' : ''}`,
        'data-when': when,
        'aria-label': `${when}: ${kind(slot) || 'free'}`,
        onpointerdown: (e) => {
          pointer = e.pointerType;
          if (e.pointerType !== 'mouse' || e.button !== 0) return; // touch paints on tap so swiping can scroll
          e.preventDefault();
          painting = next(slot);
          apply(cell, slot, painting);
        },
        onpointerenter: (e) => { if (painting !== null && e.pointerType === 'mouse') apply(cell, slot, painting); },
        onclick: (e) => {
          if (pointer === 'mouse' && e.detail > 0) return; // already handled on pointerdown
          apply(cell, slot, next(slot));
          commit();
        },
      });
      grid.append(cell);
    });
  }

  const brush = (value, text) => h('button', {
    id: `brush-${value}`, 'aria-pressed': String(ui.brush === value), onclick: () => { ui.brush = value; render(); },
  }, h('i', { class: value }), text);

  return [
    h('div', { class: 'segmented', role: 'group', 'aria-label': 'Paint with' }, brush('busy', 'Class or work'), brush('study', 'Study time'), brush('erase', 'Erase')),
    grid,
  ];
}

/* ---------- my calendar ---------- */

function feedList(person) {
  const entries = Object.entries(person.feeds).filter(([key]) => key !== 'google'); // Google has its own card
  return entries.length > 0 && h('ul', { class: 'feeds' }, entries.map(([key, feed], i) => h('li', {},
    h('div', {}, h('strong', {}, feed.label),
      h('span', {}, `${feed.busy.length} busy, ${feed.study.length} study · through ${shortDate.format(feed.to)}`)),
    h('button', {
      id: `feed-${i}`, class: 'quiet', onclick: () => undoable(`Removed ${feed.label}.`, () => { delete person.feeds[key]; }),
    }, 'Remove'))));
}

async function importFiles(input) {
  const results = [];
  const from = addDays(today(), -7).getTime();
  const to = addDays(today(), IMPORT_DAYS).getTime();
  for (const file of input.files) {
    try {
      const data = parseICS(await file.text(), { from, to, studyWords: state.settings.studyWords });
      if (!data.busy.length && !data.study.length) {
        results.push(`${file.name}: no timed events in the next 8 weeks, so nothing was added.`);
        continue;
      }
      claimMe();
      me().feeds[`file:${file.name}`] = { label: file.name, from, to, busy: data.busy, study: data.study };
      results.push(`Added ${file.name}: ${data.busy.length} busy and ${data.study.length} study blocks.`);
    } catch (error) {
      results.push(`${file.name}: ${error.message}`);
    }
  }
  ui.code = '';
  ui.message = { text: results.join(' ') };
  commit();
}

async function connectGoogle() {
  const findStudy = document.getElementById('find-study').checked;
  try {
    const feed = await syncGoogle({
      clientId: GOOGLE_CLIENT_ID,
      findStudy,
      studyWords: state.settings.studyWords,
      from: addDays(today(), -1).getTime(),
      to: addDays(today(), IMPORT_DAYS).getTime(),
    });
    claimMe();
    me().feeds.google = { ...feed, findStudy, syncedAt: Date.now() };
    ui.message = { text: 'Google Calendar connected.' };
    commit();
  } catch (error) {
    say(error.message);
  }
}

function shareSection() {
  const person = me();
  return h('section', { class: 'card' },
    h('h2', {}, 'Share your times'),
    h('p', {}, 'Make a code, paste it in your group chat, and friends add it to their Overlap. It holds the next 4 weeks of busy and study times. No event names, but anyone with the code can see when you’re busy.'),
    h('form', {
      class: 'row',
      onsubmit: (e) => {
        e.preventDefault();
        const name = e.target.elements.shareName.value.trim();
        if (person.sample) return say('This is still the example schedule. Add your own calendar or paint your week first.');
        if (!name) return say('Enter your name so friends know whose times these are.');
        person.shareName = name;
        try {
          ui.code = makeShareCode({ ...person, name }, Date.now());
          ui.message = null;
          commit();
        } catch (error) {
          say(error.message);
        }
      },
    },
    h('label', { class: 'field grow' }, h('span', {}, 'Your name'), h('input', { id: 'share-name', name: 'shareName', maxlength: '30', value: person.shareName || '' })),
    h('button', { id: 'make-code', class: 'primary' }, 'Make my code')),
    ui.code && [
      h('textarea', { id: 'code', readonly: true, rows: '4', 'aria-label': 'Your share code', value: ui.code, onfocus: (e) => e.target.select() }),
      h('button', { id: 'copy-code', onclick: () => copy(ui.code, 'Code copied.') }, 'Copy code'),
    ]);
}

function googleCard() {
  const feed = me().feeds.google;
  const ready = !PREVIEW && GOOGLE_CLIENT_ID;
  const count = (number, word) => `${number} ${word} ${number === 1 ? 'block' : 'blocks'}`;
  return h('section', { class: `card${feed ? ' complete' : ''}`, id: 'google-card' },
    h('h2', {}, 'Google Calendar', feed && h('span', { class: 'status' }, '✓ Connected')),
    feed && [
      h('p', {}, 'Done. Your Google Calendar times are in Overlap.'),
      h('p', { class: 'hint' },
        feed.syncedAt && `Last synced ${dateFormat.format(feed.syncedAt)}, ${timeFormat.format(feed.syncedAt)}. `,
        `${count(feed.busy.length, 'busy')} and ${count(feed.study.length, 'study')} through ${shortDate.format(feed.to - 1)}. Sync again after your calendar changes.`),
      feed.to < Date.now() && h('p', { class: 'notice' }, 'These times have run out. Sync again.'),
    ],
    ready ? [
      h('label', { class: 'check' }, h('input', { id: 'find-study', type: 'checkbox', checked: feed?.findStudy }),
        'Also find study sessions. This lets Overlap read event names to spot your study words, then drop them.'),
      h('div', { class: 'row' },
        h('button', { id: 'google', class: feed ? '' : 'primary', onclick: connectGoogle }, feed ? 'Sync again' : 'Connect Google Calendar'),
        feed && h('button', {
          id: 'google-disconnect', class: 'quiet',
          onclick: () => undoable('Disconnected Google Calendar and removed its times.', () => { delete me().feeds.google; }),
        }, 'Disconnect')),
    ] : h('p', { class: 'hint' }, PREVIEW
      ? 'Sign-in is turned off in this preview. It works in your own hosted copy once you add a Google client ID (see the README).'
      : 'To turn on sign-in, add your Google client ID to src/config.js (see the README).'));
}

/** Signing in is only needed for shared groups, so this card only exists when they are on. */
function sharedCard() {
  if (!SHARED) return false;
  const { user } = session;
  return h('section', { class: `card${user ? ' complete' : ''}`, id: 'shared-card' },
    h('h2', {}, 'Shared groups', user && h('span', { class: 'status' }, '✓ Signed in')),
    ui.invite && !user && h('p', { class: 'notice' }, 'You have an invite. Sign in to join the group.'),
    user ? [
      h('p', {}, `Done. Signed in as ${user.email}. You can create shared groups and join them with invite links.`),
      h('label', { class: 'field' }, h('span', {}, 'Name your friends see'),
        h('input', {
          id: 'display-name', maxlength: '30', value: me().shareName || cloud.displayName(),
          onchange: (e) => { me().shareName = e.target.value.trim(); commit(); },
        })),
      h('button', { id: 'sign-out', class: 'quiet', onclick: () => attempt(() => cloud.signOut()) }, 'Sign out'),
    ] : [
      h('p', {}, 'Sign in to make groups your friends join with a link. Members see your name and when you’re busy or studying, never event names.'),
      session.status === 'error'
        ? h('p', { class: 'error' }, 'Shared groups could not load. Refresh the page to try again.')
        : h('div', { id: 'google-signin', class: 'google-button' }),
    ]);
}

function meView() {
  return [
    h('header', { class: 'top' }, h('h1', {}, 'My calendar'),
      h('p', {}, 'Overlap keeps the times you’re busy or studying. It never saves event names.')),
    me().sample && h('p', { class: 'notice' }, 'Your groups are using an example schedule for you. Anything you add below replaces it.'),
    sharedCard(),
    googleCard(),
    h('section', { class: 'card' },
      h('h2', {}, 'Import a calendar file'),
      h('p', {}, 'Works with Google Calendar, Apple Calendar and the Canvas calendar feed.'),
      h('label', { class: 'file' }, h('span', {}, 'Choose .ics files'),
        h('input', { id: 'ics-file', type: 'file', accept: '.ics,text/calendar', multiple: true, onchange: (e) => importFiles(e.target) })),
      h('details', {}, h('summary', {}, 'Where to get the file'),
        h('dl', {},
          h('dt', {}, 'Google Calendar (computer)'), h('dd', {}, 'Settings, then Import & export, then Export. Unzip the download first.'),
          h('dt', {}, 'Apple Calendar (Mac)'), h('dd', {}, 'Select a calendar, then File, Export, Export.'),
          h('dt', {}, 'Canvas'), h('dd', {}, 'Calendar, then Calendar Feed. Open the link to download the file.'),
          h('dt', {}, 'iPhone only'), h('dd', {}, 'There’s no export button, so paint your week below.'))),
      feedList(me())),
    h('section', { class: 'card' },
      h('h2', {}, 'Paint a typical week'),
      h('p', {}, 'Tap or drag to mark times that repeat every week. These add to anything you import.'),
      paintGrid(me())),
    shareSection(),
    h('section', { class: 'card' },
      h('h2', {}, 'Study words'),
      h('p', {}, 'An imported event counts as study time if its name has one of these. Changes apply the next time you import.'),
      h('input', {
        id: 'study-words', 'aria-label': 'Study words, separated by commas', value: state.settings.studyWords,
        onchange: (e) => { state.settings.studyWords = e.target.value; commit(); },
      })),
    ui.confirmErase
      ? h('div', { class: 'row' }, h('span', {}, `Erase every group, person and calendar in this browser?${session.user ? ' You will be signed out. Shared groups stay online.' : ''}`),
        h('button', {
          id: 'erase-yes', class: 'danger',
          onclick: () => attempt(async () => {
            if (session.user) await cloud.signOut();
            state = emptyState();
            Object.assign(ui, { view: 'group', code: '', confirmErase: false, message: null });
            commit();
          }),
        }, 'Erase everything'),
        h('button', { id: 'erase-no', class: 'quiet', onclick: () => { ui.confirmErase = false; render(); } }, 'Keep it'))
      : h('button', { id: 'erase', class: 'danger quiet', onclick: () => { ui.confirmErase = true; render(); } }, 'Erase all data'),
  ];
}

function personView(person) {
  if (session.people[person.id]) {
    const feed = person.feeds.code;
    return [
      h('header', { class: 'top' },
        h('button', { id: 'back', class: 'quiet', onclick: () => { ui.view = 'group'; render(); } }, '‹ Back to group'),
        h('h1', {}, person.name)),
      h('section', { class: 'card' },
        h('p', {}, feed ? `Shared through ${dateFormat.format(feed.to - 1)}. It updates when ${person.name} opens Overlap.` : `${person.name} hasn’t added a calendar yet.`)),
    ];
  }
  const fromCode = Boolean(person.feeds.code);
  return [
    h('header', { class: 'top' },
      h('button', { id: 'back', class: 'quiet', onclick: () => { ui.view = 'group'; render(); } }, '‹ Back to group'),
      h('h1', {}, person.name)),
    fromCode
      ? h('section', { class: 'card' },
        h('p', {}, `Added with a share code. Good through ${dateFormat.format(person.feeds.code.to - 1)}.`),
        h('p', { class: 'hint' }, 'When their schedule changes, ask for a new code and paste it with “Add people”. It replaces this one.'))
      : h('section', { class: 'card' },
        h('h2', {}, `Paint ${person.name}’s week`),
        h('p', {}, 'Mark the times they told you about. An empty week counts as no calendar, not as free.'),
        paintGrid(person)),
    h('button', {
      id: 'delete-person', class: 'danger quiet',
      onclick: () => undoable(`Removed ${person.name}.`, () => {
        delete state.people[person.id];
        for (const g of state.groups) g.memberIds = g.memberIds.filter((id) => id !== person.id);
        ui.view = 'group';
      }),
    }, `Remove ${person.name} from all groups`),
  ];
}

/* ---------- dialogs ---------- */

function openDialog(title, body, submitText, onSubmit) {
  const error = h('p', { class: 'error', role: 'alert' });
  const submit = h('button', { id: 'dialog-submit', class: 'primary' }, submitText);
  const dialog = h('dialog', { 'aria-label': title },
    h('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        submit.disabled = true; // no double clicks while the server answers
        try {
          await onSubmit(e.target);
          dialog.close();
          commit();
        } catch (failure) {
          error.textContent = failure.message;
          submit.disabled = false;
        }
      },
    },
    h('h2', {}, title), body, error,
    h('div', { class: 'row end' },
      h('button', { id: 'dialog-cancel', type: 'button', class: 'quiet', onclick: () => dialog.close() }, 'Cancel'),
      submit)));
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
}

function confirmDialog(title, text, submitText, action) {
  openDialog(title, h('p', {}, text), submitText, action);
}

function inviteDialog(group) {
  const link = `${location.origin}${location.pathname}#join=${group.invite}`;
  openDialog(`Invite people to ${group.name}`, [
    h('p', {}, 'Send this link to your friends. They sign in with Google and join. Anyone who has the link can join, so share it only with people you want to see your times.'),
    ['localhost', '127.0.0.1', '[::1]', '[::]'].includes(location.hostname)
      && h('p', { class: 'notice' }, 'This link points at your own computer, so friends can’t open it. Open your published site and copy the link there.'),
    h('input', { id: 'invite-link', readonly: true, 'aria-label': 'Invite link', value: link, onfocus: (e) => e.target.select() }),
  ], 'Copy link', () => { copy(link, 'Invite link copied.'); });
}

/* ---------- invite links ---------- */

function readInviteLink() {
  const match = location.hash.match(/^#join=([0-9a-f-]{36})$/i);
  if (!match) return false;
  setInvite(match[1]);
  history.replaceState(null, '', location.pathname + location.search);
  return true;
}

/** Remembered for the tab, so a reload during sign-in does not lose the invite. */
function setInvite(token) {
  ui.invite = token;
  try {
    if (token) sessionStorage.setItem(INVITE_KEY, token);
    else sessionStorage.removeItem(INVITE_KEY);
  } catch { /* private windows may refuse; the invite still works until a reload */ }
}

async function offerJoin() {
  const token = ui.invite;
  if (!token || !session.user) return;
  setInvite(null);
  const info = await cloud.peek(token);
  if (!info) return say('That invite link no longer works. The group may have been deleted.');
  if (info.status === 'removed') return say('You were removed from this group, so the link will not let you back in.');
  if (info.status === 'member') return openGroup(`s_${info.id}`);
  openDialog(`Join ${info.name}?`, [
    h('p', {}, `${info.admin} runs this group. Everyone in it will see your name and when you’re busy or studying for the next 8 weeks. They never see event names.`),
    h('label', { class: 'field' }, h('span', {}, 'Name your friends see'), h('input', { name: 'myName', maxlength: '30', value: cloud.displayName() })),
  ], 'Join group', async (form) => {
    me().shareName = form.elements.myName.value.trim();
    state.activeGroupId = `s_${info.id}`;
    Object.assign(ui, { view: 'group', cell: null });
    await cloud.run('join_group', { p_invite: token, p_my_name: cloud.displayName() });
  });
}

function peopleChoices(ids) {
  return ids.length > 0 && h('fieldset', {}, h('legend', {}, 'People'),
    ids.map((id) => h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'person', value: id }), avatar(state.people[id]), state.people[id].name)));
}

const checked = (form) => [...form.querySelectorAll('input[name=person]:checked')].map((el) => el.value);

function newGroupDialog() {
  const kind = (value, text, on) => h('label', { class: 'check' }, h('input', { type: 'radio', name: 'kind', value, checked: on }), text);
  openDialog('New group', [
    h('label', { class: 'field' }, h('span', {}, 'Group name'), h('input', { name: 'groupName', maxlength: '40', autocomplete: 'off' })),
    session.user && h('fieldset', {}, h('legend', {}, 'Who fills it in?'),
      kind('shared', 'Shared: friends join with a link', true),
      kind('private', 'Only on this device: you add people', false)),
    SHARED && !session.user && h('p', { class: 'hint' }, 'To make a group friends can join with a link, sign in under My calendar first.'),
    h('div', { class: 'private-only' }, peopleChoices(Object.keys(state.people).filter((id) => id !== state.meId))),
  ], 'Create group', async (form) => {
    const name = form.elements.groupName.value.trim();
    if (!name) throw new Error('Give the group a name.');
    if (form.elements.kind?.value === 'shared') {
      const id = await cloud.run('create_group', { p_name: name, p_my_name: cloud.displayName() });
      state.activeGroupId = `s_${id}`;
      Object.assign(ui, { view: 'group', cell: null });
      ui.message = { text: 'Group created. Use “Invite people” to get its link.' };
      return;
    }
    const group = { id: newId('g'), name, memberIds: [state.meId, ...checked(form)] };
    state.groups.push(group);
    Object.assign(state, { activeGroupId: group.id });
    Object.assign(ui, { view: 'group', cell: null });
  });
}

function addPeopleDialog(group) {
  const others = Object.keys(state.people).filter((id) => !group.memberIds.includes(id));
  openDialog(`Add people to ${group.name}`, [
    peopleChoices(others),
    h('label', { class: 'field' }, h('span', {}, 'Paste a friend’s share code'), h('textarea', { name: 'code', rows: '3', placeholder: 'OVL1:…' })),
    h('label', { class: 'field' }, h('span', {}, 'Or add someone by name and fill in their week'), h('input', { name: 'newName', maxlength: '30', autocomplete: 'off' })),
  ], 'Add', (form) => {
    const ids = checked(form);
    const code = form.elements.code.value.trim();
    const newName = form.elements.newName.value.trim();
    let friend = null;
    if (code) {
      friend = readShareCode(code); // throws before anything changes
      if (friend.id === state.meId) throw new Error('That’s your own code. Paste a friend’s.');
    }
    if (!ids.length && !friend && !newName) throw new Error('Pick a person, paste a code or type a name.');
    if (friend) {
      const person = state.people[friend.id] || emptyPerson(friend.id, friend.name);
      Object.assign(person, { name: friend.name, feeds: { code: friend.feed }, weekly: { busy: [], study: [] } });
      delete person.sample;
      state.people[person.id] = person;
      ids.push(person.id);
      ui.message = { text: `Added ${friend.name}’s times.` };
    }
    if (newName) {
      const person = emptyPerson(newId('p'), newName);
      state.people[person.id] = person;
      ids.push(person.id);
      Object.assign(ui, { view: 'person', personId: person.id });
    }
    group.memberIds = [...new Set([...group.memberIds, ...ids])];
  });
}

/* ---------- page ---------- */

function removeSamples() {
  undoable('Removed the example people and groups.', () => {
    claimMe();
    for (const [id, person] of Object.entries(state.people)) if (person.sample) delete state.people[id];
    for (const group of state.groups) group.memberIds = group.memberIds.filter((id) => state.people[id]);
    state.groups = state.groups.filter((g) => !g.sample || g.memberIds.length > 1);
    for (const group of state.groups) delete group.sample;
    state.activeGroupId = null;
    Object.assign(ui, { view: 'group', cell: null });
  });
}

function render() {
  const focused = document.activeElement?.id;
  const group = activeGroup();
  const person = personOf(ui.personId);
  if (ui.view === 'person' && !person) ui.view = 'group';
  const hasSamples = Object.values(state.people).some((p) => p.sample && p.id !== state.meId);

  const content = ui.view === 'me' ? meView()
    : ui.view === 'person' ? personView(person)
      : group ? groupView(group)
        : [h('div', { class: 'welcome' }, h('h1', {}, 'Make your first group'),
          h('p', {}, 'Create a group like you would a group chat, then add your calendar and your friends’ codes.'),
          h('button', { id: 'first-group', class: 'primary', onclick: newGroupDialog }, 'New group'))];

  document.getElementById('app').replaceChildren(
    h('div', { class: `shell ${ui.mode}` },
      rail(),
      h('main', {},
        hasSamples && h('div', { class: 'sample' },
          h('span', {}, 'Example people and schedules.'),
          h('button', { id: 'remove-samples', onclick: removeSamples }, 'Remove examples')),
        content),
      ui.message && h('div', { class: 'message', role: 'status' },
        h('span', {}, ui.message.text),
        ui.message.undo && h('button', { id: 'undo', onclick: ui.message.undo }, 'Undo'),
        h('button', { id: 'dismiss', 'aria-label': 'Dismiss', onclick: () => { ui.message = null; render(); } }, '×'))));

  if (focused) document.getElementById(focused)?.focus({ preventScroll: true });
  ui.stale = false;
  fadeMessage();

  const slot = document.getElementById('google-signin');
  if (slot) signInButton(slot, GOOGLE_CLIENT_ID, (error) => say(error.message)).catch((error) => say(error.message));
}

/** Messages clear themselves so they don't sit on top of the calendar. */
let shown = null;
let fadeTimer;
function fadeMessage() {
  const message = ui.message;
  if (message === shown) return;
  shown = message;
  clearTimeout(fadeTimer);
  if (!message || message.stay) return;
  fadeTimer = setTimeout(() => {
    if (ui.message !== message) return;
    ui.message = null;
    document.querySelector('.message')?.remove(); // no re-render, so nothing jumps mid-tap
  }, 7000);
}

/* ---------- start ---------- */

readInviteLink();
if (!ui.invite) {
  try { ui.invite = sessionStorage.getItem(INVITE_KEY); } catch { /* no storage */ }
}
if (ui.invite && SHARED) ui.view = 'me';
if (ui.invite && !SHARED) {
  setInvite(null);
  ui.message = { text: 'This copy of Overlap doesn’t have shared groups turned on yet.', stay: true };
}
window.addEventListener('hashchange', () => {
  if (!SHARED || !readInviteLink()) return;
  if (session.user) attempt(offerJoin);
  else { ui.view = 'me'; render(); }
});

render();
cloud?.start();
