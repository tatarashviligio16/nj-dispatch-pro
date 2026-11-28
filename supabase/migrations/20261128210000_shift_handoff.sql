begin;

alter table public.jobs add column if not exists handoff_at timestamptz;

create or replace function public.import_shift_handoff(job_data jsonb, assigned_technician uuid, handoff_status text)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  job_id uuid;
begin
  if not public.dispatch_member() then
    raise exception 'Dispatch access required' using errcode = '42501';
  end if;
  if assigned_technician is null or handoff_status is null or
     handoff_status not in ('ASSIGNED','ACCEPTED','ON_THE_WAY','IN_PROGRESS') then
    raise exception 'Select the previous technician and status';
  end if;
  insert into public.jobs (
    company_id, external_job_id, job_type, address, raw_message, customer_name,
    customer_phone, apartment, car_model, quoted_price, dispatch_notes, duplicate_review, handoff_at
  ) values (
    (job_data->>'company_id')::uuid, btrim(job_data->>'external_job_id'),
    btrim(job_data->>'job_type'), btrim(job_data->>'address'), job_data->>'raw_message',
    job_data->>'customer_name', job_data->>'customer_phone', job_data->>'apartment',
    job_data->>'car_model', job_data->>'quoted_price', job_data->>'dispatch_notes',
    'CLEAR', statement_timestamp()
  ) returning id into job_id;

  update public.jobs set status='ASSIGNED', technician_id=assigned_technician where id=job_id;
  if handoff_status <> 'ASSIGNED' then
    update public.jobs set status='ACCEPTED' where id=job_id;
  end if;
  if handoff_status = 'ON_THE_WAY' then
    update public.jobs set status='ON_THE_WAY' where id=job_id;
  elsif handoff_status = 'IN_PROGRESS' then
    update public.jobs set status='IN_PROGRESS' where id=job_id;
  end if;
  return job_id;
end;
$$;

revoke execute on function public.import_shift_handoff(jsonb, uuid, text) from public, anon;
grant execute on function public.import_shift_handoff(jsonb, uuid, text) to authenticated;

commit;
