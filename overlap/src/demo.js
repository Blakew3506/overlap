// Made-up people so the app has something to show on first open.

import { emptyPerson, emptyState, newId } from './store.js';

const DAYS = { Su: 0, Mo: 1, Tu: 2, We: 3, Th: 4, Fr: 5, Sa: 6 };

// slots('MoWe', 14, 16) -> half-hour slot numbers for 2-4 PM on Monday and Wednesday
function slots(days, from, to) {
  return days.match(/../g).flatMap((d) =>
    Array.from({ length: (to - from) * 2 }, (_, i) => DAYS[d] * 48 + from * 2 + i));
}

const WEEKS = {
  you: {
    busy: [...slots('MoWeFr', 9, 10), ...slots('MoWeFr', 11, 12), ...slots('TuTh', 12.5, 14),
      ...slots('Th', 18, 20), ...slots('Sa', 10, 12)],
    study: [...slots('MoWe', 14, 16), ...slots('Tu', 15, 17), ...slots('Su', 16, 19)],
  },
  Maya: {
    busy: [...slots('MoWeFr', 10, 11), ...slots('MoWeFr', 13, 14), ...slots('TuTh', 9.5, 11),
      ...slots('TuTh', 14, 15), ...slots('Fr', 17, 20), ...slots('Sa', 12, 16)],
    study: [...slots('Mo', 14, 16), ...slots('Tu', 15, 17), ...slots('Th', 19, 21), ...slots('Su', 17, 19)],
  },
  Jordan: {
    busy: [...slots('MoWeFr', 8, 12), ...slots('TuTh', 11, 14), ...slots('MoTuTh', 17, 21)],
    study: [...slots('We', 14, 16), ...slots('Su', 18, 20)],
  },
  Sam: {
    busy: [...slots('MoWe', 16, 18), ...slots('TuTh', 8, 9.5), ...slots('TuTh', 17, 19), ...slots('Fr', 12, 15)],
    study: [...slots('Mo', 19, 21), ...slots('We', 14, 16), ...slots('Su', 17, 19)],
  },
  Priya: {
    busy: [...slots('MoWeFr', 12, 15), ...slots('TuTh', 10, 12.5), ...slots('Sa', 9, 13)],
    study: [...slots('Tu', 19, 21), ...slots('Th', 16, 18)],
  },
};

export function demoState() {
  const state = emptyState();
  const me = state.people[state.meId];
  me.weekly = structuredClone(WEEKS.you);
  me.sample = true;

  const ids = { you: me.id };
  for (const name of ['Maya', 'Jordan', 'Sam', 'Priya']) {
    const person = { ...emptyPerson(newId('p'), name), weekly: structuredClone(WEEKS[name]), sample: true };
    state.people[person.id] = person;
    ids[name] = person.id;
  }
  const group = (name, members) => ({ id: newId('g'), name, sample: true, memberIds: members.map((m) => ids[m]) });
  state.groups = [
    group('CS 2341 study crew', ['you', 'Maya', 'Sam']),
    group('Roommates', ['you', 'Jordan', 'Priya']),
    group('Weekend people', ['you', 'Maya', 'Jordan', 'Sam', 'Priya']),
  ];
  state.activeGroupId = state.groups[0].id;
  return state;
}
