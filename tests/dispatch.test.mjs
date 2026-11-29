import test from 'node:test';
import assert from 'node:assert/strict';
import {
  blocksDispatch, confirmationDue, day, dispatchRule, duplicateCandidates, isUrgent,
  qualified, rankRoutes, reportForDay, technicianAvailable, isOutOfArea, allRoutesOutOfArea, technicianRouteOrigin, lockoutRouteCanBeRecommended, rosterAddressKey
} from '../dispatch-rules.js';
import { onRequestPost as geocode } from '../functions/api/geocode.js';
import { onRequestPost as matrix } from '../functions/api/matrix.js';
import { onRequestGet as config } from '../functions/api/config.js';

const carKey = car_model => ({ job_type: 'Car Key Made', car_model });
test('dispatch gates cover vehicle thresholds, ownership and Office-only work', () => {
  assert.equal(dispatchRule(carKey('1995 Honda Civic')).code, 'DEALER_ONLY');
  assert.equal(dispatchRule(carKey('1996 Honda Civic')), null);
  assert.equal(dispatchRule(carKey('2017 Honda Civic')), null);
  assert.equal(dispatchRule(carKey('2018 Honda Civic')).code, 'ASK_OFFICE');
  assert.equal(dispatchRule(carKey('Honda Civic')).code, 'ASK_COMPANY');
  assert.equal(dispatchRule(carKey('2017 unknown')).code, 'ASK_COMPANY');
  for (const vehicle of ['2007 Chevrolet Tahoe', '1999 Toyota Camry', '2009 Toyota Prius', '2017 Audi A4']) {
    assert.equal(dispatchRule(carKey(vehicle)).code, 'ASK_OFFICE', vehicle);
  }
  assert.equal(dispatchRule(carKey('2010 Toyota Prius')), null);
  assert.equal(blocksDispatch({ ...carKey('2018 Honda Civic'), office_approved: true }), false);
  assert.equal(blocksDispatch({ ...carKey('1995 Honda Civic'), office_approved: true }), true);
  assert.equal(dispatchRule({ job_type: 'Car Lockout' }), null);
  assert.equal(dispatchRule({ job_type: 'Commercial lockout' }).code, 'ASK_OFFICE');
  assert.equal(blocksDispatch({ job_type: 'Garage lockout', office_approved: true }), true);
  assert.equal(blocksDispatch({ external_job_id: 'qm36s', job_type: 'Car lockout' }), true);
  assert.equal(blocksDispatch({ external_job_id: 'qm36s', job_type: 'Car lockout', ownership_verified: true }), false);
});

test('rekey stays limited to Ben, Amir and Osher and skill matching normalizes service names', () => {
  for (const name of ['Ben', ' Amir ', 'Osher']) assert.ok(qualified({ name }, { job_type: 'LOCK / RE-KEY' }));
  assert.equal(qualified({ name: 'Yuval', skills: ['Lock Rekey'] }, { job_type: 'LOCK REKEY' }), false);
  assert.ok(qualified({ name: 'Yuval', skills: ['Car Lockout'] }, { job_type: 'vehicle lock-out' }));
  assert.ok(isUrgent({ job_type: 'House Lockout' }));
  assert.equal(isUrgent(carKey('2017 Honda Civic')), false);
});

test('availability and daily totals follow Eastern time', () => {
  const now = new Date('2026-11-28T02:00:00Z');
  assert.equal(day(now), '2026-11-27');
  const tech = { active: true };
  const roster = { work_date: '2026-11-27', status: 'WORKING', start_time: '21:00:00' };
  assert.ok(technicianAvailable(tech, roster, now));
  assert.ok(!technicianAvailable(tech, { ...roster, start_time: '22:00' }, now));
  assert.ok(!technicianAvailable(tech, { ...roster, status: 'DAY_OFF' }, now));
  assert.ok(!technicianAvailable(tech, { ...roster, work_date: '2026-11-28' }, now));
  const rows = [
    { created_at: '2026-11-28T02:00:00Z', completed_at: '2026-11-28T03:00:00Z', status: 'COMPLETED' },
    { created_at: '2026-11-28T06:00:00Z', status: 'CANCELLED' }
  ];
  assert.deepEqual(reportForDay(rows, '2026-11-27'),
    { received: 1, assigned: 0, completed: 1, duplicates: 0, cancelledFromIntake: 0 });
});

