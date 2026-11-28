create or replace function public.roster_address_key(value text)
returns text
language sql
immutable
strict
set search_path = ''
as $$
  select coalesce(string_agg(
    case word
      when 'street' then 'st'
      when 'avenue' then 'ave'
      when 'drive' then 'dr'
      when 'road' then 'rd'
      when 'court' then 'ct'
      when 'boulevard' then 'blvd'
      when 'place' then 'pl'
      when 'lane' then 'ln'
      when 'terrace' then 'ter'
      when 'parkway' then 'pkwy'
      else word
    end, '' order by position), '')
  from regexp_split_to_table(lower(value), '[^a-z0-9]+')
    with ordinality as part(word, position);
$$;

create or replace function public.remove_cancelled_roster_stop()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  cancelled_address text := public.roster_address_key(new.address);
begin
  if new.technician_id is null or coalesce(cancelled_address, '') = '' then
    return new;
  end if;

  -- A location shared by another active job must stay in the queue.
  if exists (
    select 1 from public.jobs j
    where j.id <> new.id and j.technician_id = new.technician_id
      and j.status in ('ASSIGNED', 'ACCEPTED', 'ON_THE_WAY', 'ON_SITE', 'IN_PROGRESS')
      and public.roster_address_key(j.address) = cancelled_address
  ) then
    return new;
  end if;

  update public.daily_roster r
  set handoff_stops = array(
    select address from unnest(r.handoff_stops) with ordinality as stop(address, position)
    where public.roster_address_key(address) is distinct from cancelled_address
    order by position
  )
  where r.technician_id = new.technician_id
    and r.work_date = (now() at time zone 'America/New_York')::date
    and exists (
      select 1 from unnest(r.handoff_stops) as stop(address)
      where public.roster_address_key(address) = cancelled_address
    );
  return new;
end;
$$;
