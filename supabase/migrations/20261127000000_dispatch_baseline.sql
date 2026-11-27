begin;

-- Bootstrap a clean preview. Existing installations retain their tables and data.
create table if not exists public.companies (
  id uuid primary key default gen_random_uuid(),
  name text not null unique
);

create table if not exists public.technicians (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  active boolean not null default true,
  base_location text,
  skills text[] not null default '{}'
);

create table if not exists public.daily_roster (
  technician_id uuid not null references public.technicians(id),
  work_date date not null,
  status text not null check (status in ('WORKING', 'SLEEPING', 'DAY_OFF')),
  start_time time,
  start_location text,
  primary key (technician_id, work_date)
);

create table if not exists public.jobs (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  external_job_id text not null check (btrim(external_job_id) <> ''),
  job_type text not null check (btrim(job_type) <> ''),
  address text not null check (btrim(address) <> ''),
  raw_message text,
  customer_name text,
  customer_phone text,
  apartment text,
  car_model text,
  technician_id uuid references public.technicians(id),
  duplicate_review text not null default 'PENDING'
    check (duplicate_review in ('PENDING', 'CLEAR', 'DUPLICATE')),
  duplicate_of uuid references public.jobs(id) check (duplicate_of <> id),
  status text not null default 'NEW' check (status in (
    'NEW', 'ASSIGNED', 'ACCEPTED', 'ON_THE_WAY', 'ON_SITE', 'IN_PROGRESS',
    'POSTPONED', 'SCHEDULED', 'NO_ANSWER', 'ON_HOLD', 'CANCELLED', 'COMPLETED', 'DUPLICATE'
  )),
  created_at timestamptz not null default now(),
  assigned_at timestamptz,
  completed_at timestamptz
);

alter table public.jobs enable row level security;
alter table public.companies enable row level security;
alter table public.technicians enable row level security;
alter table public.daily_roster enable row level security;

commit;
