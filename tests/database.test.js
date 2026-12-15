// Checks who is allowed to do what, against a real Postgres running the real schema.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from './helpers/supabase-db.js';

const ADMIN = '00000000-0000-4000-8000-000000000001';
const MAYA = '00000000-0000-4000-8000-000000000002';
const SAM = '00000000-0000-4000-8000-000000000003';

async function setup() {
  const t = await createDatabase();
  for (const id of [ADMIN, MAYA, SAM]) await t.addUser(id);
  const groupId = await t.rpc(ADMIN, 'create_group', { p_name: 'Study crew', p_my_name: 'Blake' });
  const invite = (await t.rpc(ADMIN, 'my_groups'))[0].invite;
  await t.rpc(MAYA, 'join_group', { p_invite: invite, p_my_name: 'Maya' });
  return { ...t, groupId, invite };
}

const names = (group) => group.members.map((m) => m.name);

test('members see the group; outsiders see nothing', async () => {
  const t = await setup();
  assert.deepEqual(names((await t.rpc(MAYA, 'my_groups'))[0]), ['Blake', 'Maya']);
  assert.deepEqual(await t.rpc(SAM, 'my_groups'), []);
});

test('only the creator can rename, delete, remove people or lift a ban', async () => {
  const t = await setup();
  const only = /Only the person who created this group/;
  for (const other of [MAYA, SAM]) {
    await assert.rejects(t.rpc(other, 'rename_group', { p_group: t.groupId, p_name: 'Mine now' }), only);
    await assert.rejects(t.rpc(other, 'delete_group', { p_group: t.groupId }), only);
    await assert.rejects(t.rpc(other, 'remove_member', { p_group: t.groupId, p_user: ADMIN }), only);
    await assert.rejects(t.rpc(other, 'allow_back', { p_group: t.groupId, p_user: SAM }), only);
  }
  const [group] = await t.rpc(ADMIN, 'my_groups');
  assert.equal(group.name, 'Study crew');
  assert.equal(group.members.length, 2);
});

test('the creator can rename, and everyone sees the new name', async () => {
  const t = await setup();
  await t.rpc(ADMIN, 'rename_group', { p_group: t.groupId, p_name: '  Finals crew  ' });
  assert.equal((await t.rpc(MAYA, 'my_groups'))[0].name, 'Finals crew');
  await assert.rejects(t.rpc(ADMIN, 'rename_group', { p_group: t.groupId, p_name: '   ' }), /check constraint/);
});

test('a removed person cannot rejoin until the creator lets them', async () => {
  const t = await setup();
  await t.rpc(ADMIN, 'remove_member', { p_group: t.groupId, p_user: MAYA });
  assert.deepEqual(await t.rpc(MAYA, 'my_groups'), []);
  assert.deepEqual((await t.rpc(ADMIN, 'my_groups'))[0].removed, [{ id: MAYA, name: 'Maya' }]);
  await assert.rejects(t.rpc(MAYA, 'join_group', { p_invite: t.invite, p_my_name: 'Maya' }), /You were removed/);
  // Trying to "leave" must not erase the ban.
  await t.rpc(MAYA, 'leave_group', { p_group: t.groupId });
  await assert.rejects(t.rpc(MAYA, 'join_group', { p_invite: t.invite, p_my_name: 'Maya' }), /You were removed/);
  assert.equal((await t.rpc(MAYA, 'peek_invite', { p_invite: t.invite })).status, 'removed');

  await t.rpc(ADMIN, 'allow_back', { p_group: t.groupId, p_user: MAYA });
  await t.rpc(MAYA, 'join_group', { p_invite: t.invite, p_my_name: 'Maya' });
  assert.equal((await t.rpc(MAYA, 'my_groups')).length, 1);
});

test('only the creator is told who was removed', async () => {
  const t = await setup();
  await t.rpc(SAM, 'join_group', { p_invite: t.invite, p_my_name: 'Sam' });
  await t.rpc(ADMIN, 'remove_member', { p_group: t.groupId, p_user: MAYA });
  assert.deepEqual((await t.rpc(SAM, 'my_groups'))[0].removed, []);
});

test('the creator cannot leave or remove themselves; members can leave and come back', async () => {
  const t = await setup();
  await assert.rejects(t.rpc(ADMIN, 'leave_group', { p_group: t.groupId }), /Delete it instead/);
  await assert.rejects(t.rpc(ADMIN, 'remove_member', { p_group: t.groupId, p_user: ADMIN }), /Delete it instead/);
  await t.rpc(MAYA, 'leave_group', { p_group: t.groupId });
  assert.deepEqual(await t.rpc(MAYA, 'my_groups'), []);
  await t.rpc(MAYA, 'join_group', { p_invite: t.invite, p_my_name: 'Maya' });
  assert.equal((await t.rpc(MAYA, 'my_groups')).length, 1);
});

test('deleting a group removes it for everyone and kills the invite link', async () => {
  const t = await setup();
  await t.rpc(ADMIN, 'delete_group', { p_group: t.groupId });
  assert.deepEqual(await t.rpc(MAYA, 'my_groups'), []);
  assert.equal(await t.rpc(SAM, 'peek_invite', { p_invite: t.invite }), null);
  await assert.rejects(t.rpc(SAM, 'join_group', { p_invite: t.invite, p_my_name: 'Sam' }), /no longer works/);
});

test('times are published to the group and forgotten once you are in no group', async () => {
  const t = await setup();
  const scheduleOf = async () => (await t.db.query('select schedule from public.profiles where id = $1', [MAYA])).rows[0].schedule;
  await t.rpc(MAYA, 'save_profile', { p_name: 'Maya R', p_schedule: 'OVL1:abc' });
  assert.equal((await t.rpc(ADMIN, 'my_groups'))[0].members[1].schedule, 'OVL1:abc');
  await t.rpc(MAYA, 'save_profile', { p_name: 'Maya R', p_schedule: null }); // another device with no calendar
  assert.equal(await scheduleOf(), 'OVL1:abc');
  await t.rpc(MAYA, 'save_profile', { p_name: 'Maya R', p_schedule: '' });
  assert.equal(await scheduleOf(), null);
  await t.rpc(MAYA, 'save_profile', { p_name: 'Maya R', p_schedule: 'OVL1:abc' });
  await t.rpc(MAYA, 'leave_group', { p_group: t.groupId });
  assert.equal(await scheduleOf(), null);
});

test('the browser cannot touch tables or helpers directly', async () => {
  const t = await setup();
  for (const user of [MAYA, null]) {
    for (const sql of [
      'select * from public.profiles',
      'select * from public.groups',
      `update public.groups set owner_id = '${MAYA}'`,
      'delete from public.members',
      `select public.forget_if_alone('${ADMIN}')`,
    ]) await assert.rejects(t.as(user, sql), /permission denied/, sql);
  }
});

test('signed-out visitors cannot call anything', async () => {
  const t = await setup();
  await assert.rejects(t.rpc(null, 'my_groups'), /permission denied/);
  await assert.rejects(t.rpc(null, 'join_group', { p_invite: t.invite, p_my_name: 'x' }), /permission denied/);
});
