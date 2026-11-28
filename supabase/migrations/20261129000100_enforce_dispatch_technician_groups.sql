create or replace function public.dispatch_job_kind(service text)
returns text language sql immutable set search_path = '' as $$
  with service_name(value) as (
    select regexp_replace(lower(coalesce(service, '')), '[^a-z0-9]+', ' ', 'g')
  )
  select case
    when value ~ 'garage' then 'GARAGE'
    when value ~ 'commercial' then 'COMMERCIAL'
    when value ~ 'rekey|re key' then 'REKEY'
    when value ~ 'lock[[:space:]]*out' and value ~ 'car|auto|vehicle' then 'CAR_LOCKOUT'
    when value ~ 'lock[[:space:]]*out' then 'HOUSE_LOCKOUT'
    when value ~ 'lock change' and value ~ 'car|auto|vehicle' then 'CAR_LOCK_CHANGE'
    when value ~ '\m(car|auto|vehicle)\M.*\mkey|\mkeys?\M.*\m(car|auto|vehicle|made)\M' then 'CAR_KEY'
    else upper(replace(btrim(value), ' ', '_'))
  end from service_name;
$$;

create function public.dispatch_assignment_group_guard()
returns trigger language plpgsql set search_path = '' as $$
declare
  allowed_names text[];
begin
  if new.job_type ~* 'lock[[:space:]-]*out' then
    allowed_names := array['antony','amir','yuval','benson','efi','john','aviv'];
  elsif public.dispatch_job_kind(new.job_type::text) = 'CAR_KEY' then
    allowed_names := array['ben','osher','liron','ofek','israel'];
  else
    return new;
  end if;

  if not exists (
    select 1 from public.technicians t
    where t.id = new.technician_id and lower(btrim(t.name)) = any(allowed_names)
  ) then
    raise exception 'Choose a technician from the required group for this service';
  end if;
  return new;
end;
$$;

create trigger dispatch_assignment_group_guard
before update on public.jobs
for each row when (
  new.status = 'ASSIGNED' and
  (old.status is distinct from new.status or old.technician_id is distinct from new.technician_id)
)
execute function public.dispatch_assignment_group_guard();