test('ranking takes workload, the 45-minute target and Newark preference into account', () => {
  const routes = [
    { name: 'Ben', wait: 40, eta_minutes: 6 }, { name: 'Amir', wait: 10, eta_minutes: 14 },
    { name: 'Ofek', wait: 0, eta_minutes: 25 }
  ];
  const ranked = rankRoutes(routes, { ...carKey('2017 Honda'), address: 'Main St, Newark NJ' });
  assert.deepEqual(ranked.map(x => x.name), ['Ofek', 'Amir', 'Ben']);
  assert.deepEqual(ranked.map(x => x.eta), [25, 24, 46]);
  assert.equal(rankRoutes(routes, { job_type: 'Car lockout', address: 'Newark, NJ' })[0].name, 'Amir');
});

test('duplicate review ignores distinct units and services and recognizes same-company references', () => {
  const same = { company_id: 'x', external_job_id: 'QC9', address: '1 Broad Street', job_type: 'House Lockout',
    apartment: '2', created_at: '2026-11-27T12:00:00Z', id: 'source' };
  const candidates = [
    { ...same, id: 'same-id', external_job_id: 'qc9', apartment: '3' },
    { ...same, id: 'same-address', external_job_id: 'QC8', address: '1 Broad St' },
    { ...same, id: 'different-unit', external_job_id: 'QC7', apartment: '3' },
    { ...same, id: 'different-work', external_job_id: 'QC6', job_type: 'Rekey' },
    { ...same, id: 'old', external_job_id: 'QC5', created_at: '2026-10-27T12:00:00Z' }
  ];
  assert.deepEqual(duplicateCandidates(same, candidates).map(x => x.id), ['same-id', 'same-address']);
});

test('K reminder applies only to an unconfirmed assignment', () => {
  const job = { status: 'ASSIGNED', assigned_at: '2026-11-27T12:00:00Z' };
  const at = Date.parse(job.assigned_at);
  assert.equal(confirmationDue(job, at + 299_999), false);
  assert.equal(confirmationDue(job, at + 300_000), true);
  assert.equal(confirmationDue({ ...job, status: 'ACCEPTED' }, at + 300_000), false);
});

const env = {
  SUPABASE_URL: 'https://dispatch-fixture.supabase.co',
  SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fixture',
  ORS_API_KEY: 'test'
};
const post = (body, token = 'dispatcher') => new Request('https://dispatch.invalid/api/test', {
  method: 'POST', headers: { 'Content-Type': 'application/json',
    ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body)
});

test('configuration rejects service keys and both routing endpoints require a dispatch role', async t => {
  assert.equal(config({ env: { ...env, SUPABASE_PUBLISHABLE_KEY: 'sb_secret_test' } }).status, 503);
  const mock = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ id: 'fake', user_metadata: { dispatch_role: 'dispatcher' } }));
  for (const handler of [geocode, matrix]) {
    assert.equal((await handler({ request: post({}, null), env })).status, 401);
    assert.equal((await handler({ request: post({}), env })).status, 403);
  }
  assert.equal(mock.mock.callCount(), 2);
});

test('matrix validates inputs and retains genuinely unreachable routes', async t => {
  t.mock.method(globalThis, 'fetch', async url => String(url).includes('/auth/v1/')
    ? Response.json({ id: 'valid', app_metadata: { dispatch_role: 'dispatcher' } })
    : Response.json({ durations: [[123], [null]], distances: [[1.3], [null]] }));
  assert.equal((await matrix({ request: post(null), env })).status, 400);
  assert.equal((await matrix({ request: post({ technicians: [], destination: [1, 2] }), env })).status, 400);
  const response = await matrix({ request: post({
    destination: [-74, 40], technicians: [{ id: '1', coordinates: [-74, 40] }, { id: '2', coordinates: [-75, 40] }]
  }), env });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).results, [
    { id: '1', miles: 1.3, eta_minutes: 3 }, { id: '2', miles: null, eta_minutes: null }
  ]);
});

