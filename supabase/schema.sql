-- Syncparty: database tables for account features (phase 2).
-- The app works WITHOUT running this: rooms, sync, chat and calls use Realtime only.
-- Run this in Supabase → SQL Editor when you're ready for profiles, saved rooms and friends.

-- Profiles: one row per signed-in person.
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 24),
  created_at timestamptz not null default now()
);
alter table public.profiles enable row level security;
create policy "profiles are readable by signed-in users" on public.profiles for select to authenticated using (true);
create policy "you can create your profile" on public.profiles for insert to authenticated with check (id = auth.uid());
create policy "you can edit your profile" on public.profiles for update to authenticated using (id = auth.uid());

-- Rooms that an account owns (saved or scheduled watch nights).
create table if not exists public.rooms (
  code text primary key check (code ~ '^[A-Z0-9]{10}$'),
  owner uuid not null references auth.users (id) on delete cascade,
  title text check (char_length(title) <= 80),
  scheduled_for timestamptz,
  banned_sessions text[] not null default '{}',
  created_at timestamptz not null default now()
);
alter table public.rooms enable row level security;
create policy "anyone can look up a room" on public.rooms for select using (true);
create policy "owners create rooms" on public.rooms for insert to authenticated with check (owner = auth.uid());
create policy "owners edit rooms" on public.rooms for update to authenticated using (owner = auth.uid());
create policy "owners delete rooms" on public.rooms for delete to authenticated using (owner = auth.uid());

-- Friends: a request from one person to another, accepted by the other.
create table if not exists public.friendships (
  requester uuid not null references auth.users (id) on delete cascade,
  addressee uuid not null references auth.users (id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'accepted')),
  created_at timestamptz not null default now(),
  primary key (requester, addressee),
  check (requester <> addressee)
);
alter table public.friendships enable row level security;
create policy "see your own friendships" on public.friendships for select to authenticated using (auth.uid() in (requester, addressee));
create policy "send a friend request" on public.friendships for insert to authenticated with check (requester = auth.uid());
create policy "accept a request sent to you" on public.friendships for update to authenticated using (addressee = auth.uid());
create policy "remove a friendship" on public.friendships for delete to authenticated using (auth.uid() in (requester, addressee));
