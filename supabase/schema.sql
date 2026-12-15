-- Overlap shared groups.
-- In Supabase: SQL Editor, New query, paste this whole file, Run.
--
-- The browser cannot read or write any table directly. It can only call the
-- functions at the bottom, and each one checks who is signed in. That is what
-- makes "only the creator can remove people" real and not just a hidden button.

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 30),
  schedule text check (char_length(schedule) <= 20000),
  updated_at timestamptz not null default now()
);

create table if not exists public.groups (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 40),
  owner_id uuid not null references auth.users (id) on delete cascade,
  invite uuid not null unique default gen_random_uuid(),
  created_at timestamptz not null default now()
);

-- A row with removed = true is a ban: that account cannot rejoin.
create table if not exists public.members (
  group_id uuid not null references public.groups (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  removed boolean not null default false,
  joined_at timestamptz not null default clock_timestamp(),
  primary key (group_id, user_id)
);
create index if not exists members_user on public.members (user_id);

alter table public.profiles enable row level security;
alter table public.groups enable row level security;
alter table public.members enable row level security;
revoke all on public.profiles, public.groups, public.members from public, anon, authenticated;

-- ---------- internal helpers (the browser cannot call these) ----------

create or replace function public.signed_in() returns uuid
language plpgsql stable set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in first.'; end if;
  return auth.uid();
end $$;

create or replace function public.require_admin(p_group uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.groups g where g.id = p_group and g.owner_id = public.signed_in()) then
    raise exception 'Only the person who created this group can do that.';
  end if;
end $$;

-- Stop keeping someone's times once they are in no group.
create or replace function public.forget_if_alone(p_user uuid) returns void
language sql security definer set search_path = '' as $$
  update public.profiles p set schedule = null
  where p.id = p_user
    and not exists (select 1 from public.members m where m.user_id = p_user and not m.removed);
$$;

-- ---------- what the app can call ----------

-- p_schedule: a share code to publish, '' to clear it, or null to leave it alone.
create or replace function public.save_profile(p_name text, p_schedule text) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := public.signed_in();
begin
  insert into public.profiles as p (id, name, schedule)
  values (me, trim(p_name), nullif(p_schedule, ''))
  on conflict (id) do update set
    name = excluded.name,
    schedule = case when p_schedule is null then p.schedule else excluded.schedule end,
    updated_at = now();
end $$;

create or replace function public.create_group(p_name text, p_my_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := public.signed_in();
  new_id uuid;
begin
  if (select count(*) from public.groups g where g.owner_id = me) >= 30 then
    raise exception 'You already have 30 groups. Delete one first.';
  end if;
  insert into public.profiles (id, name) values (me, trim(p_my_name)) on conflict (id) do nothing;
  insert into public.groups (name, owner_id) values (trim(p_name), me) returning id into new_id;
  insert into public.members (group_id, user_id) values (new_id, me);
  return new_id;
end $$;

-- What an invite link points to, shown before someone agrees to join.
create or replace function public.peek_invite(p_invite uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := public.signed_in();
  found jsonb;
begin
  select jsonb_build_object(
    'id', g.id,
    'name', g.name,
    'admin', p.name,
    'status', case when m.user_id is null then 'new' when m.removed then 'removed' else 'member' end
  ) into found
  from public.groups g
  join public.profiles p on p.id = g.owner_id
  left join public.members m on m.group_id = g.id and m.user_id = me
  where g.invite = p_invite;
  return found;
end $$;

create or replace function public.join_group(p_invite uuid, p_my_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := public.signed_in();
  target uuid;
  was_removed boolean;
begin
  select g.id into target from public.groups g where g.invite = p_invite;
  if target is null then
    raise exception 'That invite link no longer works. The group may have been deleted.';
  end if;
  select m.removed into was_removed from public.members m where m.group_id = target and m.user_id = me;
  if was_removed then
    raise exception 'You were removed from this group, so the link will not let you back in.';
  end if;
  if was_removed is null then
    if (select count(*) from public.members m where m.group_id = target and not m.removed) >= 30 then
      raise exception 'That group is full (30 people).';
    end if;
    insert into public.profiles (id, name) values (me, trim(p_my_name)) on conflict (id) do nothing;
    insert into public.members (group_id, user_id) values (target, me);
  end if;
  return target;
end $$;

-- Every group I am in, with its members. Only the admin sees who was removed.
create or replace function public.my_groups() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me uuid := public.signed_in();
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', g.id,
      'name', g.name,
      'invite', g.invite,
      'owner_id', g.owner_id,
      'members', (
        select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'schedule', p.schedule) order by m.joined_at)
        from public.members m join public.profiles p on p.id = m.user_id
        where m.group_id = g.id and not m.removed),
      'removed', case when g.owner_id = me then coalesce((
        select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name) order by p.name)
        from public.members m join public.profiles p on p.id = m.user_id
        where m.group_id = g.id and m.removed), '[]'::jsonb) else '[]'::jsonb end
    ) order by g.created_at)
    from public.groups g
    where exists (select 1 from public.members x where x.group_id = g.id and x.user_id = me and not x.removed)
  ), '[]'::jsonb);
end $$;

create or replace function public.rename_group(p_group uuid, p_name text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.require_admin(p_group);
  update public.groups set name = trim(p_name) where id = p_group;
end $$;

create or replace function public.delete_group(p_group uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare was uuid[];
begin
  perform public.require_admin(p_group);
  select array_agg(m.user_id) into was from public.members m where m.group_id = p_group;
  delete from public.groups g where g.id = p_group;
  perform public.forget_if_alone(u) from unnest(was) as u;
end $$;

create or replace function public.remove_member(p_group uuid, p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.require_admin(p_group);
  if p_user = auth.uid() then
    raise exception 'You created this group. Delete it instead of removing yourself.';
  end if;
  update public.members m set removed = true where m.group_id = p_group and m.user_id = p_user;
  perform public.forget_if_alone(p_user);
end $$;

-- Lift a ban. The person can then use the invite link again.
create or replace function public.allow_back(p_group uuid, p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.require_admin(p_group);
  delete from public.members m where m.group_id = p_group and m.user_id = p_user and m.removed;
end $$;

create or replace function public.leave_group(p_group uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := public.signed_in();
begin
  if exists (select 1 from public.groups g where g.id = p_group and g.owner_id = me) then
    raise exception 'You created this group. Delete it instead.';
  end if;
  -- "not removed" matters: a banned person must not be able to delete their own ban.
  delete from public.members m where m.group_id = p_group and m.user_id = me and not m.removed;
  perform public.forget_if_alone(me);
end $$;

-- ---------- who may run what ----------

revoke all on function
  public.signed_in(), public.require_admin(uuid), public.forget_if_alone(uuid),
  public.save_profile(text, text), public.create_group(text, text), public.peek_invite(uuid),
  public.join_group(uuid, text), public.my_groups(), public.rename_group(uuid, text),
  public.delete_group(uuid), public.remove_member(uuid, uuid), public.allow_back(uuid, uuid),
  public.leave_group(uuid)
from public, anon, authenticated;

grant execute on function
  public.save_profile(text, text), public.create_group(text, text), public.peek_invite(uuid),
  public.join_group(uuid, text), public.my_groups(), public.rename_group(uuid, text),
  public.delete_group(uuid), public.remove_member(uuid, uuid), public.allow_back(uuid, uuid),
  public.leave_group(uuid)
to authenticated;