test('geocoding distinguishes a verified address from a similar value', async t => {
  t.mock.method(globalThis, 'fetch', async url => String(url).includes('/auth/v1/')
    ? Response.json({ id: 'valid', app_metadata: { dispatch_role: 'admin' } })
    : Response.json({ result: { addressMatches: [
      { coordinates: { x: -74.17, y: 40.73 }, matchedAddress: '920 BROAD ST, NEWARK, NJ, 07102',
        addressComponents: { city: 'NEWARK', state: 'NJ', zip: '07102' } }
    ] } }));
  assert.equal((await geocode({ request: post({ address: 'x'.repeat(3000) }), env })).status, 413);
  const exact = await geocode({ request: post({ address: '920 Broad Street, Newark NJ 07102' }), env });
  assert.equal((await exact.json()).verification_status, 'VERIFIED');
  const mismatch = await geocode({ request: post({ address: '922 Broad Street, Newark NJ 07102' }), env });
  assert.equal((await mismatch.json()).verification_status, 'UNVERIFIED');
});

test('a technician city and ZIP resolves to an approximate point without enabling area matching for destinations', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async url => String(url).includes('/auth/v1/')
    ? Response.json({ id: 'valid', app_metadata: { dispatch_role: 'dispatcher' } })
    : Response.json({ 'post code': '07071', places: [
      { 'place name': 'Lyndhurst', 'state abbreviation': 'NJ', longitude: '-74.1245', latitude: '40.8094' }
    ] }));
  const response = await geocode({ request: post({ address: 'Lyndhurst 07071', allowArea: true }), env });
  const body = await response.json();
  assert.equal(body.automatic_match, false);
  assert.equal(body.area_match, true);
  assert.match(body.results[0].address, /Lyndhurst, NJ 07071/);
  assert.equal(body.results[0].coordinate_accuracy, 'ZIP_CENTER');
  const mismatch = await geocode({ request: post({ address: 'Newark 07071', allowArea: true }), env });
  assert.equal(mismatch.status, 404);
  const exactOnly = await geocode({ request: post({ address: 'Lyndhurst 07071' }), env });
  assert.notEqual((await exactOnly.json()).area_match, true);
  assert.equal(fetch.mock.calls.filter(call => String(call.arguments[0]).includes('zippopotam')).length, 2);
});

test('lockout access and regional preferences follow dispatch instructions', () => {
  const job = { job_type: 'Car lockout' };
  assert.ok(qualified({ name: 'Benson', skills: [] }, job));
  assert.ok(qualified({ name: 'Efi', skills: [] }, job));
  assert.ok(qualified({ name: 'Efi', skills: [] }, { job_type: 'House lockout' }));
  assert.equal(qualified({ name: 'Efi', skills: [] }, { job_type: 'Home lock change' }), false);
  assert.ok(qualified({ name: 'Ben', skills: [] }, carKey('2017 Honda')));
  assert.equal(qualified({ name: 'Ofek', skills: [] }, { job_type: 'Lock rekey' }), false);
  const routes = ['Osher', 'Ofek', 'Amir', 'Liron', 'Yuval', 'Efi'].map(name => ({
    name, wait: 0, eta_minutes: 15
  }));
  const north = rankRoutes(routes, { ...job, dispatch_area: 'NEWARK_NORTH' });
  assert.equal(north[0].name, 'Amir');
  assert.equal(north.find(route => ['Osher', 'Ofek', 'Liron'].includes(route.name)).name, 'Osher');
  assert.equal(rankRoutes(routes, { ...job, dispatch_area: 'NEWARK_SOUTH' })[0].name, 'Yuval');
  assert.equal(rankRoutes(routes, { ...carKey('2017 Honda'), address: 'Main St, Lyndhurst NJ 07071' })[0].name, 'Liron');
  assert.ok(['Amir', 'Ofek', 'Osher'].includes(rankRoutes(routes, {
    ...job, address: 'Main St, New York, NY 10001'
  })[0].name));
});

