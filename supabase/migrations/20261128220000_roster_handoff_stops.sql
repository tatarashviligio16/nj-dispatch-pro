alter table public.daily_roster
  add column if not exists handoff_stops text[] not null default '{}';
