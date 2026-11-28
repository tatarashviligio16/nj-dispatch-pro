import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';

const require = createRequire(import.meta.url);
const { PGlite } = require(process.env.PGLITE_MODULE || '@electric-sql/pglite');
const db = new PGlite();
try {
  await db.exec(`
    create role anon;
    create role authenticated;
    create schema auth;
    grant usage on schema auth to public;
    create function auth.jwt() returns jsonb language sql stable as
      $$ select current_setting('request.jwt.claims', true)::jsonb $$;
    create table public.companies (id text primary key, name text);
    create table public.technicians (
      id text primary key, name text, active boolean, skills text[]
    );
    create table public.daily_roster (
      technician_id text, work_date date, start_time time, status text,
      primary key (technician_id, work_date)
    );
    create table public.jobs (
      id text primary key, company_id text not null, external_job_id text not null,
      job_type text, car_model text, status text default 'NEW',
      technician_id text, duplicate_review text, assigned_at timestamptz, completed_at timestamptz
    );
    insert into public.companies values ('company', 'Test');
    insert into public.technicians values
      ('ben', 'Ben', true, array['Car Key Made', 'Car Lockout']),
      ('yuval', 'Yuval', true, array['Car Lockout']);
    insert into public.daily_roster
      select id, (now() at time zone 'America/New_York')::date, null, 'WORKING'
      from public.technicians;
    alter table public.jobs enable row level security;
    create policy preexisting_broad_policy on public.jobs for all using (true);
  `);
  const migration = await readFile(new URL(
    '../supabase/migrations/20261128000000_dispatch_completion.sql', import.meta.url), 'utf8');
  await db.exec(migration);

  await db.exec("set role anon");
  await assert.rejects(db.query('select * from public.jobs'), /permission denied/);
  await db.exec(`set role authenticated;
    set request.jwt.claims = '{"user_metadata":{"dispatch_role":"admin"}}'`);
  assert.equal((await db.query('select * from public.jobs')).rows.length, 0);
  await assert.rejects(db.exec(`insert into public.jobs (id, company_id, external_job_id)
    values ('blocked','company','blocked')`), /row-level security/);

  await db.exec(`set request.jwt.claims = '{"app_metadata":{"dispatch_role":"dispatcher"}}';
    insert into public.jobs (id,company_id,external_job_id,job_type,car_model,duplicate_review)
      values ('id','company','abc','Car Key Made','2018 Honda Civic','CLEAR'),
      ('rekey','company','def','LOCK REKEY',null,'CLEAR'),
      ('unknown','company','xyz','Car Key Made','2017 unknown','CLEAR')`);
  await assert.rejects(db.exec(`insert into public.jobs (id,company_id,external_job_id)
    values ('new','company',' ABC ')`), /already exists/);
  const assign = (job, tech) => db.query(`update public.jobs set status = 'ASSIGNED', technician_id = $1 where id = $2`, [tech, job]);
  await assert.rejects(assign('id', 'ben'), /Office approval/);
  await assert.rejects(assign('rekey', 'yuval'), /Only Ben, Amir or Osher/);
  await assert.rejects(assign('unknown', 'ben'), /Confirm vehicle year and make/);
  await db.exec("update public.jobs set office_approved = true where id = 'id'");
  await assert.rejects(assign('id', 'yuval'), /lacks verified skills/);
  await assign('id', 'ben');
  await assert.rejects(db.exec("update public.jobs set status = 'ON_SITE' where id = 'id'"), /Record K/);
  await db.exec("update public.jobs set status = 'ACCEPTED' where id = 'id'");
  await db.exec("update public.jobs set status = 'NO_ANSWER' where id = 'id'");
  assert.equal((await db.query("select dispatch_revision from public.jobs where id='id'")).rows[0].dispatch_revision, 4);
  await assert.rejects(db.exec("delete from public.jobs"), /permission denied/);
  await db.exec(`set request.jwt.claims = '{"user_metadata":{"dispatch_role":"admin"}}'`);
  assert.equal((await db.query('select * from public.jobs')).rows.length, 0);
  await db.exec('reset role');
  const cancellations = await readFile(new URL(
    '../supabase/migrations/20261128140000_cancelled_job_reactivation.sql', import.meta.url), 'utf8');
  await db.exec(cancellations);
  await db.exec(`set role authenticated;
    set request.jwt.claims = '{"app_metadata":{"dispatch_role":"dispatcher"}}'`);
  await assert.rejects(db.exec("update public.jobs set status='CANCELLED',cancellation_reason='invalid' where id='id'"), /Select a cancellation reason/);
  await db.exec("update public.jobs set status='CANCELLED',cancellation_reason='CX_NA' where id='id'");
  await assert.rejects(assign('id', 'yuval'), /Reopen with the original technician/);
  await db.exec("update public.daily_roster set status='DAY_OFF' where technician_id='ben'");
  await assert.rejects(assign('id', 'ben'), /unavailable/);
  await db.exec("update public.jobs set status='ON_HOLD' where id='id'");
  await assert.rejects(db.exec("update public.jobs set status='NEW',technician_id=null where id='id'"), /Keep the original technician/);
  await db.exec("update public.daily_roster set status='WORKING' where technician_id='ben'");
  await assign('id', 'ben');
  const reopened = (await db.query("select status,technician_id,cancellation_reason,reopened_at,assigned_at from public.jobs where id='id'")).rows[0];
  assert.equal(reopened.status, 'ASSIGNED');
  assert.equal(reopened.technician_id, 'ben');
  assert.equal(reopened.cancellation_reason, 'CX_NA');
  assert.ok(reopened.reopened_at && reopened.assigned_at);
  const clean = new PGlite();
  try {
    await clean.exec(`create role anon;
      create role authenticated;
      create schema auth;
      grant usage on schema auth to public;
      create function auth.jwt() returns jsonb language sql stable as
        $$ select current_setting('request.jwt.claims', true)::jsonb $$`);
    await clean.exec(await readFile(new URL(
      '../supabase/migrations/20261127000000_dispatch_baseline.sql', import.meta.url), 'utf8'));
    await clean.exec(migration);
    await clean.exec(cancellations);
    await clean.exec(`insert into public.companies (name) values ('Preview Locksmith');
      set role authenticated;
      set request.jwt.claims = '{"app_metadata":{"dispatch_role":"admin"}}';
      insert into public.jobs (company_id, external_job_id, job_type, address)
        select id, 'DEMO', 'Car Lockout', '1 Main Street' from public.companies`);
    assert.deepEqual((await clean.query('select external_job_id,status from public.jobs')).rows,
      [{ external_job_id: 'DEMO', status: 'NEW' }]);
    await clean.exec('reset role');
    await clean.exec(await readFile(new URL(
      '../supabase/migrations/20261128150000_office_designated_technician.sql', import.meta.url), 'utf8'));
    await clean.exec(`set role authenticated;
      insert into public.technicians (name) values ('Named by Office'), ('Other');
      insert into public.daily_roster (technician_id,work_date,status)
        select id, (now() at time zone 'America/New_York')::date, 'WORKING' from public.technicians;
      insert into public.jobs (company_id,external_job_id,job_type,address,car_model,duplicate_review,office_approved,office_technician_id)
        select c.id, 'OFFICE', 'Car key made', '1 Main Street', '2021 Acura', 'CLEAR', true, t.id
        from public.companies c cross join public.technicians t where t.name='Named by Office';`);
    const assignNamed = name => clean.query(`update public.jobs set status='ASSIGNED',
      technician_id=(select id from public.technicians where name=$1) where external_job_id='OFFICE'`, [name]);
    await assert.rejects(assignNamed('Other'), /Assign the technician named by Office/);
    await clean.exec("update public.daily_roster set status='DAY_OFF'");
    await assert.rejects(assignNamed('Named by Office'), /Technician is unavailable/);
    await clean.exec("update public.daily_roster set status='WORKING'");
    await assignNamed('Named by Office');
    assert.equal((await clean.query("select status from public.jobs where external_job_id='OFFICE'")).rows[0].status,'ASSIGNED');
    await clean.exec('reset role');
    await clean.exec(await readFile(new URL(
      '../supabase/migrations/20261128160000_dispatch_area_preferences.sql', import.meta.url), 'utf8'));
    await clean.exec(`set role authenticated;
      update public.jobs set dispatch_area='NEWARK_SOUTH' where external_job_id='DEMO';
      update public.jobs set duplicate_review='CLEAR', status='ASSIGNED',
        technician_id=(select id from public.technicians where name='Other') where external_job_id='DEMO';`);
    assert.equal((await clean.query("select status from public.jobs where external_job_id='DEMO'")).rows[0].status,'ASSIGNED');
    await clean.exec('reset role');
    await clean.exec(await readFile(new URL(
      '../supabase/migrations/20261128170000_ooa_cancellation.sql', import.meta.url), 'utf8'));
    await clean.exec(`set role authenticated;
      update public.jobs set status='CANCELLED', cancellation_reason='OOA' where external_job_id='DEMO';`);
    assert.deepEqual((await clean.query("select status,cancellation_reason from public.jobs where external_job_id='DEMO'")).rows,
      [{ status: 'CANCELLED', cancellation_reason: 'OOA' }]);
    await clean.exec('reset role');
    await clean.exec(await readFile(new URL(
      '../supabase/migrations/20261128180000_house_lockout_eligibility.sql', import.meta.url), 'utf8'));
    await clean.exec(`set role authenticated;
      insert into public.jobs (company_id,external_job_id,job_type,address,duplicate_review)
        select id, 'HOUSE-TEST', 'House lockout', '2 Main Street', 'CLEAR' from public.companies;
      update public.jobs set status='ASSIGNED',
        technician_id=(select id from public.technicians where name='Other') where external_job_id='HOUSE-TEST';`);
    assert.equal((await clean.query("select status from public.jobs where external_job_id='HOUSE-TEST'")).rows[0].status, 'ASSIGNED');
    await clean.exec('reset role');
    await clean.exec(await readFile(new URL(
      '../supabase/migrations/20261128190000_ignition_key_green_technicians.sql', import.meta.url), 'utf8'));
    await clean.exec(`set role authenticated;
      insert into public.technicians(name) values ('Ben');
      insert into public.daily_roster(technician_id,work_date,status)
        select id, (now() at time zone 'America/New_York')::date, 'WORKING' from public.technicians where name='Ben';
      update public.technicians set skills=array['Car Key Made'] where name='Other';
      insert into public.jobs(company_id,external_job_id,job_type,address,car_model,duplicate_review)
        select id, 'IGN-TEST', 'Car Ignition key', '3 Main Street','2017 Honda','CLEAR' from public.companies;`);
    const assignIgnition = name => clean.query(`update public.jobs set status='ASSIGNED',
      technician_id=(select id from public.technicians where name=$1) where external_job_id='IGN-TEST'`, [name]);
    await assert.rejects(assignIgnition('Other'), /Car ignition keys are assigned to Green Techs/);
    await assignIgnition('Ben');
    await clean.exec('reset role');
    await clean.exec(await readFile(new URL(
      '../supabase/migrations/20261128200000_track_dispatch_location_events.sql', import.meta.url), 'utf8'));
    await clean.exec(`set role authenticated;
      update public.jobs set status='ACCEPTED' where external_job_id='IGN-TEST';
      update public.jobs set status='ON_THE_WAY' where external_job_id='IGN-TEST';`);
    const locationEvent = (await clean.query("select location_event_at from public.jobs where external_job_id='IGN-TEST'")).rows[0].location_event_at;
    assert.ok(locationEvent);
    await clean.exec("update public.jobs set location_event_at=null where external_job_id='IGN-TEST'");
    assert.deepEqual((await clean.query("select location_event_at from public.jobs where external_job_id='IGN-TEST'")).rows[0].location_event_at, locationEvent);
  } finally {
    await clean.close();
  }
  console.log('Passed PostgreSQL migration, RLS, eligibility, duplicate intake, K and revision checks.');
} finally {
  await db.close();
}