test('matrix double-checks an implausible local detour and never ranks an unverified ETA', async t => {
  let directionsAvailable = true;
  const mock = t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url).includes('/auth/v1/')) {
      return Response.json({ id: 'valid', app_metadata: { dispatch_role: 'dispatcher' } });
    }
    if (String(url).includes('/directions/')) {
      assert.equal(JSON.parse(options.body).units, 'm');
      return directionsAvailable
        ? Response.json({ routes: [{ summary: { distance: 18000, duration: 1260 } }] })
        : Response.json({}, { status: 503 });
    }
    return Response.json({ distances: [[87.43]], durations: [[6840]] });
  });
  const body = { destination: [-74.20980067, 40.76890825],
    technicians: [{ id: 'ben', coordinates: [-74.04050677, 40.72008097] }] };
  const corrected = await matrix({ request: post(body), env });
  const [route] = (await corrected.json()).results;
  assert.equal(route.eta_minutes, 21);
  assert.ok(Math.abs(route.miles - 11.18) < 0.01);
  directionsAvailable = false;
  const rejected = await matrix({ request: post(body), env });
  assert.deepEqual((await rejected.json()).results, [
    { id: 'ben', miles: null, eta_minutes: null, reason: 'unverified_detour' }
  ]);
  assert.equal(mock.mock.calls.filter(call => String(call.arguments[0]).includes('/directions/')).length, 2);
});

test('OOA uses driving time beyond 60 minutes and requires a complete candidate set', () => {
  assert.equal(isOutOfArea(60), false);
  assert.equal(isOutOfArea(61), true);
  assert.equal(isOutOfArea(null), false);
  assert.equal(allRoutesOutOfArea([{ eta_minutes: 61 }, { eta_minutes: 90 }], []), true);
  assert.equal(allRoutesOutOfArea([{ eta_minutes: 45, eta: 120 }], []), false);
  assert.equal(allRoutesOutOfArea([{ eta_minutes: 61 }], ['Missing route']), false);
  assert.equal(allRoutesOutOfArea([], []), false);
});

test('street-only delivery matches street, city, state and ZIP without claiming a house match', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    if (String(url).includes('/auth/v1/')) {
      return Response.json({ id: 'valid', app_metadata: { dispatch_role: 'dispatcher' } });
    }
    assert.equal(new URL(url).searchParams.get('forStorage'), 'false');
    return Response.json({ candidates: [{ address: 'Walnut St, Elizabeth, New Jersey, 07201',
      attributes: { Addr_type: 'StreetName', City: 'Elizabeth', RegionAbbr: 'NJ', Postal: '07201' },
      location: { x: -74.21055, y: 40.67242 } }] });
  });
  const matched = await geocode({ request: post({ address: 'Walnut Street , Elizabeth, NJ, 07201', allowStreet: true }), env });
  const body = await matched.json();
  assert.equal(body.street_match, true);
  assert.equal(body.automatic_match, false);
  assert.equal(body.results[0].accuracy, 'APPROXIMATE');
  const wrongCity = await geocode({ request: post({ address: 'Walnut St, Newark, NJ 07201', allowStreet: true }), env });
  assert.equal(wrongCity.status, 404);
});

test('Car Ignition key is Green Tech work even if a Yellow tech has a general key skill', () => {
  const job = { job_type: 'Car Ignition key', car_model: '2021 Acura' };
  assert.ok(qualified({ name: 'Ben', skills: [] }, job));
  assert.equal(qualified({ name: 'Efi', skills: ['Car Key Made'] }, job), false);
  assert.equal(dispatchRule(job).code, 'ASK_OFFICE');
});

