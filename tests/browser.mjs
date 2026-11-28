import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const mockClient = `
const tables = {
  jobs: [],
  technicians: [{ id: 'ben', name: 'Ben', active: true, skills: ['Car Lockout'],
    base_location: 'Lyndhurst 07071', whatsapp_phone: '19735550100' },
    { id: 'efi', name: 'Efi', active: true, skills: [], base_location: '10 Main St, Newark NJ 07102' }],
  companies: [{ id: 'co', name: 'American Services' }, { id: 'lucky', name: 'LUCKY LOCKSMITH LLC' },
    { id: 'yogev', name: 'Yogev 24/7 Locksmith' }],
  daily_roster: []
};
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York',
  year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
tables.daily_roster.push({ technician_id: 'ben', work_date: today, status: 'WORKING' },
  { technician_id: 'efi', work_date: today, status: 'WORKING' });
window.fixture = tables;
export function createClient() {
  const session = { access_token: 'fake', user: { app_metadata: { dispatch_role: 'dispatcher' } } };
  let signedIn = false;
  return {
    auth: {
      getSession: async () => ({ data: { session: signedIn ? session : null } }),
      signInWithPassword: async () => { signedIn = true; return { data: { session } }; },
      signOut: async () => { signedIn = false; return { data: {} }; }
    },
    async rpc(name, { job_data, assigned_technician, handoff_status }) {
      if (name !== 'import_shift_handoff') throw Error('Unexpected RPC');
      tables.jobs.push({ ...job_data, id: 'handoff-fixture', created_at: new Date().toISOString(),
        status: handoff_status, technician_id: assigned_technician, duplicate_review: 'CLEAR',
        handoff_at: new Date().toISOString(), dispatch_revision: 0 });
      return { data: 'handoff-fixture' };
    },
    from(name) {
      const records = tables[name];
      const filters = [];
      let write, selected = false;
      const query = {
        select() { selected = true; return query; }, order() { return query; }, range() { return query; },
        eq(key, value) { filters.push(row => row[key] === value); return query; },
        insert(data) {
          write = () => records.push(...[data].flat().map(row => name === 'jobs' ?
            { id: String(records.length + 1), created_at: new Date().toISOString(),
              status: 'NEW', dispatch_revision: 0, ...row } : row));
          return query;
        },
        update(values) {
          write = rows => rows.forEach(row => {
            if (row.status === 'CANCELLED') row.reopened_at = new Date().toISOString();
            Object.assign(row, values);
            if (name === 'jobs') row.dispatch_revision++;
          });
          return query;
        },
        then(resolve) {
          const rows = records.filter(row => filters.every(fn => fn(row)));
          write?.(rows);
          return resolve({ data: selected ? structuredClone(rows) : null });
        }
      };
      return query;
    }
  };
}
`;

