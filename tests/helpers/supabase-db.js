// A real Postgres (PGlite, running inside Node) loaded with supabase/schema.sql,
// plus just enough of Supabase's setup (roles, auth.uid) to run it.

import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const SUPABASE_BASICS = `
  create role anon;
  create role authenticated;
  create schema auth;
  create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql stable
    as $f$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $f$;
  grant usage on schema auth, public to anon, authenticated;
  grant execute on function auth.uid() to anon, authenticated;
  -- Start as wide open as an older Supabase project, so the schema has to close things itself.
  alter default privileges in schema public grant all on tables to anon, authenticated;
  alter default privileges in schema public grant execute on functions to anon, authenticated;
`;

export async function createDatabase() {
  const db = new PGlite();
  await db.exec(SUPABASE_BASICS);
  const schema = await readFile(new URL('../../supabase/schema.sql', import.meta.url), 'utf8');
  await db.exec(schema);
  await db.exec(schema); // running the file twice must be harmless

  let queue = Promise.resolve(); // one "connection", so requests take turns

  /** Run SQL the way Supabase would for this user (null = not signed in). */
  function as(userId, sql, params = []) {
    const run = async () => {
      await db.query("select set_config('request.jwt.claim.sub', $1, false)", [userId || '']);
      await db.exec(`set role ${userId ? 'authenticated' : 'anon'}`);
      try {
        return (await db.query(sql, params)).rows;
      } finally {
        await db.exec('reset role');
      }
    };
    const result = queue.then(run);
    queue = result.catch(() => {});
    return result;
  }

  /** Call one of the app's functions with named arguments, like supabase.rpc does. */
  async function rpc(userId, fn, args = {}) {
    if (!/^[a-z_]+$/.test(fn) || Object.keys(args).some((k) => !/^[a-z_]+$/.test(k))) throw new Error('bad name');
    const names = Object.keys(args);
    const list = names.map((name, i) => `${name} => $${i + 1}`).join(', ');
    const rows = await as(userId, `select public.${fn}(${list}) as result`, names.map((n) => args[n]));
    return rows[0].result;
  }

  const addUser = (id) => db.query('insert into auth.users (id) values ($1) on conflict do nothing', [id]);

  return { db, as, rpc, addUser };
}