test('route origin follows a started job, preserves newer confirmed locations and skips cancelled jobs', () => {
  const t = { id: 'benson', base_location: 'Base' };
  const workDate = '2026-11-28';
  const roster = { work_date: workDate, start_location: 'Closter' };
  const assigned = { id: 'job', external_job_id: 'NJQ1P', technician_id: t.id,
    address: 'East Orange', assigned_at: '2026-11-28T10:00:00Z' };
  const origin = (status, r = roster, excluded = '') => technicianRouteOrigin(t, r,
    [{ ...assigned, status, location_event_at: '2026-11-28T10:10:00Z' }], excluded, workDate);
  assert.equal(origin('ACCEPTED').address, 'Closter');
  assert.equal(origin('ON_THE_WAY').source, 'EN_ROUTE_JOB');
  assert.equal(origin('IN_PROGRESS').address, 'East Orange');
  assert.equal(origin('CANCELLED').address, 'Closter');
  assert.equal(origin('IN_PROGRESS', roster, 'job').address, 'Closter');
  assert.equal(origin('IN_PROGRESS', { ...roster, current_location: 'Newark',
    location_updated_at: '2026-11-28T10:15:00Z' }).address, 'Newark');
  assert.equal(origin('IN_PROGRESS', { ...roster, current_location: 'Newark',
    location_updated_at: '2026-11-28T10:05:00Z' }).address, 'East Orange');
});

test('numbered addresses without a street-city comma still require the correct city and number', async t => {
  let censusAddress;
  t.mock.method(globalThis, 'fetch', async url => {
    if (String(url).includes('/auth/v1/')) {
      return Response.json({ id: 'valid', app_metadata: { dispatch_role: 'dispatcher' } });
    }
    censusAddress = new URL(url).searchParams.get('address');
    return Response.json({ result: { addressMatches: [
      { coordinates: { x: -74.23, y: 40.72 }, matchedAddress: '2 BERKELEY TER, IRVINGTON, NJ, 07111',
        addressComponents: { city: 'IRVINGTON', state: 'NJ', zip: '07111' } }
    ] } });
  });
  const censusEnv = { ...env, ORS_API_KEY: '' };
  const match = await geocode({ request: post({ address: '2 Berkeley Terrace Irvington, NJ 07111' }), env: censusEnv });
  assert.equal(censusAddress, '2 Berkeley Terrace, Irvington, NJ 07111');
  assert.equal((await match.json()).verification_status, 'VERIFIED');
  const mismatch = await geocode({ request: post({ address: '4 Berkeley Terrace Irvington, NJ 07111' }), env: censusEnv });
  assert.equal((await mismatch.json()).verification_status, 'UNVERIFIED');
});

test('Manhattan ZIP accepts New York aliases without accepting a conflicting state or city', async t => {
  t.mock.method(globalThis, 'fetch', async url => String(url).includes('/auth/v1/')
    ? Response.json({ id: 'valid', app_metadata: { dispatch_role: 'dispatcher' } })
    : Response.json({ 'post code': '10021', places: [
      { 'place name': 'New York City', 'state abbreviation': 'NY', longitude: '-73.958', latitude: '40.768' },
      { 'place name': 'Manhattan', 'state abbreviation': 'NY', longitude: '-73.958', latitude: '40.768' }
    ] }));
  const request = address => geocode({ request: post({ address, allowArea: true }), env });
  const valid = await request('New York NY 10021');
  assert.equal((await valid.json()).area_match, true);
  assert.equal((await request('New York NJ 10021')).status, 404);
  assert.equal((await request('Brooklyn NY 10021')).status, 404);
});

test('lockout ranking prefers in-area Yellow Techs and only recommends Green Techs up to 20 minutes arrival', () => {
  const job = { job_type: 'House Lockout' };
  const routes = rankRoutes([
    { name: 'Ben', eta_minutes: 29, wait: 0 },
    { name: 'Osher', eta_minutes: 10, wait: 10 },
    { name: 'Liron', eta_minutes: 10, wait: 11 },
    { name: 'Efi', eta_minutes: 44, wait: 0 },
    { name: 'Amir', eta_minutes: 61, wait: 0 }
  ], job);
  assert.deepEqual(routes.filter(route => lockoutRouteCanBeRecommended(route, job)).map(route => route.name),
    ['Efi', 'Osher', 'Amir']);
  assert.equal(lockoutRouteCanBeRecommended({ name: 'Ben', eta: 45 }, { job_type: 'Car Key Made' }), true);
});

