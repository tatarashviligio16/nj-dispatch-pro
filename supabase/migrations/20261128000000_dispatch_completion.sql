begin;

alter table public.jobs
  add column if not exists dispatch_revision integer not null default 0,
  add column if not exists office_approved boolean not null default false,
  add column if not exists ownership_verified boolean not null default false,
  add column if not exists remaining_minutes integer check (remaining_minutes between 0 and 720),
  add column if not exists dispatch_area text check (dispatch_area in ('NEWARK','NEWARK_NORTH','SOUTH','OTHER')),
  add column if not exists quoted_price text,
  add column if not exists dispatch_notes text,
  add column if not exists scheduled_at timestamptz,
  add column if not exists cancellation_reason text,
  add column if not exists company_notified_at timestamptz;

alter table public.daily_roster
  add column if not exists current_location text,
  add column if not exists location_updated_at timestamptz,
  add column if not exists wake_called_at timestamptz,
  add column if not exists call_again_at timestamptz;

alter table public.technicians
  add column if not exists whatsapp_phone text check (whatsapp_phone ~ '^[1-9][0-9]{7,14}$');

-- Preserve duplicate history while serializing new intake from the same company.
create index if not exists dispatch_job_company_reference
  on public.jobs (company_id, lower(btrim(external_job_id::text)));

create or replace function public.dispatch_job_kind(service text)
returns text language sql immutable set search_path = '' as $$
  with service_name(value) as (select regexp_replace(lower(coalesce(service,'')), '[^a-z0-9]+', ' ', 'g'))
  select case
    when value ~ 'garage' then 'GARAGE'
    when value ~ 'commercial' then 'COMMERCIAL'
    when value ~ 'rekey|re key' then 'REKEY'
    when value ~ 'lock[[:space:]]*out' and value ~ 'car|auto|vehicle' then 'CAR_LOCKOUT'
    when value ~ 'lock[[:space:]]*out' and value ~ 'house|home|residential|apartment' then 'HOUSE_LOCKOUT'
    when value ~ 'lock change' and value ~ 'car|auto|vehicle' then 'CAR_LOCK_CHANGE'
    when value ~ '\m(car|auto|vehicle)\M.*\mkey|\mkey\M.*\mmade' then 'CAR_KEY'
    else upper(replace(btrim(value), ' ', '_'))
  end from service_name;
$$;

create or replace function public.dispatch_job_guard()
returns trigger language plpgsql set search_path = '' as $$
declare
  assigning boolean;
  kind text := public.dispatch_job_kind(new.job_type::text);
  vehicle text := coalesce(new.car_model::text, '');
  model_year integer := substring(vehicle from '\m((?:19|20)[0-9]{2})\M')::integer;
  local_now timestamp := statement_timestamp() at time zone 'America/New_York';
