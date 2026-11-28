begin;

alter table public.jobs add column if not exists location_event_at timestamptz;

create or replace function public.dispatch_job_location_event()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.location_event_at := null;
  elsif new.status::text in ('ON_THE_WAY', 'ON_SITE', 'IN_PROGRESS') and
        old.status is distinct from new.status then
    new.location_event_at := statement_timestamp();
  else
    new.location_event_at := old.location_event_at;
  end if;
  return new;
end;
$$;

drop trigger if exists dispatch_job_location_event on public.jobs;
create trigger dispatch_job_location_event before insert or update on public.jobs
  for each row execute function public.dispatch_job_location_event();

commit;