test('handoff address matching handles street suffixes without matching an entire ZIP', () => {
  assert.equal(rosterAddressKey('2 Berkeley Terrace, Irvington NJ 07111'),
    rosterAddressKey('2 Berkeley Ter Irvington, NJ 07111'));
  assert.notEqual(rosterAddressKey('Irvington NJ 07111'), rosterAddressKey('2 Berkeley Ter Irvington, NJ 07111'));
});

test('Orange ZIP 07050 accepts City of Orange with or without a street comma', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    if (String(url).includes('/auth/v1/')) {
      return Response.json({ id: 'valid', app_metadata: { dispatch_role: 'dispatcher' } });
    }
    assert.match(new URL(url).searchParams.get('address'), /, Orange, NJ 07050$/);
    return Response.json({ result: { addressMatches: [
      { coordinates: { x: -74.23, y: 40.77 }, matchedAddress: '164 S MAIN ST, ORANGE, NJ 07050',
        addressComponents: { city: 'ORANGE', state: 'NJ', zip: '07050' } }
    ] } });
  });
  for (const separator of [' ', ', ']) {
    const address = '164 South Main Street' + separator + 'City of Orange, NJ 07050';
    const response = await geocode({ request: post({ address }), env: { ...env, ORS_API_KEY: '' } });
    assert.equal((await response.json()).verification_status, 'VERIFIED');
  }
});

test('Smart Dispatch can estimate from a verified street when Census drops its direction', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    if (String(url).includes('/auth/v1/')) {
      return Response.json({ id: 'valid', app_metadata: { dispatch_role: 'dispatcher' } });
    }
    if (String(url).includes('arcgis.com')) {
      assert.equal(new URL(url).searchParams.get('SingleLine'), 'South Main Street, Orange, NJ, 07050');
      return Response.json({ candidates: [{ address: 'S Main St, Orange, New Jersey, 07050',
        attributes: { Addr_type: 'StreetName', City: 'Orange', RegionAbbr: 'NJ', Postal: '07050' },
        location: { x: -74.23, y: 40.77 } }] });
    }
    return Response.json({ result: { addressMatches: [
      { coordinates: { x: -74.23, y: 40.77 }, matchedAddress: '164 MAIN ST, ORANGE, NJ, 07050',
        addressComponents: { city: 'ORANGE', state: 'NJ', zip: '07050' } }
    ] } });
  });
  const address = '164 South Main Street, City of Orange, NJ 07050';
  const run = async allowStreetFallback => (await geocode({
    request: post({ address, allowStreetFallback }), env: { ...env, ORS_API_KEY: '' }
  })).json();
  assert.equal((await run(false)).verification_status, 'UNVERIFIED');
  const fallback = await run(true);
  assert.equal(fallback.automatic_match, false);
  assert.equal(fallback.street_match, true);
  assert.equal(fallback.results[0].coordinate_accuracy, 'STREET_CENTER');
});

test('combined geocoding distinguishes unnumbered streets from city and ZIP', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    if (String(url).includes('/auth/v1/')) return Response.json({ id: 'valid', app_metadata: { dispatch_role: 'dispatcher' } });
    if (String(url).includes('arcgis.com')) return Response.json({ candidates: [{
      address: 'S Main St, Orange, New Jersey, 07050',
      attributes: { Addr_type: 'StreetName', City: 'Orange', RegionAbbr: 'NJ', Postal: '07050' },
      location: { x: -74.23, y: 40.77 }
    }] });
    assert.match(String(url), /zippopotam.*07050/);
    return Response.json({ 'post code': '07050', places: [{
      'place name': 'Orange', 'state abbreviation': 'NJ', longitude: '-74.23', latitude: '40.77'
    }] });
  });
  const run = async address => (await geocode({
    request: post({ address, allowArea: true, allowStreet: true, allowStreetFallback: true }), env
  })).json();
  assert.equal((await run('South Main Street Orange NJ 07050')).results[0].coordinate_accuracy, 'STREET_CENTER');
  assert.equal((await run('Orange NJ 07050')).results[0].coordinate_accuracy, 'ZIP_CENTER');
  assert.equal((await run('Newark NJ 07050')).success, undefined);
});

