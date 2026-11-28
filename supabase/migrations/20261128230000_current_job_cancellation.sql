create or replace function public.remove_cancelled_roster_stop()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  cancelled_address text := regexp_replace(lower(new.address), '[^a-z0-9]', '', 'g');
begin
  if new.technician_id is null or coalesce(cancelled_address, '') = '' then
    return new;
  end if;

  -- A location shared by another active job must stay in the queue.
  if exists (
    select 1 from public.jobs j
    where j.id <> new.id and j.technician_id = new.technician_id
      and j.status in ('ASSIGNED', 'ACCEPTED', 'ON_THE_WAY', 'ON_SITE', 'IN_PROGRESS')
      and regexp_replace(lower(j.address), '[^a-z0-9]', '', 'g') = cancelled_address
  ) then
    return new;
  end if;

  update public.daily_roster r
  set handoff_stops = array(
    select address from unnest(r.handoff_stops) with ordinality as stop(address, position)
    where regexp_replace(lower(address), '[^a-z0-9]', '', 'g') is distinct from cancelled_address
    order by position
  )
  where r.technician_id = new.technician_id
    and r.work_date = (now() at time zone 'America/New_York')::date
    and exists (
      select 1 from unnest(r.handoff_stops) as stop(address)
      where regexp_replace(lower(address), '[^a-z0-9]', '', 'g') = cancelled_address
    );
  return new;
end;
$$;

create trigger remove_cancelled_roster_stop
after update of status on public.jobs
for each row
when (new.status = 'CANCELLED' and old.status is distinct from new.status)
execute function public.remove_cancelled_roster_stop();
