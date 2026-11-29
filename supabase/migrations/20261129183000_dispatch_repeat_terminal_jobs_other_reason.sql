CREATE OR REPLACE FUNCTION public.dispatch_job_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  assigning boolean;
  reopening boolean := false;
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
        and j.status not in ('COMPLETED','CANCELLED','DUPLICATE')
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
    if old.status::text in ('COMPLETED', 'DUPLICATE') then
      raise exception 'Closed jobs are read only';
    end if;
    new.reopened_at := old.reopened_at;
    new.cancelled_at := old.cancelled_at;
    if old.status::text = 'CANCELLED' then
      if old.technician_id is distinct from new.technician_id or
         (old.technician_id is null and new.status::text <> 'NEW') or
         (old.technician_id is not null and new.status::text not in ('ASSIGNED', 'ON_HOLD')) then
        raise exception 'Reopen with the original technician';
      end if;
      reopening := true;
      new.reopened_at := statement_timestamp();
      new.cancellation_reason := old.cancellation_reason;
    elsif old.status::text = 'ON_HOLD' and old.reopened_at is not null and old.technician_id is not null then
      if old.technician_id is distinct from new.technician_id or
         new.status::text not in ('ON_HOLD','ASSIGNED','CANCELLED') then
        raise exception 'Keep the original technician for the reopened job';
      end if;
      reopening := new.status::text = 'ASSIGNED';
    end if;
    new.dispatch_revision := old.dispatch_revision + 1;
    assigning := new.status::text = 'ASSIGNED' and
      (old.status is distinct from new.status or old.technician_id is distinct from new.technician_id);
    if assigning and not reopening and old.status::text <> 'NEW' then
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

  if new.office_technician_id is not null and
     (not new.office_approved or kind not in ('CAR_KEY','COMMERCIAL')) then
    raise exception 'A named technician requires Office approval for a car key or commercial job';
  end if;

  if new.status::text in ('ASSIGNED','ACCEPTED','ON_THE_WAY','ON_SITE','IN_PROGRESS','COMPLETED') then
    if new.office_technician_id is not null and new.technician_id is distinct from new.office_technician_id then
      raise exception 'Assign the technician named by Office';
    end if;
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

  if reopening and assigning then
    new.assigned_at := statement_timestamp();
  end if;

  if assigning and kind = 'CAR_KEY' and new.job_type ~* '\mignition\M' and
     new.office_technician_id is null and not exists (
       select 1 from public.technicians t where t.id = new.technician_id
         and lower(btrim(t.name)) in ('ben','osher','liron','ofek','israel')
     ) then
    raise exception 'Car ignition keys are assigned to Green Techs unless Office names a technician';
  end if;

  if assigning and not exists (
    select 1 from public.technicians t join public.daily_roster r on r.technician_id = t.id
    where t.id = new.technician_id and t.active and r.work_date = local_now::date
      and r.status::text = 'WORKING'
      and (r.start_time is null or r.start_time::time <= local_now::time)
      and (kind in ('REKEY','CAR_LOCKOUT','HOUSE_LOCKOUT') or new.office_technician_id = t.id or
        (kind <> '' and lower(btrim(t.name)) in ('ben','osher','liron','ofek','israel')) or exists (
        select 1 from jsonb_array_elements_text(coalesce(nullif(to_jsonb(t.skills), 'null'::jsonb), '[]'::jsonb)) skill
        where public.dispatch_job_kind(skill) = kind
      ))
  ) then
    raise exception 'Technician is unavailable or lacks verified skills';
  end if;
  if new.status::text = 'SCHEDULED' and new.scheduled_at is null then
    raise exception 'Enter a scheduled time';
  end if;
  if new.status::text = 'CANCELLED' then
    if new.cancellation_reason is null or new.cancellation_reason not in ('CX_NA', 'NO_HELP_NEEDED', 'OTHER_COMPANY', 'OOA', 'OTHER') then
      raise exception 'Select a cancellation reason';
    end if;
    if old.technician_id is distinct from new.technician_id then
      raise exception 'Preserve the original technician on cancellation';
    end if;
    new.cancelled_at := statement_timestamp();
  end if;
  return new;
end;
$function$
;
create unique index dispatch_open_company_reference on public.jobs(company_id, lower(btrim(external_job_id))) where status not in ('COMPLETED','CANCELLED','DUPLICATE');