test('Woodland Park and Little Falls share the 07424 lookup without matching another city', async t => {
  let streetFound = true;
  t.mock.method(globalThis, 'fetch', async url => {
    if (String(url).includes('/auth/v1/')) return Response.json({ id: 'valid', app_metadata: { dispatch_role: 'dispatcher' } });
    if (String(url).includes('arcgis.com')) return Response.json({ candidates: streetFound ? [{
      address: 'Browertown Rd, Little Falls, New Jersey, 07424',
      attributes: { Addr_type: 'StreetName', City: 'Little Falls', RegionAbbr: 'NJ', Postal: '07424' },
      location: { x: -74.21, y: 40.89 }
    }] : [] });
    if (String(url).includes('zippopotam')) return Response.json({ 'post code': '07424', places: [{
      'place name': 'Little Falls', 'state abbreviation': 'NJ', longitude: '-74.21', latitude: '40.89'
    }] });
    return Response.json({ result: { addressMatches: [] } });
  });
  const lookup = async city => (await geocode({ request: post({
    address: '300 Browertown Road , ' + city + ', NJ, 07424',
    allowStreet: true, allowArea: true, allowStreetFallback: true
  }), env: { ...env, ORS_API_KEY: '' } })).json();
  assert.equal((await lookup('Woodland Park')).results[0].coordinate_accuracy, 'STREET_CENTER');
  streetFound = false;
  assert.equal((await lookup('Woodland Park')).results[0].coordinate_accuracy, 'ZIP_CENTER');
  assert.equal((await lookup('Newark')).success, undefined);
});

test('all automotive keys are Green Tech work and all lockout variants are Yellow Tech work', () => {
  for (const job_type of ['High Security Car Key', 'Car Keys', 'Key replacement for vehicle', 'Car Ignition key']) {
    assert.ok(qualified({ name: 'Ben' }, { job_type }));
    assert.equal(qualified({ name: 'Amir', skills: ['Car Key Made'] }, { job_type }), false);
  }
  for (const job_type of ['Car Lockout', 'House Lockout', 'Bedroom Lockouts', 'Bedroom lock-out', 'Commercial lockout']) {
    assert.ok(qualified({ name: 'Benson' }, { job_type }));
    assert.equal(qualified({ name: 'Ben', skills: [job_type] }, { job_type }), false);
  }
  assert.equal(dispatchRule({ job_type: 'High Security Car Key', car_model: '2006 Volkswagen Jetta' }).code, 'ASK_OFFICE');
});

test('manual lockout assignment accepts Green Techs while car keys stay Green only', () => {
  const green = { name: 'Osher' };
  const yellow = { name: 'Benson' };
  for (const job_type of ['Car Lockout', 'House Lockout', 'Bedroom Lockouts']) {
    assert.equal(qualified(green, { job_type }), false);
    assert.equal(qualified(green, { job_type }, true), true);
    assert.equal(qualified(yellow, { job_type }), true);
  }
  assert.equal(qualified(yellow, { job_type: 'High Security Car Key' }, true), false);
});

test('Mount Olive 07828 accepts a Budd Lake street or falls back to the verified ZIP', async t => {
  let streetAvailable = true;
  t.mock.method(globalThis, 'fetch', async url => {
    if (String(url).includes('/auth/v1/')) return Response.json({ id: 'valid', app_metadata: { dispatch_role: 'dispatcher' } });
    if (String(url).includes('arcgis.com')) return Response.json({ candidates: streetAvailable ? [{
      address: 'Stedwick Dr, Budd Lake, New Jersey, 07828',
      attributes: { Addr_type: 'StreetName', City: 'Budd Lake', RegionAbbr: 'NJ', Postal: '07828' },
      location: { x: -74.73, y: 40.87 }
    }] : [] });
    assert.match(String(url), /zippopotam.*07828/);
    return Response.json({ 'post code': '07828', places: [{
      'place name': 'Budd Lake', 'state abbreviation': 'NJ', longitude: '-74.73', latitude: '40.87'
    }] });
  });
  const lookup = async city => (await geocode({ request: post({
    address: 'Stedwick Drive, ' + city + ', NJ 07828', allowArea: true, allowStreet: true
  }), env })).json();
  assert.equal((await lookup('Mount Olive')).results[0].coordinate_accuracy, 'STREET_CENTER');
  streetAvailable = false;
  assert.equal((await lookup('Mt Olive')).results[0].coordinate_accuracy, 'ZIP_CENTER');
  assert.equal((await lookup('Newark')).success, undefined);
});