begin
  if tg_op = 'INSERT' then
    perform pg_advisory_xact_lock(hashtextextended(
      new.company_id::text || ':' || lower(btrim(new.external_job_id::text)), 0));
    if exists (
      select 1 from public.jobs j where j.company_id = new.company_id
        and lower(btrim(j.external_job_id::text)) = lower(btrim(new.external_job_id::text))
    ) then
      raise exception 'This originating company job ID already exists.' using errcode = '23505';
    end if;
    assigning := new.status::text = 'ASSIGNED';
    if new.status::text not in ('NEW', 'ON_HOLD') then
      raise exception 'New jobs must start as NEW or ON_HOLD';
    end if;
    new.dispatch_revision := 0;
  else
    if old.company_id is distinct from new.company_id or
       old.external_job_id is distinct from new.external_job_id then
      raise exception 'Company and reference are immutable';
    end if;
    if old.status::text in ('COMPLETED', 'CANCELLED', 'DUPLICATE') then
      raise exception 'Closed jobs are read only';
    end if;
    new.dispatch_revision := old.dispatch_revision + 1;
    assigning := new.status::text = 'ASSIGNED' and
      (old.status is distinct from new.status or old.technician_id is distinct from new.technician_id);
    if assigning and old.status::text <> 'NEW' then
      raise exception 'Return job to NEW before assigning';
    end if;
    if new.status::text in ('ACCEPTED','ON_THE_WAY','ON_SITE','IN_PROGRESS','COMPLETED') then
      if old.status::text not in ('ASSIGNED','ACCEPTED','ON_THE_WAY','ON_SITE','IN_PROGRESS') then
        raise exception 'Assign technician first';
      end if;
      if old.status::text = 'ASSIGNED' and new.status::text <> 'ACCEPTED' then
        raise exception 'Record K before advancing the job';
      end if;
      if old.technician_id is distinct from new.technician_id then
        raise exception 'Return job to NEW before changing technician';
      end if;
    end if;
  end if;

  if new.status::text in ('ASSIGNED','ACCEPTED','ON_THE_WAY','ON_SITE','IN_PROGRESS','COMPLETED') then
    if new.technician_id is null or new.duplicate_review::text is distinct from 'CLEAR' then
      raise exception 'Review duplicates and assign a technician';
    end if;
    if upper(new.external_job_id::text) = 'QM36S' and not new.ownership_verified then
      raise exception 'Verify ownership first';
    end if;
    if kind = 'GARAGE' or (kind = 'COMMERCIAL' and not new.office_approved) then
      raise exception 'Office routing required';
    end if;
    if kind = 'CAR_KEY' then
      if model_year <= 1995 then
        raise exception 'Refer 1995 and older vehicles to a dealer';
      end if;
      if model_year >= 2018 and not new.office_approved then
        raise exception 'Office approval required for 2018 or newer';
      end if;
      if model_year is null or (model_year < 2018 and
         regexp_replace(vehicle, '\m(unknown|none|n/a)\M', '', 'gi') !~* '[a-z]{2}') then
        raise exception 'Confirm vehicle year and make with the originating company';
      end if;
      if not new.office_approved and (
         vehicle ~* '\m(mercedes|opel|bentley|maybach|bmw|man|audi|porsche|fiat|volkswagen|vw|jaguar|smart|tesla|mini|land[[:space:]]*rover|range[[:space:]]*rover|subaru|volvo|rv)\M' or
         (model_year <= 2007 and vehicle ~* '\m(gm|gmc|chevrolet|chevy|buick|cadillac|pontiac|oldsmobile|saturn|hummer)\M') or
         (model_year between 1999 and 2004 and vehicle ~* '\m(lexus|toyota)\M') or
         (model_year <= 2009 and vehicle ~* '\mprius\M')) then
        raise exception 'Confirm vehicle key compatibility with Office';
      end if;
    end if;
    if kind = 'REKEY' and not exists (
      select 1 from public.technicians t where t.id = new.technician_id
        and lower(btrim(t.name)) in ('ben','amir','osher')
    ) then
      raise exception 'Only Ben, Amir or Osher can take rekey jobs';
    end if;
  end if;

  if assigning and not exists (
    select 1 from public.technicians t join public.daily_roster r on r.technician_id = t.id
    where t.id = new.technician_id and t.active and r.work_date = local_now::date
      and r.status::text = 'WORKING'
      and (r.start_time is null or r.start_time::time <= local_now::time)
      and (kind = 'REKEY' or exists (
        select 1 from jsonb_array_elements_text(coalesce(nullif(to_jsonb(t.skills), 'null'::jsonb), '[]'::jsonb)) skill
        where public.dispatch_job_kind(skill) = kind
      ))
  ) then
    raise exception 'Technician is unavailable or lacks verified skills';
  end if;
  if new.status::text = 'SCHEDULED' and new.scheduled_at is null then
    raise exception 'Enter a scheduled time';
  end if;
  if new.status::text = 'CANCELLED' and nullif(btrim(new.cancellation_reason), '') is null then
    raise exception 'Enter a cancellation reason';
  end if;
  return new;
end;
$$;

drop trigger if exists dispatch_job_guard on public.jobs;
create trigger dispatch_job_guard before insert or update on public.jobs
  for each row execute function public.dispatch_job_guard();

create or replace function public.dispatch_member()
returns boolean language sql stable set search_path = '' as $$
  select coalesce((auth.jwt()->'app_metadata'->>'dispatch_role') in ('dispatcher','admin'), false);
$$;

-- Restrictive policies preserve the role check even when older permissive policies exist.
do $$
declare
  table_name text;
begin
  foreach table_name in array array['jobs','technicians','daily_roster','companies'] loop
    execute format('alter table public.%I enable row level security', table_name);
    execute format('revoke all on public.%I from anon, authenticated, public', table_name);
    execute format('grant select on public.%I to authenticated', table_name);
    if table_name <> 'companies' then
      execute format('grant insert, update on public.%I to authenticated', table_name);
    end if;
    execute format('drop policy if exists dispatch_member_gate on public.%I', table_name);
    execute format('drop policy if exists dispatch_member_access on public.%I', table_name);
    execute format('create policy dispatch_member_gate on public.%I as restrictive for all to public using (public.dispatch_member()) with check (public.dispatch_member())', table_name);
    execute format('create policy dispatch_member_access on public.%I for all to authenticated using (public.dispatch_member()) with check (public.dispatch_member())', table_name);
  end loop;
end;
$$;

commit;