let fixtureEta = 14;
const server = createServer(async (req, res) => {
  const url = req.url;
  if (url === '/api/config' || url === '/api/geocode' || url === '/api/matrix') {
    let geocodeRequest;
    if (url === '/api/geocode') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      geocodeRequest = JSON.parse(raw);
    }
    const body = url === '/api/config'
      ? { url: 'https://fixture.supabase.co', publishableKey: 'sb_publishable_fixture' }
      : url === '/api/geocode'
        ? geocodeRequest?.allowArea && geocodeRequest.address === 'Lyndhurst 07071'
          ? { success: true, area_match: true, results: [{ address: 'Lyndhurst, NJ 07071',
              longitude: -74.1245, latitude: 40.8094, accuracy: 'APPROXIMATE', coordinate_accuracy: 'ZIP_CENTER' }] }
          : geocodeRequest?.allowStreet && geocodeRequest.address.startsWith('Walnut Street')
            ? { success: true, street_match: true, results: [{ address: 'Walnut St, Elizabeth, NJ 07201',
                longitude: -74.21055, latitude: 40.67242, accuracy: 'APPROXIMATE', coordinate_accuracy: 'STREET_CENTER' }] }
            : { success: true, exact_match: true, automatic_match: true, results: [{ address: '920 Broad St, Newark NJ 07102',
              longitude: -74.17, latitude: 40.73, accuracy: 'EXACT', requires_confirmation: false }] }
        : { success: true, results: [{ id: 'ben', miles: 7, eta_minutes: fixtureEta }, { id: 'efi', miles: 4, eta_minutes: 12 }] };
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    return;
  }
  if (url === '/mock-client.js') {
    res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(mockClient);
    return;
  }
  const files = { '/': 'index.html', '/app.js': 'app.js', '/dispatch-rules.js': 'dispatch-rules.js' };
  if (!(url in files)) { res.writeHead(404).end(); return; }
  let body = await readFile(new URL('../' + files[url], import.meta.url), 'utf8');
  body = body.replace('https://esm.sh/@supabase/supabase-js@2', '/mock-client.js');
  res.writeHead(200, { 'Content-Type': url === '/' ? 'text/html' : 'text/javascript' }).end(body);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox'] });
  const page = await browser.newPage({ acceptDownloads: true });
  page.setDefaultTimeout(9000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', dialog => dialog.accept());
  await page.goto('http://127.0.0.1:' + server.address().port);
  await page.getByLabel('Email').fill('dispatcher@example.com');
  await page.getByLabel('Password').fill('fixture');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { name: 'New job' }).waitFor();
  await page.getByPlaceholder('Paste company message').fill([
    'Company: American Services', 'Job ID: TEST-2018', 'Address: 920 Broad St, Newark NJ 07102',
    'Service: Car Key Made', 'Customer: Test Customer', 'Phone: 9735550100', '2018 Honda Civic'
  ].join('\n'));
  await page.getByRole('button', { name: 'Find technicians' }).click();
  await page.getByRole('button', { name: 'Save new job' }).click();
  const job = page.locator('article').filter({ hasText: 'TEST-2018' });
  await job.getByText('ASK OFFICE', { exact: false }).waitFor();
  assert.ok(await job.getByRole('button', { name: 'Assign', exact: true }).isDisabled());
  await job.getByText('Job details and dispatch checks').click();
  await job.getByLabel('Technician named by Office (optional)').selectOption('ben');
  await job.getByRole('button', { name: 'Record Office approval' }).click();
  await job.getByText(/approved/).waitFor();
  await job.getByText('Office designated: Ben').waitFor();
  assert.equal(await job.getByRole('button', { name: 'Reviewed — not duplicate' }).count(), 0);
  await job.getByRole('button', { name: /smart dispatch/i }).click();
  await job.getByText('Estimated arrival: 14 min').waitFor();
  await job.getByText('Matched address: Lyndhurst, NJ 07071').waitFor();
  const comparison = job.locator('section').filter({
    has: page.getByRole('heading', { name: 'Other online technicians · distance only' })
  }).last();
  await comparison.getByRole('heading', { name: 'Efi' }).waitFor();
  await comparison.getByText('Distance: 4.00 miles · Driving ETA: 12 min').waitFor();
  assert.equal(await comparison.getByRole('button', { name: 'Select technician' }).count(), 0);
  fixtureEta = 61;
  await job.getByRole('button', { name: /smart dispatch/i }).click();
  await job.getByText(/Out of Area. All eligible technicians/).waitFor();
  await job.getByRole('heading', { name: /Ben · OOA/ }).waitFor();

  await job.getByRole('button', { name: 'Select technician' }).click();
  await job.getByRole('button', { name: 'Assign', exact: true }).click();
  await job.getByRole('button', { name: 'Accepted · K' }).click();
  await job.getByText('ACCEPTED · Ben').waitFor();
  assert.equal(await job.getByRole('button', { name: 'On the way', exact: true }).count(), 1);

  await job.getByText('Job details and dispatch checks').click();
  await job.getByLabel('Other status').selectOption('NO_ANSWER');
  await job.getByRole('button', { name: 'Apply other status' }).click();
  await job.getByText(/Notify originating company/).waitFor();
  await job.getByRole('button', { name: 'Mark company notified' }).click();
  await job.getByText('Company notified', { exact: true }).waitFor();

  await page.locator('[data-tab="roster"]').click();
  await page.getByText('Import night schedule').click();
  await page.getByLabel('Work date').fill('2099-07-15');
  await page.getByLabel('Schedule rows').fill('Ben | OFF');
  await page.getByRole('button', { name: 'Import schedule' }).click();
  await page.getByText('Imported 1 technician schedules for 2099-07-15').waitFor();

  await page.locator('[data-tab="reports"]').click();
  await page.getByRole('cell', { name: 'Team' }).waitFor();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download CSV' }).click();
  const download = await downloadPromise;
  assert.match(download.suggestedFilename(), /^NJ-dispatch-\d{4}-\d\d-\d\d\.csv$/);
  const csv = await readFile(await download.path(), 'utf8');
  assert.ok(csv.includes('"Team","1","1","0","0","0"'));

  await page.setViewportSize({ width: 375, height: 812 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await page.locator('[data-tab="jobs"]').click();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await page.setViewportSize({ width: 320, height: 720 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  assert.equal(await job.getByRole('button', { name: 'Assign', exact: true }).count(), 0);

  await job.getByRole('button', { name: 'Cancel job' }).click();
  await job.getByLabel('Cancellation reason').selectOption('OOA');
  await job.getByRole('button', { name: 'Confirm cancellation' }).click();
  await page.getByText('Cancelled jobs (1)', { exact: true }).click();
  await job.getByText('Cancellation reason: OOA · Out of Area').waitFor();
  assert.equal(await page.getByText('Closed jobs (0)', { exact: true }).count(), 1);
  await job.getByRole('button', { name: 'Customer requested service again' }).click();
  await job.getByText('ASSIGNED · Ben').waitFor();
  assert.match(await job.getByRole('link', { name: 'Send update in WhatsApp' }).getAttribute('href'),
    /^https:\/\/wa.me\/19735550100\?text=UPDATE/);

  await page.getByPlaceholder('Paste company message').fill([
    'Company: American Services', 'Job ID: POSSIBLE-DUP', 'Address: 920 Broad St, Newark NJ 07102',
    'Service: Car Key Made', '2018 Honda Civic'
  ].join('\n'));
  await page.getByRole('button', { name: 'Find technicians' }).click();
  await page.getByRole('button', { name: 'Save new job' }).click();
  const possibleDuplicate = page.locator('article').filter({
    has: page.getByRole('heading', { name: /POSSIBLE-DUP/ })
  });
  await possibleDuplicate.getByRole('button', { name: 'Reviewed — not duplicate' }).waitFor();
  await possibleDuplicate.getByText(/Possible duplicate: TEST-2018/).waitFor();

  await page.getByPlaceholder('Paste company message').fill([
    'LUCKY LOCKSMITH LLC', 'PDL BB202', 'N #A08119', 'Ph 2015550100 8237',
    'Addr 285 7th Street, Jersey City, NJ 07302', 'Desc Home lock change',
    'Job Residential Rekey/Lock Change', 'Details Change 1 lock'
  ].join('\n'));
  await page.getByRole('button', { name: 'Find technicians' }).click();
  const review = page.locator('.job-review');
  assert.equal(await review.getByLabel('Job ID').inputValue(), 'BB202');
  assert.equal(await review.getByLabel('Address').inputValue(), '285 7th Street, Jersey City, NJ 07302');
  assert.equal(await review.getByLabel('Service', { exact: true }).inputValue(), 'Home lock change');
  assert.equal(await review.getByLabel('Phone').inputValue(), '2015550100 8237');
  await review.getByRole('button', { name: 'Save new job' }).click();
  await page.getByRole('heading', { name: 'BB202 · Home lock change' }).waitFor();
  const luckyJob = page.locator('article').filter({ hasText: 'BB202' });
  await luckyJob.getByText('Job details and dispatch checks').click();
  await luckyJob.getByLabel('Job address').fill('287 7th Street, Jersey City, NJ 07302');
  await luckyJob.getByRole('button', { name: 'Save job details' }).click();
  await luckyJob.getByText('287 7th Street, Jersey City, NJ 07302', { exact: true }).waitFor();


  await page.getByPlaceholder('Paste company message').fill(
    '24/7 Locksmith: New job #CC303 Cx (201) 555-0100, 283 Monroe Street, Passaic, NJ 07055 House Lockout.');
  await page.getByRole('button', { name: 'Find technicians' }).click();
  assert.equal(await review.getByLabel('Company').inputValue(), 'yogev');
  assert.equal(await review.getByLabel('Job ID').inputValue(), 'CC303');
  assert.match(await review.getByLabel('Service', { exact: true }).inputValue(), /^House Lockout/);
  assert.equal(await review.getByLabel('Address').inputValue(), '283 Monroe Street, Passaic, NJ 07055');

  await page.getByPlaceholder('Paste company message').fill(
    '24/7 Locksmith: New job #NY404 Cx (212) 555-0101, 40 Sample St, New York, NY 10021 Car Lockout.');
  await page.getByRole('button', { name: 'Find technicians' }).click();
  assert.equal(await review.getByLabel('Job ID').inputValue(), 'NY404');
  assert.match(await review.getByLabel('Service', { exact: true }).inputValue(), /^Car Lockout/);
  assert.equal(await review.getByLabel('Address').inputValue(), '40 Sample St, New York, NY 10021');

  await page.getByPlaceholder('Paste company message').fill([
    'American Services', 'Job ID: INCOMPLETE-ADDR',
    'Address: Walnut Street, Elizabeth, NJ 07201', 'Job Type: Car Lockout'
  ].join('\n'));
  await page.getByPlaceholder('Paste company message').dispatchEvent('paste');
  await review.getByText(/Estimated arrival: .* min/).first().waitFor();
  assert.equal(await review.getByLabel('Address').isVisible(), false);
  assert.equal(await page.getByRole('heading', { name: 'INCOMPLETE-ADDR · Car Lockout' }).count(), 0);
  await review.getByText(/Street-level routing/).waitFor();
  await review.getByRole('button', { name: 'Save new job' }).click();
  const incomplete = page.locator('article').filter({ hasText: 'INCOMPLETE-ADDR' });
  await incomplete.getByText(/Street-level routing/).waitFor();
  assert.ok(await incomplete.getByRole('button', { name: 'Assign', exact: true }).isEnabled());
  await incomplete.getByRole('button', { name: 'Smart Dispatch' }).click();
  await incomplete.getByText(/Destination: Walnut St, Elizabeth, NJ 07201.*APPROXIMATE/).waitFor();
  await incomplete.getByText(/Street-level destination/).waitFor();
  await incomplete.getByRole('button', { name: 'Edit job address' }).click();
  await incomplete.getByLabel('Job address').fill('10 Walnut Street, Elizabeth, NJ 07201');
  await incomplete.getByRole('button', { name: 'Save job details' }).click();
  await incomplete.getByRole('button', { name: 'Smart Dispatch' }).waitFor();

  await page.getByPlaceholder('Paste company message').fill([
    'American Services', 'Job ID: ASK-COMPANY-FIRST',
    'Address: 60 Broad St, Newark, NJ 07102', 'Job Type: Car Ignition key'
  ].join('\n'));
  await page.getByRole('button', { name: 'Find technicians' }).click();
  await review.getByRole('button', { name: 'Save new job' }).click();
  await page.getByText(/ASK COMPANY · Confirm vehicle/).waitFor();
  assert.match(await page.locator('.job-feed article').first().getByRole('heading', { level: 2 }).textContent(),
    /ASK-COMPANY-FIRST/);

  await page.getByText('Shift handoff', { exact: true }).click();
  const handoff = page.locator('.shift-handoff');
  await handoff.getByPlaceholder('Paste handoff message (optional)').fill([
    'American Services', 'Job ID: HANDOFF-1',
    'Address: 20 Main Street, Newark, NJ 07102', 'Job Type: Car Lockout'
  ].join('\n'));
  await handoff.getByRole('button', { name: 'Review handoff job' }).click();
  await handoff.getByLabel('Previous shift technician').selectOption('efi');
  await handoff.getByLabel('Handoff status').selectOption('ON_THE_WAY');
  await handoff.getByRole('button', { name: 'Save handoff job' }).click();
  const carried = page.locator('article').filter({ hasText: 'HANDOFF-1' });
  await carried.getByText('ON_THE_WAY · Efi').waitFor();
  await carried.getByText('Previous shift handoff', { exact: true }).waitFor();

  await page.locator('#logout').click();
  await page.getByRole('button', { name: 'Sign in' }).waitFor();
  assert.ok(await page.locator('#app').isHidden());
  assert.deepEqual(errors, []);
  console.log('Passed browser flow: login, intake, Office gate, Smart Dispatch, K, NA, roster import, CSV and logout.');
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
