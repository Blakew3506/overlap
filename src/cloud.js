// Shared groups: Google sign-in plus a Supabase database. Nothing here runs until
// src/cloud-config.js is filled in. The rules about who may do what are enforced by
// the database (supabase/schema.sql), not by this file.

import { SUPABASE_URL, SUPABASE_KEY } from './cloud-config.js';
import { loadGoogleScript, loadScript } from './google.js';
import { readShareCode } from './share.js';
import { emptyPerson } from './store.js';

export const cloudConfigured = Boolean(SUPABASE_URL && SUPABASE_KEY);

let client = null;

/** Load the library and return whoever is already signed in (or null). */
export async function startCloud(onUserChange) {
  await loadScript('vendor/supabase.js', () => window.supabase?.createClient, 'Could not load shared groups.');
  client = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
  const { data } = await client.auth.getSession();
  client.auth.onAuthStateChange((event, session) => {
    // Supabase asks that no other calls be made from inside this callback.
    if (event === 'SIGNED_IN' || event === 'SIGNED_OUT') setTimeout(() => onUserChange(session?.user || null), 0);
  });
  return data.session?.user || null;
}

const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');

let prepared = null;

async function prepare(clientId, onError) {
  await loadGoogleScript();
  // Google puts the hashed nonce in its token; Supabase checks it against the raw one.
  const nonce = hex(crypto.getRandomValues(new Uint8Array(32)));
  const hashed = hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(nonce)));
  window.google.accounts.id.initialize({
    client_id: clientId,
    nonce: hashed,
    callback: async (response) => {
      const { error } = await client.auth.signInWithIdToken({ provider: 'google', token: response.credential, nonce });
      if (error) onError(new Error(`Sign-in did not work: ${error.message}`));
    },
  });
}

/** Draw Google's own "Sign in with Google" button inside an element that is on the page. */
export async function signInButton(element, clientId, onError) {
  prepared ||= prepare(clientId, onError);
  try {
    await prepared;
  } catch (error) {
    prepared = null;
    throw error;
  }
  if (element.isConnected) {
    window.google.accounts.id.renderButton(element, { type: 'standard', theme: 'outline', size: 'large', text: 'signin_with', width: 240 });
  }
}

export async function signOut() {
  prepared = null; // a new nonce for the next sign-in
  window.google?.accounts?.id?.disableAutoSelect();
  await client.auth.signOut();
}

/** Run one of the database functions. Errors come back as readable messages. */
export async function call(name, args) {
  const { data, error } = await client.rpc(name, args);
  if (!error) return data;
  if (error.code === 'P0001') throw new Error(error.message); // a message our own function raised
  throw new Error(`The group server had a problem: ${error.message}`);
}

export function firstName(user) {
  const info = user?.user_metadata || {};
  return (info.given_name || (info.full_name || info.name || '').split(' ')[0] || 'Friend').slice(0, 30);
}

function sharedPerson(id, member) {
  const person = emptyPerson(id, member.name);
  if (member.schedule) {
    try { person.feeds.code = readShareCode(member.schedule).feed; } catch { /* unreadable: show as no calendar */ }
  }
  return person;
}

/**
 * Turn the database rows into the same shape the screens use for local groups.
 * The signed-in person keeps their local id (meId) so they still show as "You".
 */
export function fromServer(rows, userId, meId) {
  const people = {};
  let mine = null; // my own published times, for a device that has no calendar of its own
  const idFor = (uid) => (uid === userId ? meId : `u_${uid}`);
  const groups = rows.map((row) => {
    for (const member of row.members) {
      if (member.id === userId) mine = sharedPerson(meId, member);
      else people[idFor(member.id)] = sharedPerson(idFor(member.id), member);
    }
    return {
      id: `s_${row.id}`,
      serverId: row.id,
      shared: true,
      name: row.name,
      invite: row.invite,
      adminId: idFor(row.owner_id),
      isAdmin: row.owner_id === userId,
      memberIds: row.members.map((m) => idFor(m.id)),
      removed: row.removed,
    };
  });
  return { groups, people, mine };
}