test('verified postal aliases allow matching streets without allowing a different city or ZIP', async t => {
  const street = {
    address: 'Example Rd, Postal City, New Jersey, 07001',
    attributes: { Addr_type: 'StreetName', City: 'Postal City', RegionAbbr: 'NJ', Postal: '07001' },
    location: { x: -74.26, y: 40.58 }
  };
  const postal = {
    address: '07001, Example Township, New Jersey',
    location: { x: -74.26, y: 40.58 },
    attributes: { Addr_type: 'PostalLoc', City: 'Postal City', RegionAbbr: 'NJ', Postal: '07001' }
  };
  let candidates = [street, postal];
  t.mock.method(globalThis, 'fetch', async url => String(url).includes('/auth/v1/')
    ? Response.json({ id: 'valid', app_metadata: { dispatch_role: 'dispatcher' } })
    : Response.json({ candidates }));
  const lookup = (city, zip = '07001', allowArea = false) => geocode({
    request: post({ address: 'Example Road, ' + city + ', NJ ' + zip, allowStreet: true, allowArea }), env
  });
  assert.equal((await (await lookup('Example Township')).json()).results[0].coordinate_accuracy, 'STREET_CENTER');
  assert.equal((await lookup('Newark')).status, 404);
  assert.equal((await lookup('Example Township', '07002')).status, 404);
  candidates = [postal];
  assert.equal((await (await lookup('Example Township', '07001', true)).json()).results[0].coordinate_accuracy, 'ZIP_CENTER');
  candidates = [street];
  assert.equal((await lookup('Example Township')).status, 404);
  candidates = [street, postal, { ...street, location: { x: -74.27, y: 40.58 } }];
  assert.equal((await lookup('Example Township')).status, 404);
});

test('dispatch uses a same-state ZIP estimate when street and city are unrecognized', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    if (String(url).includes('/auth/v1/')) return Response.json({ id: 'valid', app_metadata: { dispatch_role: 'dispatcher' } });
    if (String(url).includes('zippopotam')) return Response.json({ 'post code': '07070', places: [{
      'place name': 'Rutherford', 'state abbreviation': 'NJ', longitude: '-74.10', latitude: '40.83'
    }] });
    return Response.json({ candidates: [], result: { addressMatches: [] }, features: [] });
  });
  const lookup = state => geocode({ request: post({
    address: '244 North Th Street, Mustang, ' + state + ' 07070',
    allowArea: true, allowStreet: true, allowStreetFallback: true, allowZipFallback: true
  }), env });
  const estimate = await (await lookup('NJ')).json();
  assert.equal(estimate.results[0].address, 'Rutherford, NJ 07070');
  assert.equal(estimate.results[0].coordinate_accuracy, 'ZIP_CENTER');
  assert.equal(estimate.automatic_match, false);
  assert.equal((await lookup('NY')).ok, false);
});

test('similar open addresses flag a risk across companies and services', () => {
  const a = { id: 'a', address: '90 Prospect Avenue, Hackensack, NJ 07601', company_id: 'one', external_job_id: 'g1512', job_type: 'Home Lockout', status: 'ACCEPTED' };
  const b = { ...a, id: 'b', address: '90 Prospct Ave , Hackensack, NJ, 07601', company_id: 'two', external_job_id: 'BSU4R', job_type: 'Car Key Made' };
  assert.deepEqual(duplicateCandidates(b, [a]), [a]);
  for (const address of ['91 Prospect Ave, Hackensack, NJ 07601', '90 Prospect Ave, Hackensack, NJ 07602']) {
    assert.deepEqual(duplicateCandidates({ ...b, address }, [a]), []);
  }
});
