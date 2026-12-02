create or replace function public.dispatch_assignment_group_guard()
returns trigger language plpgsql set search_path = '' as $$
declare
  allowed_names text[];
begin
  if new.job_type ~* 'lock[[:space:]-]*out' then
    allowed_names := array['antony','amir','yuval','benson','efi','john','aviv','ahmed','ben','osher','liron','ofek','israel'];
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
