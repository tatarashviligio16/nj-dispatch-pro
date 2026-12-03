import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

import {
  day as date, activeStatuses as active, terminalStatuses, jobKind, dispatchRule,
  blocksDispatch, isUrgent, qualified, technicianAvailable, rankRoutes,
  confirmationDue, duplicateCandidates, duplicateReason, rosterAddressKey, reportForDay, isOutOfArea, allRoutesOutOfArea, technicianRouteOrigin, requiredTechnicians
} from './dispatch-rules.js';

let db;

const $ = id => document.getElementById(id);

const el = (tag, text) => {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  return e;
};

const companyName = name =>
  /^(?:Yogev\s+)?24\/7\s+Locksmiths?$/i.test(String(name).trim())
    ? 'Yogev 24/7 Locksmith'
    : String(name).trim();

const rosterStatuses = [
  ['WORKING', 'AVAILABLE'],
  ['SLEEPING', 'SLEEPING'],
  ['DAY_OFF', 'DAY OFF']
];

const normalizedRosterStatus = r =>
  r?.status === 'WORKING' ? 'WORKING' :
  r?.status === 'DAY_OFF' ? 'DAY_OFF' : 'SLEEPING';

const groups = [
  {
    title: 'GREEN TECHS',
    type: 'green',
    description: 'Car Keys & Lockouts',
    names: ['Ben', 'Israel', 'Liron', 'Osher', 'Ofek']
  },
  {
    title: 'YELLOW TECHS',
    type: 'yellow',
    description: 'Lockout Specialists',
    names: [
      'Antony', 'Amir', 'Yuval', 'Benson',
      'Efi', 'John', 'Aviv', 'Ahmed'
    ]
  }
];

function updateClock() {
  $('clock').textContent =
    new Date().toLocaleString('en-US', {
      timeZone: 'America/New_York'
    }) + ' ET';
}

updateClock();
setInterval(updateClock, 1000);

let techs = [];
let jobs = [];
let companies = [];
let roster = [];
let tab = 'jobs';
let loadedDate = '';

const msg = s => $('message').textContent = s;

const check = r => {
  if (r.error) throw Error(r.error.message);
  return r.data;
};

const run = fn => async (...args) => {
  try {
    msg('');
    await fn(...args);
  } catch (e) {
    msg(e.message);
  }
};

const button = (text, fn) => {
  const b = el('button', text);
  b.type = 'button';
  b.onclick = run(async (...args) => {
    b.disabled = true;
    try {
      await fn(...args);
    } finally {
      b.disabled = false;
    }
  });
  return b;
};

const select = (options, value) => {
  const s = el('select');

  for (const [v, t] of options) {
    const o = el('option', t);
    o.value = v;
    s.append(o);
  }

  s.value = value;
  return s;
};

const field = (parent, label, value = '') => {
  const l = el('label', label + ' ');
  const i = el('input');
  i.value = value ?? '';
  l.append(i);
  parent.append(l);
  return i;
};

async function updateJob(job, values) {
  const rows = check(await db.from('jobs')
    .update(values).eq('id', job.id).eq('dispatch_revision', job.dispatch_revision)
    .select('id'));
  if (!rows.length) {
    await load();
    throw Error('Job changed. Review the current record and try again.');
  }
}

async function loadJobs() {
  const records = [];
  for (let offset = 0; ; offset += 500) {
    const page = check(await db.from('jobs').select('*')
      .order('created_at', { ascending: false }).order('id').range(offset, offset + 499));
    records.push(...page);
    if (page.length < 500) return records;
  }
}

async function load() {
  const today = date();

  [techs, jobs, companies, roster] =
    await Promise.all([
      db.from('technicians').select('*').order('name'),
      loadJobs().then(data => ({ data })),
      db.from('companies').select('*'),
      db.from('daily_roster').select('*')
        .eq('work_date', today)
    ]).then(rs => rs.map(check));

  loadedDate = today;
  render();
}

const norm = s => (s || '')
  .toLowerCase()
  .replace(
    /\b(street|avenue|drive|road|court|boulevard)\b/g,
    x => ({
      street: 'st',
      avenue: 'ave',
      drive: 'dr',
      road: 'rd',
      court: 'ct',
      boulevard: 'blvd'
    })[x]
  )
  .replace(/[^a-z0-9]/g, '');

/* JOB PARSER */

function parse(raw) {
  raw = raw.replace(/\r\n?/g, '\n');

  const get = re =>
    raw.match(re)?.[1]?.trim() || '';

  const line = labels => get(
    new RegExp(
      '^\\s*(?:' + labels + ')\\s*[:#-]\\s*([^\\n]+)',
      'im'
    )
  );

  const company = companyName(
    line('Company|Co') ||
    [
      'American Services',
      'LUCKY LOCKSMITH LLC',
      'Yogev 24/7 Locksmith',
      '24/7 Locksmith'
    ].find(n =>
      raw.toLowerCase().includes(n.toLowerCase())
    ) || ''
  );

  const luckyLine = labels => company === 'LUCKY LOCKSMITH LLC'
    ? get(new RegExp('^[ \\t]*(?:' + labels + ')(?:[ \\t]*[:#-][ \\t]*|[ \\t]+)([^\\n]+)', 'im'))
    : '';

  const id =
    luckyLine('PDL') ||
    line('Job ID|Job Number|Job No\\.?|PDL|Job|Ticket ID|Order ID') ||
    get(/New job\s*#\s*([\w-]+)/i);

  const sms = raw.match(/\bCx\s*([\d()+\s.-]+),[ \t]*([^\r\n]+?\b(?:NJ|NY|PA)[ \t]*,?[ \t]*\d{5}(?:-\d{4})?)(?:[ \t]+([^\r\n]+))?/i);
  let address =
    line('Address|Addr|Service Address|Location') || luckyLine('Addr') ||
    sms?.[2].trim() || '';

  address =
    get(/^(.+?NJ\s*\d{5})\s*-\s*full address/im) ||
    address;

  if (address && !/\b\d{5}(?:-\d{4})?$/.test(address)) {
    const next = raw.split('\n').find((v, i, arr) =>
      i > 0 &&
      arr[i - 1].includes(address) &&
      /^\s*[^:]+,?\s+(?:NJ|NY|PA)\s+\d{5}/i.test(v)
    );

    if (next) address += (address.endsWith(',') ? ' ' : ', ') + next.trim();
  }

  return {
    company,
    id,
    address,
    type:
      line('Job Type|Service|Service Type|Desc|Description') || luckyLine('Desc|Job') ||
      (sms?.[3]?.replace(/\. Reply\b.*$/i, '').trim() ||
        get(/\b(?:NJ|NY|PA)[ \t]*,?[ \t]*\d{5}(?:-\d{4})?[ \t]+(.+?)(?:\. Reply|$)/i)),
    name: line('Name|Customer|Customer Name|Client|Client Name'),
    phone:
      line('Phone1|Phone|Ph|Customer Phone|Tel|Telephone') || luckyLine('Ph') ||
      (sms?.[1].trim() || ''),
    car: line('Car Type|Vehicle|Car|Vehicle Model|Car Model') ||
      get(/\b((?:19|20)\d{2}[ \t]+(?:Acura|Audi|BMW|Buick|Cadillac|Chevrolet|Chevy|Chrysler|Dodge|Ford|GMC|Honda|Hyundai|Infiniti|Jeep|Kia|Lexus|Lincoln|Mazda|Mercedes(?:-Benz)?|Mitsubishi|Nissan|Ram|Subaru|Tesla|Toyota|Volkswagen|Volvo)\b)/i),
    apt: line('Suite|Unit|Apt|Apartment'),
    price: line('Price|Amount|Quote'),
    notes: line('Notes|Note|Comments') || luckyLine('Details')
  };
}

function manualJobCount(id) {
  const stops = roster.find(row => row.technician_id === id)?.handoff_stops || [];
  const assigned = new Set(jobs.filter(j => j.technician_id === id && active.includes(j.status))
    .map(j => rosterAddressKey(j.address)));
  return stops.filter(address => !assigned.has(rosterAddressKey(address))).length;
}

function workload(id, excludeJobId = null) {
  return manualJobCount(id) + jobs.filter(j =>
    j.id !== excludeJobId &&
    j.technician_id === id &&
    active.includes(j.status)
  ).length;
}

function onlineTechnicians() {
  return techs.filter(t => technicianAvailable(t, roster.find(r => r.technician_id === t.id)));
}

function eligibleTechnicians(job, online = onlineTechnicians(), manual = true) {
  if (blocksDispatch(job)) return [];
  return online.filter(t => job.office_approved && job.office_technician_id
    ? t.id === job.office_technician_id && (!requiredTechnicians(job) || qualified(t, job, manual))
    : qualified(t, job, manual)
  ).sort((a, b) => workload(a.id, job.id) - workload(b.id, job.id));
}

/* TECHNICIAN LOCATION */

function getTechnicianLocation(technician, currentJob = {}) {
  return technicianRouteOrigin(technician, roster.find(r => r.technician_id === technician.id), jobs, currentJob.id);
}

const sourceLabels = {
  CONFIRMED_LOCATION: 'Confirmed current location',
  LAST_COMPLETED_JOB: 'Last completed job',
  EN_ROUTE_JOB: 'Expected location after the job in transit',
  ACTIVE_JOB: 'Current job site',
  MORNING_CHECK_IN: 'Morning check-in',
  BASE_LOCATION: 'Base location'
};

/* SECURE API */

async function dispatchApi(path, options = {}) {
  const { data, error } = await db.auth.getSession();

  if (error || !data.session) {
    throw Error('Please log in again');
  }

  const response = await fetch(path, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...options.headers,
      Authorization: `Bearer ${data.session.access_token}`
    }
  });

  const result = await response.json();

  if (!response.ok || !result.success) {
    throw Error(result.error || 'API request failed');
  }

  return result;
}

/* AUTOMATIC GEOCODING — NO POPUPS */

const geocodeCache = new Map();

function hasStreetNumber(address) {
  return /^\d+[a-zA-Z]?(?:-\d+)?\s+/.test(address.trim());
}

async function dispatchGeocode(address) {
  address = String(address || '').trim();

  if (!address) {
    throw Error('Missing address');
  }
  const cacheKey =
    address.toLowerCase();

  const cached = geocodeCache.get(cacheKey);

  if (
    cached &&
    Date.now() - cached.savedAt < 3600000
  ) {
    return cached.point;
  }

  const data = await dispatchApi('/api/geocode', {
    method: 'POST', body: JSON.stringify({ address, allowArea: true, allowStreet: true, allowStreetFallback: true, allowZipFallback: true })
  });

  const choices = (data.results || []).filter(p =>
    Number.isFinite(p.longitude) &&
    Number.isFinite(p.latitude) &&
    Math.abs(p.longitude) <= 180 &&
    Math.abs(p.latitude) <= 90
  );

  const exact = choices.filter(p =>
    p.accuracy === 'EXACT' &&
    p.requires_confirmation === false
  );

  let point = null;
  let accuracy = 'EXACT';

  if (
    exact.length === 1 &&
    data.automatic_match === true
  ) {
    point = exact[0];
  }

  if (!point && data.area_match === true && choices.length === 1 &&
      choices[0].coordinate_accuracy === 'ZIP_CENTER') {
    point = choices[0];
    accuracy = 'APPROXIMATE';
  }

  if (!point && data.street_match === true && choices.length === 1 &&
      choices[0].coordinate_accuracy === 'STREET_CENTER') {
    point = choices[0];
    accuracy = 'APPROXIMATE';
  }

  const hasHouseNumber =
    /^\s*\d+[a-zA-Z]?(?:-\d+)?\s+/.test(address);

  if (!point && !hasHouseNumber) {
    const zip =
      address.match(/\b(\d{5})(?:-\d{4})?\s*$/)?.[1] || '';

    const state =
      address.match(
        /\b(NJ|NY|PA|CT|DE)\b(?=\s*(?:\d{5}(?:-\d{4})?)?\s*$)/i
      )?.[1]?.toUpperCase() || '';

    const city = address
      .replace(/\b(NJ|NY|PA|CT|DE)\b.*$/i, '')
      .replace(/,\s*$/, '')
      .trim();

    const areaChoices = choices.filter(p =>
      ['locality', 'localadmin', 'borough', 'postalcode']
        .includes(p.layer) &&
      Boolean(state && p.state === state) &&
      Boolean(zip && String(p.zip_code || '').slice(0, 5) === zip) &&
      Boolean(city && norm(p.city) === norm(city))
    );

    if (areaChoices.length) {
      const first = areaChoices[0];

      const consistent = areaChoices.every(p =>
        Math.abs(p.longitude - first.longitude) < 0.01 &&
        Math.abs(p.latitude - first.latitude) < 0.01
      );

      if (consistent) {
        point = first;
        accuracy = 'APPROXIMATE';
      }
    }
  }

  if (!point) {
    throw Error(
      'Address verification required: ' + address +
      '. ' +
      (data.warning || 'Exact location could not be verified.')
    );
  }

  const result = {
    coordinates: [
      point.longitude,
      point.latitude
    ],
    address: point.address,
    accuracy,
    precision: data.area_match ? 'ZIP_CENTER' : point.coordinate_accuracy
  };

  geocodeCache.set(cacheKey, {
    point: result,
    savedAt: Date.now()
  });

  return result;
}

/* SMART DISPATCH ENGINE */

async function smartDispatch(job) {
  const online = onlineTechnicians();
  const eligibleIds = new Set(eligibleTechnicians(job, online, false).map(t => t.id));
  const manualIds = new Set(eligibleTechnicians(job, online).map(t => t.id));

  if (!online.length) throw Error('No online technicians');

  if (online.length > 30) {
    throw Error('Matrix supports up to 30 technicians');
  }

  const destination = await dispatchGeocode(job.address);

  const technicians = [];
  const skipped = [];
  const addSkipped = (t, reason) => skipped.push({
    message: t.name + ': ' + reason, eligible: eligibleIds.has(t.id)
  });
  const locationDetails = new Map();

  for (const t of online) {
    const locationInfo = getTechnicianLocation(t, job);

    if (!locationInfo.address) {
      addSkipped(t, 'missing location');
      continue;
    }

    try {
      const point = await dispatchGeocode(locationInfo.address);

      technicians.push({
        id: t.id,
        coordinates: point.coordinates
      });

      locationDetails.set(t.id, {
        ...locationInfo,
        matched_address: point.address,
        accuracy: point.accuracy
      });

    } catch (e) {
      addSkipped(t, e.message);
    }
  }

  if (!technicians.length) {
    return {
      results: [],
      comparison: [],
      eligibleRoutes: [],
      skipped,
      destination
    };
  }

  const matrix = await dispatchApi('/api/matrix', {
    method: 'POST',
    body: JSON.stringify({
      technicians,
      destination: destination.coordinates
    })
  });

  const routes = (matrix.results || [])
    .filter(r =>
      Number.isFinite(r.eta_minutes) &&
      Number.isFinite(r.miles) &&
      r.eta_minutes >= 0 &&
      r.miles >= 0 &&
      locationDetails.has(r.id)
    )
    .map(r => {
      const t = techs.find(x => x.id === r.id);
      const queue = jobs.filter(j => j.id !== job.id && j.technician_id === r.id &&
        active.includes(j.status) && (!isUrgent(job) || isUrgent(j) ||
          ['ON_THE_WAY', 'ON_SITE', 'IN_PROGRESS'].includes(j.status)));
      const manual = manualJobCount(r.id);
      const wait = queue.reduce((minutes, queued) => minutes +
        (queued.remaining_minutes ?? 15), manual * 15);

      return {
        ...r,
        name: t?.name || 'Unknown',
        workload: queue.length + manual,
        wait,
        estimatedWorkload: manual > 0 || queue.some(queued => queued.remaining_minutes == null),
        location: locationDetails.get(r.id)
      };
    });
  const eligibleRoutes = rankRoutes(routes.filter(route => eligibleIds.has(route.id)), job);
  const results = eligibleRoutes;
  const comparison = routes.filter(route => !eligibleIds.has(route.id))
    .map(route => ({ ...route, canAssignManually: manualIds.has(route.id) }))
    .sort((a, b) => a.eta_minutes - b.eta_minutes || a.name.localeCompare(b.name));

  const routed = new Set(routes.map(route => route.id));
  for (const t of online) {
    if (routed.has(t.id) || !locationDetails.has(t.id)) continue;
    const excluded = matrix.results?.find(route => route.id === t.id);
    addSkipped(t, excluded?.reason === 'unverified_detour'
      ? 'reported detour could not be verified'
      : 'route unavailable');
  }

  return { results, comparison, eligibleRoutes, skipped, destination };
}

/* WHATSAPP */

async function copyDispatchMessage(text) {
  if (!text || !text.trim()) {
    throw Error('No message to copy');
  }

  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = el('textarea');

    area.value = text;
    area.style.position = 'fixed';
    area.style.left = '-9999px';

    document.body.append(area);
    area.focus();
    area.select();

    let copied = false;

    try {
      copied = document.execCommand('copy');
    } catch {
      copied = false;
    } finally {
      area.remove();
    }

    return copied;
  }
}

function dispatchMessage(job) {
  const company = companies.find(
    c => c.id === job.company_id
  );

  return [
    job.reopened_at ? 'UPDATE: Customer requested service again for this job. Please confirm availability.' : '',
    'Company: ' +
      (company ? companyName(company.name) : ''),
    'Job ID: ' + job.external_job_id,
    'Service: ' + job.job_type,
    'Address: ' + job.address,
    'Customer: ' + (job.customer_name || ''),
    'Phone: ' + (job.customer_phone || ''),
    job.apartment
      ? 'Unit: ' + job.apartment : '',
    job.car_model
      ? 'Vehicle: ' + job.car_model : ''
  ].filter(Boolean).join('\n');
}

function createWhatsAppButton(job) {
  const label = job.reopened_at ? 'Copy WhatsApp update' : 'Copy WhatsApp message';
  const btn = button(label, async () => {
    if (
      job.duplicate_review !== 'CLEAR' ||
      (!active.includes(job.status) && !(job.reopened_at && job.status === 'ON_HOLD')) ||
      !job.technician_id
    ) {
      throw Error(
        'Review duplicates and assign technician first'
      );
    }

    const text = dispatchMessage(job);
    const copied = await copyDispatchMessage(text);

    if (!copied) {
      prompt('Copy message manually:', text);
      msg('Automatic copy unavailable');
      return;
    }

    btn.textContent = 'Copied successfully';
    btn.style.background = '#394940';
    btn.style.color = 'white';

    msg('WhatsApp message copied successfully');

    setTimeout(() => {
      btn.textContent = label;
      btn.style.background = '';
      btn.style.color = '';
    }, 2500);
  });

  return btn;
}

/* SMART DISPATCH INTERFACE */

function routeTechGroup(name) {
  return groups.find(group => group.names.some(tech => tech.toLowerCase() === name.trim().toLowerCase()))?.type || '';
}

function createSmartDispatchPanel(job, technicianSelect = null, onChoose = null) {
  const panel = el('section');
  panel.className = 'smart-dispatch';

  panel.style.cssText =
    'margin-top:12px;padding:12px;' +
    'border:1px solid #51564d;border-radius:10px;';

  const output = el('div');

  const btn = button(technicianSelect ? 'Smart Dispatch' : 'Refresh estimates', async () => {
    btn.disabled = true;
    onChoose?.(null);

    output.replaceChildren(
      el('p', 'Calculating routes...')
    );

    try {
      const { results, comparison, eligibleRoutes, skipped, destination } = await smartDispatch(job);
      const skippedEligible = skipped.filter(route => route.eligible);

      output.replaceChildren();

      const destinationLabel = el(
        'p',
        'Destination: ' + destination.address +
        ' | ' + destination.accuracy
      );

      destinationLabel.style.color = '#a6c5ae';

      output.append(destinationLabel);
      if (destination.accuracy === 'APPROXIMATE') {
        output.append(el('p', destination.precision === 'ZIP_CENTER'
          ? 'Area-level estimate · Based on the verified ZIP and state. Confirm the street before arrival.'
          : hasStreetNumber(job.address)
          ? 'Street-level estimate · House number could not be verified.'
          : 'Street-level destination · The customer can give the house number directly to the technician.'));
      }

      if (allRoutesOutOfArea(eligibleRoutes, skippedEligible)) {
        const notice = el('p', 'OOA · Out of Area. All recommended technicians are over 60 driving minutes away.');
        notice.className = 'rule-office';
        output.append(notice);
      } else if (skippedEligible.length && eligibleRoutes.length && eligibleRoutes.every(route => isOutOfArea(route.eta_minutes))) {
        const notice = el('p', 'Calculated routes are OOA. Job-level OOA is unconfirmed because some routes are missing.');
        notice.className = 'rule-office';
        output.append(notice);
      }

      if (!results.length) {
        const warning = el(
          'p',
          blocksDispatch(job) ? dispatchRule(job).reason : 'No recommended technician found for this job'
        );

        warning.style.color = '#d0bd94';
        output.append(warning);
      }

      if (skippedEligible.length) {
        const warning = el(
          'p',
          'Some eligible routes could not be calculated. Ranking is incomplete.'
        );

        warning.style.color = '#d0bd94';
        output.append(warning);
      }

      const previewButtons = [];
      const chooseRoute = (route, control) => {
        if (technicianSelect) {
          if (!eligibleTechnicians(job).some(t => t.id === route.id)) {
            throw Error('Technician is no longer eligible');
          }
          technicianSelect.value = route.id;
          if (technicianSelect.value !== route.id) throw Error('Technician is no longer eligible');
          onChoose?.(route);
          return;
        }
        for (const item of previewButtons) {
          item.setAttribute('aria-pressed', String(item === control));
          item.style.outline = item === control ? '2px solid #a6c5ae' : '';
        }
        onChoose?.(route);
      };
      results.forEach((r, i) => {
        const card = el(technicianSelect ? 'div' : 'button');
        card.className = 'route-technician';
        card.dataset.group = routeTechGroup(r.name);

        card.style.cssText =
          'padding:12px;margin:8px 0;' +
          'border:1px solid #51564d;border-radius:8px;';

        const outOfArea = isOutOfArea(r.eta_minutes);
        if (outOfArea) card.style.borderColor = '#d0bd94';
        else if (i === 0) card.style.borderColor = '#a6c5ae';

        const approximate =
          r.location?.accuracy !== 'EXACT' || destination.accuracy !== 'EXACT';

        const prefix = approximate ? '~' : '';

        if (!technicianSelect) {
          card.type = 'button';
          card.style.cssText += 'display:block;width:100%;text-align:left;cursor:pointer;';
          card.setAttribute('aria-pressed', 'false');
          card.setAttribute('aria-label', 'Assign to ' + r.name);
          const title = el('strong', r.name + (outOfArea ? ' · OOA' : ''));
          title.className = 'route-technician-name';
          const eta = el('span', 'Estimated arrival: ' + prefix + r.eta + ' min · Driving: ' +
            prefix + r.eta_minutes + ' min · ' + prefix + r.miles.toFixed(2) + ' miles');
          eta.style.display = 'block';
          card.append(title, eta);
          previewButtons.push(card);
          card.onclick = () => chooseRoute(r, card);
          output.append(card);
          return;
        }

        card.append(
          el('h3',
            (i === 0 ? 'Best calculated candidate: ' : '') + r.name +
              (outOfArea ? ' · OOA' : '')
          ),
          el('p',
            'Distance: ' + prefix +
            r.miles.toFixed(2) + ' miles'
          ),
          el('p',
            'Driving ETA: ' + prefix +
            r.eta_minutes + ' min'
          ),
          el('p', 'Active jobs: ' + r.workload),
          el('p', 'Workload delay: ' + r.wait + ' min' +
            (r.estimatedWorkload ? ' (includes estimates)' : '')),
          el('p', 'Estimated arrival: ' + r.eta + ' min' +
            (r.eta > 45 ? ' · exceeds 45-minute target' : ''))
        );

        const location = r.location;

        if (location) {
          const source = el(
            'p',
            'Location source: ' +
            (sourceLabels[location.source] || location.source)
          );

          source.style.color =
            location.source === 'LAST_COMPLETED_JOB'
              ? '#a6c5ae'
              : '#afb2a9';

          card.append(
            source,
            el('p', 'Starting address: ' + location.address),
            el('p', 'Matched address: ' + location.matched_address)
          );

          if (location.job_id) {
            card.append(
              el('p', (location.source === 'LAST_COMPLETED_JOB' ? 'Previous job: ' : 'Current job: ') + location.job_id)
            );
          }

          if (location.at) {
            card.append(
              el('p', (location.source === 'LAST_COMPLETED_JOB' ? 'Completed: ' : 'Updated: ') +
                new Date(location.at)
                  .toLocaleString('en-US', {
                    timeZone: 'America/New_York'
                  }) + ' ET'
              )
            );
          }

          if (approximate) {
            const warning = el(
              'p',
              'Approximate location — distance and ETA are estimates'
            );

            warning.style.color = '#d0bd94';
            card.append(warning);
          }
        }

        card.append(
          el('p', 'Estimated location — not live GPS')
        );

        card.append(button('Assign to ' + r.name, () => chooseRoute(r)));

        output.append(card);
      });

      if (comparison.length) {
        const other = el('section');
        other.append(el('h3', 'Other online technicians'));
        for (const route of comparison) {
          const card = el('div');
          card.className = 'route-technician route-comparison';
          card.dataset.group = routeTechGroup(route.name);
          const title = el('h4', route.name + (isOutOfArea(route.eta_minutes) ? ' · OOA' : ''));
          title.className = 'route-technician-name';
          title.dataset.group = routeTechGroup(route.name);
          const approximate = route.location.accuracy === 'APPROXIMATE' || destination.accuracy === 'APPROXIMATE' ? '~' : '';
          card.append(
            title,
            el('p', 'Distance: ' + approximate + route.miles.toFixed(2) +
              ' miles · Driving ETA: ' + approximate + route.eta_minutes + ' min'),
            el('p', 'Starting location: ' + route.location.matched_address)
          );
          if (route.canAssignManually) {
            card.append(button('Assign to ' + route.name, () => chooseRoute(route)));
          }
          other.append(card);
        }
        output.append(other);
      }

      skipped.forEach(s => {
        const warning = el('p', 'Skipped: ' + s.message);
        warning.style.color = '#d0bd94';
        output.append(warning);
      });

    } catch (e) {
      const warning = el('div');

      warning.style.cssText =
        'margin-top:12px;padding:14px;' +
        'border:1px solid #d0bd94;' +
        'border-radius:8px;color:#e4d1ac;';

      warning.append(
        el('h3', 'Smart Dispatch could not calculate'),
        el('p', e.message),
        el('p', 'Requested address: ' + job.address)
      );

      output.replaceChildren(warning);

    } finally {
      btn.disabled = false;
    }
  });

  btn.classList.add('primary-action');
  panel.append(btn, output);
  if (!technicianSelect) btn.click();
  return panel;
}

/* NEW JOB FORM */

let intakeKey = '';
let intakeDraft = {};

function rememberIntake(draft) {
  intakeDraft = draft;
  if (!intakeKey) return;
  try {
    if (draft.message) sessionStorage.setItem(intakeKey, JSON.stringify(draft));
    else sessionStorage.removeItem(intakeKey);
  } catch { /* The in-memory draft still survives tab navigation. */ }
}

function matchingDispatchTicket(draft, records) {
  const ticket = raw => String(raw || '').match(/^\s*N[ \t]*:[ \t]*#?([\w-]+)[ \t]*$/im)?.[1].toLowerCase();
  const reference = ticket(draft.raw_message);
  const address = rosterAddressKey(draft.address);
  const digits = phone => String(phone || '').replace(/\D/g, '');
  const phone = digits(draft.customer_phone);
  if (!reference || !address || !phone) return null;
  return records.find(other => !terminalStatuses.includes(other.status) &&
    reference === ticket(other.raw_message) && address === rosterAddressKey(other.address) &&
    phone === digits(other.customer_phone) && jobKind(draft.job_type) === jobKind(other.job_type));
}

function renderNewJob(container) {
  const s = el('section');
  s.className = 'intake-panel';
  s.append(el('h2', 'New job'));

  const raw = el('textarea');
  raw.rows = 6;
  raw.value = intakeDraft.message || '';
  raw.placeholder = 'Paste company message';
  raw.setAttribute('aria-label', 'Company message');

  const duplicateNotice = el('div');
  duplicateNotice.className = 'rule-office';
  duplicateNotice.setAttribute('role', 'alert');
  duplicateNotice.hidden = true;
  const reviewMessage = () => {
    const message = raw.value;
    if (!message.trim()) throw Error('Paste a company message first.');
    const p = parse(message);

    s.querySelector('.job-review')?.remove();

    const f = el('section');
    f.className = 'job-review';
    const details = el('details');
    details.append(el('summary', 'Edit job details'));

    const co = select(
      [
        ['', 'Select company'],
        ...companies.map(x => [
          x.id,
          companyName(x.name)
        ])
      ],
      companies.find(x =>
        companyName(x.name).toLowerCase() ===
        p.company.toLowerCase()
      )?.id || ''
    );

    const fields = {
      external_job_id: field(details, 'Job ID', p.id),
      address: field(details, 'Address', p.address),
      job_type: field(details, 'Service', p.type),
      customer_name: field(details, 'Customer', p.name),
      customer_phone: field(details, 'Phone', p.phone),
      apartment: field(details, 'Unit', p.apt),
      car_model: field(details, 'Vehicle', p.car)
    };

    const companyLabel = el('label', 'Company ');
    companyLabel.append(co);
    details.insertBefore(companyLabel, details.children[1]);

    fields.quoted_price = field(details, 'Quoted price', p.price);
    fields.dispatch_notes = field(details, 'Notes', p.notes);

    if (intakeDraft.review && intakeDraft.message === message) {
      co.value = intakeDraft.review.company || co.value;
      for (const [key, input] of Object.entries(fields)) {
        input.value = intakeDraft.review.fields[key] ?? input.value;
      }
    }
    let approval = intakeDraft.review?.approval || null;
    const approvalKey = () => JSON.stringify([co.value, fields.external_job_id.value,
      fields.job_type.value, fields.car_model.value]);
    function rememberReview() {
      rememberIntake({ message, review: {
        company: co.value, approval,
        fields: Object.fromEntries(Object.entries(fields).map(([key, input]) => [key, input.value]))
      } });
    }
    f.addEventListener('input', rememberReview);
    f.addEventListener('change', rememberReview);
    rememberReview();
    const required = [[co, 'Company'], [fields.external_job_id, 'Job ID'],
      [fields.address, 'Address'], [fields.job_type, 'Service']];
    const missingFields = () => required.filter(([input]) => !input.value.trim());
    const quickFields = el('div');
    for (const [input] of missingFields()) quickFields.append(input.parentElement);
    f.append(quickFields);

    const addressNotice = el('p', 'Street-level routing · The customer can give the house number directly to the technician.');
    addressNotice.className = 'rule-office';
    const showAddressNotice = () => { addressNotice.hidden = hasStreetNumber(fields.address.value); };
    fields.address.addEventListener('input', showAddressNotice);
    showAddressNotice();
    f.append(addressNotice);

    const intakeCheck = el('div');
    const estimates = el('div');
    const selected = el('p');
    selected.hidden = true;
    selected.setAttribute('aria-live', 'polite');
    let chosen = null;
    const choose = route => {
      if (save.disabled) return;
      chosen = route;
      selected.hidden = !route;
      selected.textContent = route ? route.name + ' selected' : '';
      save.textContent = route ? 'Assigning to ' + route.name + '…' : 'Save new job';
      if (route) save.click();
    };
    let comparisonJobs = jobs;
    const showEstimates = () => {
      choose(null);
      const draft = {
        external_job_id: fields.external_job_id.value.trim(),
        address: fields.address.value.trim(),
        job_type: fields.job_type.value.trim(),
        car_model: fields.car_model.value.trim()
      };
      intakeCheck.replaceChildren();
      const candidate = { ...draft, company_id: co.value, raw_message: message,
        customer_phone: fields.customer_phone.value, apartment: fields.apartment.value };
      const match = matchingDispatchTicket(candidate, comparisonJobs) || comparisonJobs.find(other =>
        !terminalStatuses.includes(other.status) && co.value && other.company_id === co.value &&
        draft.external_job_id && other.external_job_id.trim().toLowerCase() === draft.external_job_id.toLowerCase());
      const possible = match ? [] : duplicateCandidates(candidate, comparisonJobs);
      duplicateNotice.replaceChildren();
      if (match) duplicateNotice.append(el('div', 'Duplicate job · ' + match.external_job_id));
      for (const other of possible) {
        duplicateNotice.append(
          el('div', 'Possible duplicate · ' + other.external_job_id),
          el('div', 'Reason: ' + duplicateReason(candidate, other))
        );
      }
      duplicateNotice.hidden = !duplicateNotice.childElementCount;
      save.disabled = Boolean(match);
      if (match) {
        estimates.replaceChildren();
        return;
      }
      const missing = missingFields();
      if (missing.length) {
        for (const [input] of missing) quickFields.append(input.parentElement);
        save.disabled = true;
        estimates.replaceChildren();
        return;
      }
      const rule = dispatchRule(draft);
      if (approval && (approval.key !== approvalKey() || rule?.code !== 'ASK_OFFICE')) {
        approval = null;
        rememberReview();
      }
      if (rule?.code === 'ASK_COMPANY') {
        intakeCheck.append(el('p', 'ASK COMPANY · ' + rule.reason));
        const vehicle = field(intakeCheck, 'Vehicle year, make and model', draft.car_model);
        intakeCheck.append(button('Apply vehicle details', () => {
          fields.car_model.value = vehicle.value.trim();
          rememberReview();
          showEstimates();
        }));
      }
      if (rule?.code === 'ASK_OFFICE') {
        intakeCheck.append(el('p', 'ASK OFFICE · ' + rule.reason));
        if (approval) {
          draft.office_approved = true;
          draft.office_technician_id = approval.technician;
          intakeCheck.append(el('p', 'Office approved'), button('Edit approval', () => {
            approval = null;
            rememberReview();
            showEstimates();
          }));
        } else {
          const label = el('label', 'Technician named by Office (optional) ');
          const named = select([['', 'Office did not name a technician'], ...techs
            .filter(t => t.active && (!requiredTechnicians(draft) || qualified(t, draft, true)))
            .map(t => [t.id, t.name])], '');
          label.append(named);
          intakeCheck.append(label, button('Record Office approval', () => {
            approval = { key: approvalKey(), technician: named.value || null };
            rememberReview();
            showEstimates();
          }));
        }
      }
      if (!draft.address || !draft.job_type) {
        estimates.replaceChildren(el('p', 'Enter an address and service to find technicians.'));
        return;
      }
      estimates.replaceChildren(createSmartDispatchPanel(draft, null, choose));
    };
    details.open = false;
    f.append(intakeCheck, estimates, details, selected);
    for (const input of [co, fields.customer_phone, fields.apartment, fields.external_job_id, fields.address, fields.job_type, fields.car_model]) {
      input.addEventListener('change', showEstimates);
    }
    const save = button('Save new job', async () => {
      const route = chosen;
      const j = Object.fromEntries(
        Object.entries(fields).map(([k, v]) => [
          k,
          v.value.trim()
        ])
      );

      const missing = missingFields();
      if (missing.length) {
        showEstimates();
        missing[0][0].focus();
        throw Error('Enter ' + missing.map(([, label]) => label).join(', '));
      }

      if (approval?.key === approvalKey() && dispatchRule(j)?.code === 'ASK_OFFICE') {
        j.office_approved = true;
        j.office_technician_id = approval.technician;
      }
      j.company_id = co.value;
      j.raw_message = message;
      const latest = await loadJobs();
      const match = matchingDispatchTicket(j, latest);
      if (match) {
        comparisonJobs = latest;
        showEstimates();
        throw Error('Duplicate · Already open as ' + match.external_job_id);
      }
      const exact = latest.find(x => !terminalStatuses.includes(x.status) && x.company_id === j.company_id &&
        x.external_job_id.trim().toLowerCase() === j.external_job_id.toLowerCase());
      if (exact) throw Error('This originating company job ID already exists.');
      if (dispatchRule(j)?.code === 'HOLD') j.status = 'ON_HOLD';
      j.duplicate_review = 'PENDING';

      const submitted = JSON.stringify(intakeDraft);
      const [inserted] = check(await db.from('jobs').insert(j).select('id'));
      if (JSON.stringify(intakeDraft) === submitted) rememberIntake({});
      let notice = 'New job saved successfully';
      if (route) {
        try {
          const currentJobs = await loadJobs();
          const saved = currentJobs.find(job => job.id === inserted.id);
          if (!saved || saved.status !== 'NEW') throw Error('Job is unavailable for assignment.');
          if (duplicateCandidates(saved, currentJobs).length) {
            throw Error('Possible duplicate found. Review the match before assigning.');
          }
          if (!eligibleTechnicians(saved).some(t => t.id === route.id)) {
            throw Error('Technician is no longer eligible.');
          }
          await updateJob(saved, {
            technician_id: route.id, status: 'ASSIGNED', duplicate_review: 'CLEAR',
            assigned_at: new Date().toISOString(), completed_at: null
          });
          notice = 'Job saved and assigned to ' + route.name;
        } catch (error) {
          notice = 'Job saved. Assignment could not be confirmed. ' + error.message;
        }
      }
      await load();
      msg(notice);
    });
    f.append(save);
    showEstimates();

    s.append(f);
    loadJobs().then(latest => {
      if (!f.isConnected || raw.value !== message) return;
      const previous = duplicateNotice.textContent;
      const probe = { raw_message: message, company_id: co.value,
        external_job_id: fields.external_job_id.value.trim(), address: fields.address.value,
        customer_phone: fields.customer_phone.value, job_type: fields.job_type.value,
        apartment: fields.apartment.value, car_model: fields.car_model.value };
      comparisonJobs = latest;
      if (previous || duplicateCandidates(probe, latest).length || matchingDispatchTicket(probe, latest)) showEstimates();
    }).catch(() => {}); // Saving also checks the latest jobs before insertion.
  };

  s.append(raw, duplicateNotice, button('Find technicians', reviewMessage));
  raw.addEventListener('input', () => {
    duplicateNotice.hidden = true;
    rememberIntake({ message: raw.value });
    s.querySelector('.job-review')?.remove();
  });
  raw.addEventListener('paste', () => setTimeout(() => {
    if (raw.isConnected && raw.value.trim() && !s.querySelector('.job-review')) reviewMessage();
  }, 0));

  container.append(s);
  if (intakeDraft.review && raw.value) reviewMessage();
}

/* JOB CARDS */

const cancellationReasons = [
  ['CX_NA', 'CX NA · Customer did not answer'],
  ['NO_HELP_NEEDED', 'Customer no longer needs help'],
  ['OTHER_COMPANY', 'Customer called another company'],
  ['OOA', 'OOA · Out of Area'],
  ['OTHER', 'Other reasons']
];

async function reopenCancelledJob(job) {
  const available = eligibleTechnicians(job).some(t => t.id === job.technician_id);
  await updateJob(job, {
    status: !job.technician_id ? 'NEW' : available ? 'ASSIGNED' : 'ON_HOLD'
  });
  await load();
  msg(job.technician_id ? 'Job reopened. Send the update to the original technician.' : 'Job reopened for assignment.');
}

async function setJobStatus(job, status, reason = '', schedule = '') {
  if ((active.includes(status) || status === 'COMPLETED') &&
      (!active.includes(job.status) || !job.technician_id ||
       job.duplicate_review !== 'CLEAR' || blocksDispatch(job))) {
    throw Error('Resolve dispatch checks and assign a technician first.');
  }
  if (job.status === 'ASSIGNED' && ['ON_THE_WAY', 'ON_SITE', 'IN_PROGRESS', 'COMPLETED'].includes(status)) {
    throw Error('Record K before advancing the job.');
  }
  if (status === 'CANCELLED' && !cancellationReasons.some(([code]) => code === reason)) {
    throw Error('Select a cancellation reason.');
  }
  if (status === 'SCHEDULED' && (!/T.*(?:Z|[+-]\d\d:\d\d)$/.test(schedule) ||
      !Number.isFinite(Date.parse(schedule)))) throw Error('Enter a scheduled time with a UTC offset.');
  const values = {
    status,
    completed_at: status === 'COMPLETED' ? new Date().toISOString() : null
  };
  if (status === 'NEW' && job.technician_id) values.technician_id = null;
  if (status === 'NO_ANSWER' && job.status !== status) values.company_notified_at = null;
  if (status === 'CANCELLED') values.cancellation_reason = reason;
  if (status === 'SCHEDULED') values.scheduled_at = new Date(schedule).toISOString();
  await updateJob(job, values);
  await load();
  msg('Status updated');
}

function addJobDetails(card, job, rule) {
  const details = el('details');
  details.append(el('summary', 'Job details and dispatch checks'));
  const address = job.status === 'NEW' ? field(details, 'Job address', job.address) : null;
  const vehicle = field(details, 'Vehicle year, make and model', job.car_model || '');
  const notes = field(details, 'Dispatch notes', job.dispatch_notes || '');
  const remaining = field(details, 'Estimated remaining minutes', job.remaining_minutes ?? '');
  remaining.type = 'number';
  remaining.min = '0';
  remaining.max = '720';
  const area = select([['', 'From address'], ['NEWARK', 'Newark'], ['NEWARK_NORTH', 'Newark north'],
    ['NEWARK_SOUTH', 'Newark south'], ['LYNDHURST', 'Lyndhurst area'],
    ['NEW_YORK', 'New York area'], ['SOUTH', 'South Jersey'], ['OTHER', 'Other']], job.dispatch_area || '');
  const areaLabel = el('label', 'Routing area ');
  areaLabel.append(area);
  details.append(areaLabel);
  details.append(button('Save job details', async () => {
    const model = vehicle.value.trim();
    const updatedAddress = address?.value.trim();
    if (address && !updatedAddress) throw Error('Enter the job address.');
    const minutes = remaining.value === '' ? null : Number(remaining.value);
    if (minutes !== null && (!Number.isInteger(minutes) || minutes < 0 || minutes > 720)) {
      throw Error('Enter remaining minutes between 0 and 720.');
    }
    await updateJob(job, {
      ...(address && updatedAddress !== job.address
        ? { address: updatedAddress, duplicate_review: 'PENDING' } : {}),
      car_model: model, dispatch_notes: notes.value.trim(), remaining_minutes: minutes,
      dispatch_area: area.value || null,
      office_approved: model === (job.car_model || '') && job.office_approved,
      office_technician_id: model === (job.car_model || '') ? job.office_technician_id || null : null
    });
    await load();
  }));
  if (rule?.code === 'ASK_OFFICE' && !job.technician_id) {
    const techLabel = el('label', 'Technician named by Office (optional) ');
    const officeTech = select([['', 'Office did not name a technician'], ...techs
      .filter(t => t.active && (!requiredTechnicians(job) || qualified(t, job, true)))
      .map(t => [t.id, t.name])], job.office_technician_id || '');
    techLabel.append(officeTech);
    details.append(techLabel, button(job.office_approved ? 'Update Office instructions' : 'Record Office approval', async () => {
      await updateJob(job, { office_approved: true, office_technician_id: officeTech.value || null });
      await load();
    }));
  }
  if (rule?.code === 'HOLD') {
    details.append(button('Record ownership verified', async () => {
      await updateJob(job, { ownership_verified: true });
      await load();
    }));
  }
  card.append(details);
  return details;
}

function renderJob(container, j) {
  const a = el('article');
  a.className = 'job-card';
  a.dataset.status = j.status;
  const header = el('header');
  const title = el('div');
  title.append(el('h2', j.external_job_id + ' · ' + j.job_type), el('p', j.address));
  const technician = techs.find(t => t.id === j.technician_id);
  if (technician) a.dataset.techGroup = routeTechGroup(technician.name);
  const state = el('p', j.status + ' · ' + (technician?.name || 'Unassigned'));
  state.className = 'job-state';
  header.append(title, state);
  a.append(header);
  if (j.handoff_at) a.append(el('p', 'Previous shift handoff'));

  const closed = terminalStatuses.includes(j.status);
  const rule = dispatchRule(j);
  const eligible = eligibleTechnicians(j);
  if (j.status === 'CANCELLED') {
    const reason = cancellationReasons.find(([code]) => code === j.cancellation_reason)?.[1] || j.cancellation_reason;
    if (reason) a.append(el('p', 'Cancellation reason: ' + reason));
    a.append(button('Customer requested service again', () => reopenCancelledJob(j)));
    container.append(a);
    return;
  }
  const reactivatedHold = j.status === 'ON_HOLD' && j.reopened_at && j.technician_id;
  if (j.reopened_at && !closed) {
    a.append(el('p', reactivatedHold
      ? 'Customer requested service again · awaiting original technician availability'
      : 'Customer requested service again'));
    const contact = techs.find(t => t.id === j.technician_id)?.whatsapp_phone;
    if (contact) {
      const link = el('a', 'Send update in WhatsApp');
      link.href = 'https://wa.me/' + encodeURIComponent(contact) + '?text=' + encodeURIComponent(dispatchMessage(j));
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      a.append(link);
    }
  }
  if (reactivatedHold && eligible.some(t => t.id === j.technician_id)) {
    a.append(button('Reactivate with original technician', async () => {
      await updateJob(j, { status: 'ASSIGNED' });
      await load();
    }));
  }
  if (isUrgent(j) && !closed) {
    a.classList.add('urgent-job');
    const urgent = el('span', 'Urgent lockout');
    urgent.className = 'urgency';
    a.append(urgent);
  }
  if (rule) {
    const approved = rule.code === 'ASK_OFFICE' && j.office_approved;
    const notice = el('p', rule.code.replaceAll('_', ' ') + ' · ' + rule.reason + (approved ? ' · approved' : ''));
    notice.className = approved ? 'rule-approved' :
      rule.code === 'DEALER_ONLY' ? 'rule-dealer' : 'rule-office';
    a.append(notice);
  }
  if (!closed && j.office_approved && j.office_technician_id) {
    const recommended = techs.find(t => t.id === j.office_technician_id);
    a.append(el('p', 'Office designated: ' + (recommended?.name || 'Technician') +
      (j.status === 'NEW' && !eligible.length ? ' · unavailable for assignment' : '')));
  } else if (j.status === 'NEW' && !blocksDispatch(j) && !eligible.length &&
      jobKind(j.job_type) !== 'REKEY') {
    a.append(el('p', 'No available technician with a matching skill.'));
  }
  if (!closed && jobKind(j.job_type) === 'REKEY') {
    a.append(el('p', eligible.length ? 'Rekey · Amir, Ben or Osher' :
      'ASK OFFICE · Amir, Ben and Osher are unavailable. Keep job open.'));
  }
  const incompleteAddress = j.status === 'NEW' && !hasStreetNumber(j.address);
  if (incompleteAddress) {
    const notice = el('p', 'Street-level routing · ETA is approximate. The customer can give the house number directly to the technician.');
    notice.className = 'rule-office';
    a.append(notice);
  }
  const details = closed ? null : addJobDetails(a, j, rule);
  if (incompleteAddress) {
    a.append(button('Edit job address', () => {
      details.open = true;
      details.querySelector('input').focus();
    }));
  }
  const m = duplicateCandidates(j, jobs);

  if (m.length) {
    a.append(
      el('p',
        'Possible duplicate: ' +
        m.map(x =>
          x.external_job_id + ' / ' + x.address
        ).join('; ')
      )
    );
  }

  if (!closed && m.length && j.duplicate_review !== 'CLEAR') {
    a.append(button('Reviewed — not duplicate', async () => {
      if (!confirm('Confirm this is a distinct job?')) {
        return;
      }

      await updateJob(j, { duplicate_review: 'CLEAR' });

      await load();
    }));
  }

  if (!closed && m.length && !active.includes(j.status)) {
    const dup = select(
      m.map(x => [x.id, x.external_job_id]),
      m[0].id
    );

    a.append(
      dup,
      button('Mark duplicate', async () => {
        await updateJob(j, {
          status: 'DUPLICATE',
          duplicate_review: 'DUPLICATE',
          duplicate_of: dup.value,
          completed_at: null
        });

        await load();
      })
    );
  }

  const ts = select(
    [
      ['', 'Select eligible technician'],
      ...eligible.map(t => [
        t.id,
        t.name + ' · ' + workload(t.id) + ' active'
      ])
    ],
    j.technician_id || ''
  );

  ts.setAttribute('aria-label', 'Eligible technician');
  const assignButton = button('Assign', async () => {
    const technicianId = ts.value;
    if (!technicianId) throw Error('Select an eligible technician.');

    if (j.duplicate_review !== 'CLEAR') {
      const currentJobs = await loadJobs();
      if (duplicateCandidates(j, currentJobs).length) {
        await load();
        throw Error('Possible duplicate found. Review the match before assigning.');
      }
    }

    if (!eligibleTechnicians(j).some(t => t.id === technicianId)) {
      throw Error('Technician is not eligible');
    }

    if (
      m.some(x => active.includes(x.status)) &&
      !confirm('Matching active job exists. Confirm distinct service?')
    ) {
      return;
    }

    if (['SCHEDULED', 'POSTPONED', 'ON_HOLD', 'NO_ANSWER'].includes(j.status)) {
      throw Error('Return job to NEW before assigning.');
    }
    if (active.includes(j.status)) throw Error('Return job to NEW before reassigning.');
    await updateJob(j, {
      technician_id: technicianId, status: 'ASSIGNED', duplicate_review: 'CLEAR',
      assigned_at: new Date().toISOString(), completed_at: null
    });

    await load();
    msg('Technician assigned successfully');
  });

  if (!closed) {
    assignButton.classList.add('primary-action');
    assignButton.disabled = !eligible.length || j.status !== 'NEW';
    ts.disabled = assignButton.disabled;
    const assignment = el('div');
    assignment.className = 'job-controls';
    assignment.append(ts, assignButton);
    if (j.status === 'NEW') a.append(assignment);
    if (j.status === 'SCHEDULED' && j.scheduled_at) {
      const reminder = el('p', 'Scheduled for ' + new Date(j.scheduled_at).toLocaleString('en-US', {
        timeZone: 'America/New_York'
      }) + ' ET');
      reminder.dataset.scheduled = j.scheduled_at;
      a.append(reminder);
    }

    const actions = el('div');
    actions.className = 'job-controls';
    if (j.status === 'ASSIGNED') actions.append(button('Accepted · K', () => setJobStatus(j, 'ACCEPTED')));
    if (j.status === 'ACCEPTED') actions.append(button('On the way', () => setJobStatus(j, 'ON_THE_WAY')));
    if (['ACCEPTED', 'ON_THE_WAY', 'ON_SITE', 'IN_PROGRESS'].includes(j.status)) {
      actions.append(button('Completed', () => setJobStatus(j, 'COMPLETED')));
    }

    const cancellation = el('div');
    cancellation.className = 'job-controls';
    cancellation.hidden = true;
    const reason = select([['', 'Choose reason'], ...cancellationReasons], '');
    const reasonLabel = el('label', 'Cancellation reason ');
    reasonLabel.append(reason);
    cancellation.append(reasonLabel, button('Confirm cancellation',
      () => setJobStatus(j, 'CANCELLED', reason.value)));
    const cancel = button('Cancel job', () => {
      cancellation.hidden = !cancellation.hidden;
      cancel.setAttribute('aria-expanded', String(!cancellation.hidden));
      if (!cancellation.hidden) reason.focus();
    });
    cancel.setAttribute('aria-expanded', 'false');
    actions.append(cancel);
    a.append(actions, cancellation);

    if (details) {
      if (active.includes(j.status) || reactivatedHold) details.append(createWhatsAppButton(j));
      if (!reactivatedHold) {
        const extra = ['NO_ANSWER', 'POSTPONED', 'SCHEDULED', 'ON_HOLD'];
        if (j.status !== 'NEW') extra.push('NEW');
        if (['ON_THE_WAY', 'ON_SITE'].includes(j.status)) {
          if (j.status === 'ON_THE_WAY') extra.push('ON_SITE');
          extra.push('IN_PROGRESS');
        }
        const status = select([['', 'Select action'], ...extra.filter(value => value !== j.status)
          .map(value => [value, value === 'NO_ANSWER' ? 'Waiting for customer (NA)' : value])], '');
        const statusLabel = el('label', 'Other status ');
        statusLabel.append(status);
        details.append(statusLabel);
        const schedule = field(details, 'Scheduled time with UTC offset', j.scheduled_at || '');
        schedule.parentElement.hidden = true;
        status.onchange = () => { schedule.parentElement.hidden = status.value !== 'SCHEDULED'; };
        details.append(button('Apply other status', async () => {
          if (!status.value) throw Error('Select a status.');
          await setJobStatus(j, status.value, '', schedule.value.trim());
        }));
      }
    }
    if (j.status === 'ASSIGNED') {
      const reminder = el('p', 'K overdue · follow up with technician via WhatsApp');
      reminder.dataset.confirmation = j.id;
      reminder.hidden = !confirmationDue(j);
      a.append(reminder);
      const contact = techs.find(t => t.id === j.technician_id)?.whatsapp_phone;
      if (contact) {
        const link = el('a', 'Open technician WhatsApp');
        link.href = 'https://wa.me/' + encodeURIComponent(contact);
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        a.append(link);
      }
    }
    if (j.status === 'NO_ANSWER') {
      a.append(el('p', j.company_notified_at ? 'Company notified' : 'Notify originating company · technician released'));
      if (!j.company_notified_at) a.append(button('Mark company notified', async () => {
        await updateJob(j, { company_notified_at: new Date().toISOString() });
        await load();
      }));
    }
    if (j.status === 'NEW' && onlineTechnicians().length) {
      a.append(createSmartDispatchPanel(j, ts, route => {
        if (route && !assignButton.disabled) assignButton.click();
      }));
    }
  }

  container.append(a);
}

/* JERSEY PASS STYLES */

const jerseyStyles = el('style');

jerseyStyles.textContent = `
  .jersey-board {
    display:grid;
    grid-template-columns:repeat(2,minmax(0,1fr));
    gap:8px;
    align-items:start;
  }

  .jersey-board .tech-group {
    min-width:0;
  }

  .jersey-board .group-heading {
    display:block;
    padding:7px;
    margin-bottom:5px;
    border-radius:10px;
    font-size:16px;
    font-weight:700;
  }

  .jersey-board .green-group .group-heading {
    background:#173c2b;
    color:#86efac;
  }

  .jersey-board .yellow-group .group-heading {
    background:#3d341b;
    color:#fde68a;
  }

  .jersey-board .group-description {
    font-size:11px;
    opacity:.8;
    margin-top:4px;
    font-weight:400;
  }

  .jersey-board .tech-card {
    padding:7px;
    margin-bottom:5px;
    border:1px solid #334155;
    border-radius:10px;
    min-width:0;
    transition:background-color .2s ease,border-color .2s ease;
  }

  .jersey-board .tech-card.green {
    background:#14251f;
    border-color:#294b38;
    border-left:4px solid #4ade80;
  }

  .jersey-board .tech-card.yellow {
    background:#28251c;
    border-color:#51472a;
    border-left:4px solid #facc15;
  }

  .jersey-board .tech-card.other {
    background:#141e2e;
  }

  .jersey-board .tech-card-header {
    display:flex;
    align-items:center;
    justify-content:space-between;
    gap:8px;
    flex-wrap:wrap;
    margin-bottom:4px;
  }

  .jersey-board .tech-name {
    font-size:16px;
    font-weight:700;
  }

  .jersey-board .green .tech-name {
    color:#86efac;
  }

  .jersey-board .yellow .tech-name {
    color:#fde68a;
  }

  .jersey-board .tech-address {
    background:#101827;
    color:#e2e8f0;
    border-radius:7px;
    font-size:13px;
    margin:3px 0;
    padding:6px;
    line-height:1.5;
    overflow-wrap:anywhere;
  }

  .jersey-board .tech-special {
    color:#86efac;
    font-size:12px;
    margin:2px 0 4px;
  }

  .jersey-board .tech-meta {
    color:#94a3b8;
    font-size:11px;
    line-height:1.35;
  }

  .jersey-board .tech-status {
    font-size:10px;
    padding:5px 8px;
    border-radius:6px;
    font-weight:700;
  }

  .jersey-board .status-available {
    color:#86efac;
    background:#14532d;
  }

  .jersey-board .status-busy {
    color:#93c5fd;
    background:#1e3a5f;
  }

  .jersey-board .status-off {
    color:#fca5a5;
    background:#482525;
  }

  .jersey-board .status-pending {
    color:#fde68a;
    background:#493b1c;
  }

  .jersey-board details {
    margin-top:5px;
    border-top:1px solid #ffffff15;
    padding-top:4px;
  }

  .jersey-board summary {
    cursor:pointer;
    color:#94a3b8;
    font-size:12px;
  }

  .jersey-board label {
    display:block;
    margin:4px 0;
    font-size:12px;
  }

  .jersey-board input,
  .jersey-board select {
    width:100%;
    font-size:12px;
    padding:4px 6px;
  }

  .jersey-board button {
    font-size:12px;
    padding:5px 9px;
  }

  .jersey-board .tech-card.unavailable {
    background:#391b20 !important;
    border:1px solid #7f1d1d !important;
    border-left:4px solid #ef4444 !important;
  }

  .jersey-board .tech-card.unavailable .tech-name {
    color:#f87171 !important;
  }

  .jersey-board .tech-card.unavailable .tech-status {
    color:#fecaca !important;
    background:#7f1d1d !important;
  }

  .jersey-board .tech-card.unavailable .tech-address {
    background:#2b151a !important;
    color:#fecaca !important;
  }

  .jersey-board .tech-card.unavailable .tech-meta,
  .jersey-board .tech-card.unavailable .tech-special,
  .jersey-board .tech-card.unavailable summary {
    color:#fca5a5 !important;
  }

  .jersey-board .tech-card.unavailable details {
    border-top-color:#7f1d1d !important;
  }

  .jersey-board .tech-card.unavailable label {
    color:#fecaca;
  }

  .jersey-board .tech-card.unavailable input,
  .jersey-board .tech-card.unavailable select {
    background:#2b151a;
    border-color:#7f1d1d;
    color:#fecaca;
  }

  .jersey-board .current-jobs {
    padding:5px;
    margin:4px 0;
  }

  .jersey-board .tech-work-status {
    display:flex;
    align-items:center;
    gap:6px;
  }

  .jersey-board .tech-work-status select {
    flex:1;
    margin:0;
    min-width:0;
  }

  .jersey-board .tech-locations {
    display:grid;
    grid-template-columns:repeat(auto-fit,minmax(min(155px,100%),1fr));
    gap:6px;
    margin:4px 0;
  }

  .jersey-board .current-jobs li + li {
    margin-top:4px;
  }

  .jersey-board .current-job-action {
    display:flex;
    flex-wrap:wrap;
    align-items:center;
    gap:6px;
  }

  @media(max-width:700px) {
    .jersey-board {
      grid-template-columns:1fr;
    }
  }
`;

document.head.append(jerseyStyles);

/* TECHNICIAN STATUS */

function isTechnicianWorking(t, r) {
  return !!t && technicianAvailable(t, r);
}

function jerseyStatus(t, r) {
  if (!t) {
    return ['NOT CONFIGURED', 'status-off'];
  }

  if (!t.active) {
    return ['INACTIVE', 'status-off'];
  }

  const status = normalizedRosterStatus(
    loadedDate === date() ? r : null
  );

  if (status === 'WORKING' && !technicianAvailable(t, r)) {
    return ['STARTING LATER', 'status-off'];
  }
  if (status === 'WORKING') {
    return workload(t.id) > 0
      ? ['BUSY', 'status-busy']
      : ['AVAILABLE', 'status-available'];
  }

  return [
    status === 'DAY_OFF' ? 'DAY OFF' : 'SLEEPING',
    'status-off'
  ];
}

function technicianSortPriority(t) {
  if (!t) return 3;

  const r = roster.find(
    x => x.technician_id === t.id
  );

  if (!isTechnicianWorking(t, r)) return 2;
  if (workload(t.id) > 0) return 1;

  return 0;
}

function getSortedGroupTechnicians(group) {
  return group.names.map((name, index) => {
    const technician = techs.find(t =>
      String(t.name).trim().toLowerCase() ===
      name.toLowerCase()
    );

    return {
      name,
      technician,
      originalIndex: index,
      priority: technicianSortPriority(technician)
    };
  }).sort((a, b) =>
    a.priority - b.priority ||
    a.originalIndex - b.originalIndex
  );
}

function meta(text) {
  const node = el('div', text);
  node.className = 'tech-meta';
  return node;
}

function addressBox(text) {
  const node = el('div', text);
  node.className = 'tech-address';
  return node;
}

function completedToday(t) {
  return jobs.filter(j =>
    j.technician_id === t.id &&
    j.status === 'COMPLETED' &&
    j.completed_at &&
    Number.isFinite(Date.parse(j.completed_at)) &&
    date(new Date(j.completed_at)) === date()
  ).length;
}

function applyAvailabilityColor(card, t, r) {
  card.classList.toggle(
    'unavailable',
    !isTechnicianWorking(t, r)
  );
}

function addTechnicianSpecialty(card, name) {
  const normalizedName =
    String(name).trim().toLowerCase();

  let specialty = '';

  if (normalizedName === 'amir') {
    specialty = 'Honda & Toyota Keys';
  }

  if (normalizedName === 'yuval') {
    specialty = 'Lockouts Only';
  }

  if (specialty) {
    const special = el('div', specialty);
    special.className = 'tech-special';
    card.append(special);
  }
}

/* TECHNICIAN CARD HEADER */

function jerseyCardHeader(t, type, name) {
  const card = el('div');
  card.className = 'tech-card ' + type;

  const r = t
    ? roster.find(x => x.technician_id === t.id)
    : null;

  applyAvailabilityColor(card, t, r);

  const header = el('div');
  header.className = 'tech-card-header';

  const title = el('div', name);
  title.className = 'tech-name';

  const [statusText, statusClass] =
    jerseyStatus(t, r);

  const status = el('span', '● ' + statusText);
  status.className = 'tech-status ' + statusClass;

  header.append(title, status);
  card.append(header);

  addTechnicianSpecialty(card, name);

  return card;
}

/* JERSEY BOARD */

function jerseyGroupBoard(container, createCard) {
  const board = el('div');
  board.className = 'jersey-board';

  const displayed = new Set();

  for (const group of groups) {
    const column = el('div');

    column.className =
      'tech-group ' + group.type + '-group';

    const heading = el('div');
    heading.className = 'group-heading';

    const sortedTechnicians =
      getSortedGroupTechnicians(group);

    const availableCount =
      sortedTechnicians.filter(
        item => item.priority === 0
      ).length;

    const busyCount =
      sortedTechnicians.filter(
        item => item.priority === 1
      ).length;

    const sleepingCount =
      sortedTechnicians.filter(item =>
        item.technician?.active &&
        jerseyStatus(
          item.technician,
          roster.find(r =>
            r.technician_id === item.technician.id
          )
        )[0] === 'SLEEPING'
      ).length;

    const offCount =
      sortedTechnicians.filter(item =>
        item.technician?.active &&
        jerseyStatus(
          item.technician,
          roster.find(r =>
            r.technician_id === item.technician.id
          )
        )[0] === 'DAY OFF'
      ).length;

    const inactiveCount =
      sortedTechnicians.filter(item =>
        item.technician && !item.technician.active
      ).length;

    const missingCount =
      sortedTechnicians.filter(
        item => item.priority === 3
      ).length;

    heading.append(
      el('div',
        group.title + ' (' + group.names.length + ')'
      )
    );

    const description = el(
      'div',
      group.description
    );

    description.className = 'group-description';

    const availabilitySummary = el(
      'div',
      availableCount + ' Available' +
      ' · ' + busyCount + ' Busy' +
      ' · ' + sleepingCount + ' Sleeping' +
      ' · ' + offCount + ' Off' +
      (inactiveCount
        ? ' · ' + inactiveCount + ' Inactive' : '') +
      (missingCount
        ? ' · ' + missingCount + ' Not configured' : '')
    );

    availabilitySummary.className =
      'group-description';

    heading.append(
      description,
      availabilitySummary
    );

    column.append(heading);

    for (const item of sortedTechnicians) {
      const name = item.name;
      const t = item.technician;

      if (!t) {
        const missing = jerseyCardHeader(
          null,
          group.type,
          name
        );

        missing.append(
          meta('Not configured in database')
        );

        column.append(missing);
        continue;
      }

      displayed.add(t.id);

      column.append(
        createCard(t, group.type, name)
      );
    }

    board.append(column);
  }

  const otherTechs = techs
    .filter(t => !displayed.has(t.id))
    .sort((a, b) =>
      technicianSortPriority(a) -
      technicianSortPriority(b)
    );

  if (otherTechs.length) {
    const other = el('div');

    other.append(
      el('h2', 'Other technicians')
    );

    for (const t of otherTechs) {
      other.append(
        createCard(t, 'other', t.name)
      );
    }

    board.append(other);
  }

  container.append(board);
}

/* QUICK STATUS */

function createQuickStatus(t, r) {
  const label = el('label', 'Work status');
  label.className = 'tech-work-status';

  const originalStatus = normalizedRosterStatus(
    loadedDate === date() ? r : null
  );

  const st = select(
    jerseyStatus(t, r)[0] === 'BUSY' ? rosterStatuses.map(([value, label]) =>
      [value, value === 'WORKING' ? 'BUSY' : label]) : rosterStatuses,
    originalStatus
  );

  st.disabled = !t.active;

  st.onchange = run(async () => {
    const newStatus = st.value;

    if (loadedDate !== date()) {
      await load();
      throw Error('New work day. Please select status again.');
    }

    if (!rosterStatuses.some(([value]) =>
      value === newStatus
    )) {
      st.value = originalStatus;
      throw Error('Invalid work status');
    }

    st.disabled = true;

    try {
      check(
        await db.from('daily_roster').upsert({
          technician_id: t.id,
          work_date: loadedDate,
          status: newStatus,
          call_again_at: null,
          start_location:
            r?.start_location || t.base_location || '',
          start_time: r?.start_time || null
        }, {
          onConflict: 'technician_id,work_date'
        })
      );

      await load();

      const statusName =
        rosterStatuses.find(([value]) =>
          value === newStatus
        )?.[1];

      msg(t.name + ' — ' + statusName + ' saved');

    } catch (e) {
      st.value = originalStatus;
      throw e;
    } finally {
      st.disabled = !t.active;
    }
  });

  label.append(st);

  return label;
}

/* JERSEY PASS CARDS */

function parseHandoffStops(value) {
  return value.split(/\r?\n/)
    .map(line => line.trim().replace(/^\d+[.)]\s+/, '').trim())
    .filter(Boolean);
}

function jerseyRosterCard(t, type, name) {
  const card = jerseyCardHeader(
    t, type, name
  );

  const r = roster.find(
    x => x.technician_id === t.id
  );

  card.append(createQuickStatus(t, r));

  const location = getTechnicianLocation(t);
  const startingAddress = r?.start_location || t.base_location;
  const handoffStops = r?.handoff_stops || [];

  const locations = el('div');
  locations.className = 'tech-locations';
  if (startingAddress) {
    const start = el('div');
    start.append(meta('STARTING POINT'), addressBox(startingAddress));
    locations.append(start);
  }
  const last = el('div');

  last.append(
    meta('LAST KNOWN LOCATION'),
    addressBox(
      location.address || 'No address available'
    ),
    meta(
      sourceLabels[location.source] ||
      location.source
    )
  );

  if (location.at) {
    last.append(
      meta(
        'Updated: ' +
        new Date(location.at)
          .toLocaleTimeString('en-US', {
            timeZone: 'America/New_York',
            hour: '2-digit',
            minute: '2-digit'
          }) + ' ET'
      )
    );
  }

  locations.append(last);
  card.append(locations);

  const saveStops = async stops => {
    if (loadedDate !== date()) {
      await load();
      throw Error('New work day. Open Current jobs again.');
    }
    if (r) {
      const previous = '{' + handoffStops.map(address =>
        '"' + address.replace(/["\\]/g, '\\$&') + '"'
      ).join(',') + '}';
      const updated = check(await db.from('daily_roster').update({ handoff_stops: stops })
        .eq('technician_id', t.id).eq('work_date', loadedDate)
        .eq('handoff_stops', previous).select('technician_id'));
      if (!updated.length) {
        await load();
        throw Error('Current jobs changed. Review the refreshed list and try again.');
      }
    } else {
      const inserted = check(await db.from('daily_roster').upsert({
        technician_id: t.id, work_date: loadedDate,
        status: normalizedRosterStatus(r), handoff_stops: stops
      }, { onConflict: 'technician_id,work_date', ignoreDuplicates: true }).select('technician_id'));
      if (!inserted.length) {
        await load();
        throw Error('Current jobs changed. Review the refreshed list and try again.');
      }
    }
    await load();
    msg(t.name + ' — current jobs saved');
  };

  const activeJobs = jobs.filter(j =>
    j.technician_id === t.id &&
    active.includes(j.status)
  );

  const currentJobs = el('section');
  currentJobs.className = 'current-jobs';
  currentJobs.append(meta('CURRENT JOBS'));

  const jobAction = job => {
    const line = el('div');
    line.className = 'current-job-action';
    const unassign = button('Remove', async () => {
      if (!confirm('Return job ' + job.external_job_id + ' to Open jobs without a technician?')) return;
      await setJobStatus(job, 'NEW');
      msg('Job ' + job.external_job_id + ' is ready to reassign.');
    });
    unassign.setAttribute('aria-label', 'Remove job ' + job.external_job_id);
    line.append(meta(job.external_job_id + ' · ' + job.job_type + ' · ' + job.status), unassign);
    return line;
  };
  if (handoffStops.length || activeJobs.length) {
    const list = el('ol');
    list.className = 'tech-address';
    list.style.paddingInlineStart = '2rem';
    const displayedJobs = new Set();
    handoffStops.forEach((address, index) => {
      const key = rosterAddressKey(address);
      const matching = activeJobs.filter(j => key && rosterAddressKey(j.address) === key && !displayedJobs.has(j.id));
      matching.forEach(j => displayedJobs.add(j.id));
      const row = el('li');
      const remove = button('Remove', () => saveStops(handoffStops.filter((_, i) => i !== index)));
      remove.setAttribute('aria-label', 'Remove ' + address);
      row.append(el('span', address + ' '), remove);
      for (const j of matching) {
        row.append(jobAction(j));
      }
      list.append(row);
    });
    for (const j of activeJobs.filter(j => !displayedJobs.has(j.id))) {
      const row = el('li', j.address);
      row.append(jobAction(j));
      list.append(row);
    }
    currentJobs.append(list);
  }
  const editStops = el('details');
  editStops.append(el('summary', handoffStops.length ? 'Edit addresses' : 'Add addresses'));
  const stopLabel = el('label', 'One address per line, in order');
  const stopInput = el('textarea');
  stopInput.rows = 3;
  stopInput.style.minHeight = '6rem';
  stopInput.value = handoffStops.join('\n');
  stopLabel.append(stopInput);
  editStops.append(stopLabel, button('Save addresses', () => saveStops(parseHandoffStops(stopInput.value))));
  currentJobs.append(editStops);
  card.append(currentJobs);


  card.append(
    meta(
      'Active: ' + workload(t.id) +
      ' | Completed today: ' + completedToday(t)
    ),
    meta(
      'Start time: ' +
      (r?.start_time
        ? String(r.start_time).slice(0, 5)
        : 'Not confirmed')
    )
  );

  if (r?.status === 'SLEEPING' && t.active) {
    const reminder = el('p', r.wake_called_at ? 'Wake-up call made' : 'Wake-up call pending');
    if (r.call_again_at) {
      reminder.dataset.callAgain = r.call_again_at;
      reminder.textContent = 'Call again at ' + new Date(r.call_again_at).toLocaleTimeString('en-US', {
        timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit'
      }) + ' ET';
    }
    card.append(reminder, button('Record wake-up call', async () => {
      const called = new Date();
      check(await db.from('daily_roster').update({
        wake_called_at: called.toISOString(),
        call_again_at: new Date(called.getTime() + 10 * 60_000).toISOString()
      }).eq('technician_id', t.id).eq('work_date', r.work_date).eq('status', 'SLEEPING'));
      await load();
    }));
  }

  const details = el('details');

  details.append(
    el('summary', 'Morning check-in / Edit')
  );

  const loc = field(
    details,
    'Start location',
    r?.start_location || ''
  );

  loc.placeholder = t.base_location || '';

  const start = field(
    details,
    'Start time',
    String(r?.start_time || '').slice(0, 5)
  );

  start.type = 'time';

  const current = field(details, 'Confirmed current location', r?.current_location || '');
  details.append(
    button('Save check-in', async () => {
      if (loadedDate !== date()) {
        await load();
        throw Error('New work day. Please enter check-in again.');
      }

      check(
        await db.from('daily_roster').upsert({
          technician_id: t.id,
          work_date: loadedDate,
          status: normalizedRosterStatus(r),
          start_location: loc.value.trim(),
          current_location: current.value.trim() || null,
          location_updated_at: current.value.trim() && current.value.trim() !== r?.current_location
            ? new Date().toISOString() : r?.location_updated_at || null,
          start_time: start.value || null
        }, {
          onConflict: 'technician_id,work_date'
        })
      );

      await load();
      msg(t.name + ' — check-in saved');
    })
  );

  card.append(details);

  return card;
}

/* TECHNICIAN SETTINGS */

function jerseySettingsCard(t, type, name) {
  const card = jerseyCardHeader(
    t, type, name
  );

  card.append(
    meta('BASE LOCATION'),
    addressBox(
      t.base_location || 'Not configured'
    ),
    meta(
      'Verified skills: ' +
      ((t.skills || []).join(', ') || 'Not configured')
    )
  );

  const details = el('details');

  details.append(
    el('summary', 'Edit technician settings')
  );

  const sk = field(
    details,
    'Verified skills',
    (t.skills || []).join(', ')
  );

  const base = field(
    details,
    'Base location',
    t.base_location || ''
  );

  const contact = field(details, 'WhatsApp number with country code', t.whatsapp_phone || '');
  contact.type = 'tel';
  const enabled = select([['yes', 'Active'], ['no', 'Inactive']], t.active ? 'yes' : 'no');
  const enabledLabel = el('label', 'Dispatch access ');
  enabledLabel.append(enabled);
  details.append(enabledLabel);

  details.append(
    button('Save technician', async () => {
      const number = contact.value.replace(/[\s()+.-]/g, '');
      if (number && !/^[1-9]\d{7,14}$/.test(number)) throw Error('Enter a valid international phone number.');
      check(
        await db.from('technicians').update({
          skills: sk.value.split(',')
            .map(x => x.trim())
            .filter(Boolean),
          base_location: base.value.trim(),
          whatsapp_phone: number || null,
          active: enabled.value === 'yes'
        }).eq('id', t.id)
      );

      await load();

      msg(t.name + ' — settings saved');
    })
  );

  card.append(details);

  return card;
}

function renderRoster(container) {
  const importPanel = el('details');
  importPanel.append(el('summary', 'Import night schedule'),
    el('p', 'Paste one line per technician as Name | HH:MM or OFF | optional start location. All times are Eastern.'));
  const dateField = field(importPanel, 'Work date', date());
  dateField.type = 'date';
  const input = el('textarea');
  const inputLabel = el('label', 'Schedule rows');
  inputLabel.append(input);
  importPanel.append(inputLabel, button('Import schedule', async () => {
    const workDate = dateField.value;
    if (!workDate || workDate < date()) throw Error('Select today or a future date.');
    const rows = input.value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    if (!rows.length) throw Error('Paste at least one schedule row.');
    const seen = new Set();
    const entries = rows.map(line => {
      const [name, time, location, extra] = line.split('|').map(value => value.trim());
      const technician = techs.find(t => t.active && t.name.toLowerCase() === name.toLowerCase());
      if (!technician || extra !== undefined || !/^(OFF|(?:[01]\d|2[0-3]):[0-5]\d)$/i.test(time || '') ||
          seen.has(technician.id)) throw Error('Invalid or repeated roster row for ' + name);
      seen.add(technician.id);
      const off = time.toUpperCase() === 'OFF';
      return { technician_id: technician.id, work_date: workDate, status: off ? 'DAY_OFF' : 'SLEEPING',
        start_time: off ? null : time, start_location: location || '', call_again_at: null };
    });
    const existing = check(await db.from('daily_roster').select('technician_id,status')
      .eq('work_date', workDate));
    if (existing.some(r => seen.has(r.technician_id))) {
      throw Error('Schedule already contains one or more technicians. Use individual check-in to edit today.');
    }
    check(await db.from('daily_roster').insert(entries));
    await load();
    msg('Imported ' + entries.length + ' technician schedules for ' + workDate);
  }));
  container.append(importPanel);
  jerseyGroupBoard(
    container,
    jerseyRosterCard
  );
}

function renderTechnicians(container) {
  const create = el('details');
  create.append(el('summary', 'Add technician'));
  const name = field(create, 'Name');
  const base = field(create, 'Base location');
  const skills = field(create, 'Verified skills (comma-separated)');
  create.append(button('Add technician', async () => {
    const trimmed = name.value.trim();
    if (!trimmed || techs.some(t => t.name.toLowerCase() === trimmed.toLowerCase())) {
      throw Error('Enter a unique technician name.');
    }
    check(await db.from('technicians').insert({
      name: trimmed, base_location: base.value.trim(), active: true,
      skills: skills.value.split(',').map(value => value.trim()).filter(Boolean)
    }));
    await load();
  }));
  container.append(create);
  jerseyGroupBoard(
    container,
    jerseySettingsCard
  );
}

/* REPORTS */

let reportDate = '';
function renderReports(container) {
  const selected = reportDate || date();
  const filter = field(container, 'Report day (Eastern)', selected);
  filter.type = 'date';
  filter.onchange = () => {
    if (filter.value) { reportDate = filter.value; render(); }
  };
  const summary = reportForDay(jobs, selected);
  const rows = [
    ['Team', summary.received, summary.assigned, summary.completed,
      summary.duplicates, summary.cancelledFromIntake],
    ...techs.map(technician => {
      const totals = reportForDay(jobs.filter(job => job.technician_id === technician.id), selected);
      return [technician.name, totals.received, totals.assigned, totals.completed,
        totals.duplicates, totals.cancelledFromIntake];
    })
  ];
  const columns = ['Technician', 'Received', 'Assigned', 'Completed', 'Duplicates from intake', 'Cancelled from intake'];
  const table = el('table');
  const heading = table.createTHead().insertRow();
  for (const column of columns) {
    const header = el('th', column);
    header.scope = 'col';
    heading.append(header);
  }
  const body = table.createTBody();
  for (const row of rows) {
    const tr = body.insertRow();
    for (const value of row) tr.insertCell().textContent = value;
  }
  const tableFrame = el('div');
  tableFrame.className = 'report-table';
  tableFrame.tabIndex = 0;
  tableFrame.setAttribute('role', 'region');
  tableFrame.setAttribute('aria-label', 'Daily dispatch report');
  tableFrame.append(table);
  container.append(tableFrame, button('Download CSV', () => {
    const safe = value => {
      const text = String(value);
      const escaped = /^[\s]*[=+@-]|^[\t\r\n]/.test(text) ? "'" + text : text;
      return '"' + escaped.replaceAll('"', '""') + '"';
    };
    const csv = [columns, ...rows].map(row => row.map(safe).join(',')).join('\r\n');
    const href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = el('a');
    link.href = href;
    link.download = 'NJ-dispatch-' + selected + '.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  }));
}

/* MAIN RENDER */

let technicianMap;

async function renderTechnicianMap(container) {
  const canvas = el('div');
  canvas.className = 'technician-map';
  canvas.setAttribute('aria-label', 'New Jersey technician map');
  const status = el('p', 'Loading technician locations…');
  status.setAttribute('role', 'status');
  container.append(status, canvas);

  try {
    const { default: L } = await import('https://esm.sh/leaflet@1.9.4');
    if (!canvas.isConnected) return;
    const map = L.map(canvas);
    technicianMap = map;
    const newJersey = L.latLngBounds([38.92, -75.56], [41.36, -73.88]);
    map.fitBounds(newJersey);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
    }).addTo(map);

    const entriesToLocate = onlineTechnicians().flatMap(technician => {
      let location = getTechnicianLocation(technician);
      if (location.source === 'BASE_LOCATION') {
        const lastJob = jobs.filter(job => job.technician_id === technician.id &&
          job.status === 'COMPLETED' && job.address?.trim() && Number.isFinite(Date.parse(job.completed_at)))
          .sort((a, b) => Date.parse(b.completed_at) - Date.parse(a.completed_at))[0];
        if (lastJob) location = { address: lastJob.address, source: 'LAST_COMPLETED_JOB',
          at: lastJob.completed_at, job_id: lastJob.external_job_id };
      }
      const stops = roster.find(row => row.technician_id === technician.id)?.handoff_stops || [];
      return [
        { label: technician.name, location, technicianId: technician.id },
        ...stops.map((address, index) => ({
          label: technician.name + ' #' + (index + 1),
          location: { address, source: 'Current job stop' }
        }))
      ];
    });
    const pending = new Map();
    const points = await Promise.allSettled(entriesToLocate.map(async entry => {
      const address = entry.location.address;
      if (!pending.has(address)) pending.set(address, dispatchGeocode(address));
      return { ...entry, point: await pending.get(address) };
    }));
    if (!canvas.isConnected || technicianMap !== map) return;
    const grouped = new Map();
    const unavailable = [];
    points.forEach((result, index) => {
      if (result.status === 'rejected') {
        unavailable.push(entriesToLocate[index].label);
        return;
      }
      const key = result.value.point.coordinates.join(',');
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(result.value);
    });
    const bounds = L.latLngBounds(newJersey.getSouthWest(), newJersey.getNorthEast());
    for (const entries of grouped.values()) {
      const [longitude, latitude] = entries[0].point.coordinates;
      const coordinates = [latitude, longitude];
      bounds.extend(coordinates);
      const popup = el('div');
      popup.className = 'map-details';
      for (const { label, location, point } of entries) {
        const source = sourceLabels[location.source] || location.source;
        popup.append(el('strong', label), el('p', source +
          (location.job_id ? ' · ' + location.job_id : '') +
          (location.at ? ' · ' + new Date(location.at).toLocaleString('en-US', { timeZone: 'America/New_York' }) + ' ET' : '') +
          ' · ' + point.address + (point.accuracy === 'EXACT' ? '' : ' · Approximate address')));
      }
      const label = el('span', entries.map(entry => entry.label).join(', '));
      L.circleMarker(coordinates, { radius: 8, color: '#fff', fillColor: '#135d4a', fillOpacity: 1 })
        .addTo(map).bindTooltip(label, { permanent: true, direction: 'top' }).bindPopup(popup);
    }
    map.fitBounds(bounds, { padding: [20, 20] });
    const origins = points.flatMap(result => result.status === 'fulfilled' && result.value.technicianId
      ? [result.value] : []);
    const form = el('form');
    form.className = 'job-controls';
    const address = field(form, 'Destination address');
    address.required = true;
    address.placeholder = 'Street, city, NJ ZIP';
    const search = el('button', 'Check travel times');
    const results = el('div');
    results.setAttribute('aria-live', 'polite');
    form.append(search);
    canvas.before(form, results);
    let destinationPin;
    form.onsubmit = async event => {
      event.preventDefault();
      if (search.disabled || !address.value.trim()) return;
      search.disabled = true;
      destinationPin?.remove();
      results.replaceChildren(el('p', 'Calculating travel times…'));
      try {
        const stateCodes = {
          'new jersey': 'NJ', 'new york': 'NY', pennsylvania: 'PA',
          connecticut: 'CT', delaware: 'DE'
        };
        const normalizedAddress = address.value.trim().replace(
          /\b(New Jersey|New York|Pennsylvania|Connecticut|Delaware)(?=\s*,?\s*\d{5}(?:-\d{4})?(?:\s*,?\s*(?:USA|United States))?$)/i,
          state => stateCodes[state.toLowerCase()]
        ).replace(/\s*,?\s+\b(USA|United States)$/i, '').replace(/,\s*$/, '');
        const destination = await dispatchGeocode(normalizedAddress);
        if (!canvas.isConnected) return;
        const technicians = origins.map(origin => ({
          id: origin.technicianId, coordinates: origin.point.coordinates
        }));
        const routes = [];
        for (let offset = 0; offset < technicians.length; offset += 30) {
          const matrix = await dispatchApi('/api/matrix', {
            method: 'POST',
            body: JSON.stringify({ technicians: technicians.slice(offset, offset + 30),
              destination: destination.coordinates })
          });
          if (!canvas.isConnected) return;
          routes.push(...(matrix.results || []));
        }
        const coordinates = [...destination.coordinates].reverse();
        destinationPin = L.circleMarker(coordinates, { radius: 10, color: '#fff', fillColor: '#315cf5', fillOpacity: 1 })
          .addTo(map).bindTooltip(el('span', 'Destination'), { permanent: true, direction: 'bottom' });
        map.fitBounds(L.latLngBounds(bounds.getSouthWest(), bounds.getNorthEast()).extend(coordinates),
          { padding: [20, 20] });
        results.replaceChildren(el('p', destination.address + (destination.accuracy === 'EXACT' ? '' : ' · Approximate address')));
        const list = el('ol');
        const estimates = new Map(routes.filter(r => Number.isFinite(r.eta_minutes) && r.eta_minutes >= 0)
          .map(r => [r.id, r.eta_minutes]));
        const ordered = entriesToLocate.filter(entry => entry.technicianId).sort((a, b) =>
          (estimates.get(a.technicianId) ?? Infinity) - (estimates.get(b.technicianId) ?? Infinity) ||
          a.label.localeCompare(b.label));
        for (const entry of ordered) {
          const minutes = estimates.get(entry.technicianId);
          list.append(el('li', entry.label + ' · ' + (minutes === undefined ? 'Travel time unavailable' : '~' + minutes + ' min')));
        }
        if (ordered.length) results.append(el('p', 'Estimated driving time'), list);
        else results.append(el('p', 'No technicians on shift'));
      } catch (error) {
        if (canvas.isConnected) results.replaceChildren(el('p', error.message || 'Travel times unavailable.'));
      } finally {
        search.disabled = false;
      }
    };
    status.textContent = (entriesToLocate.length ? 'Last recorded locations and numbered Current jobs · Not live GPS' : 'No technicians on shift') +
      (unavailable.length ? ' · Location unavailable: ' + unavailable.join(', ') : '');
  } catch (error) {
    if (canvas.isConnected) status.textContent = 'Map unavailable. Refresh to try again.';
  }
}

function render() {
  technicianMap?.remove();
  technicianMap = null;
  const c = $('content');

  c.replaceChildren();

  if (tab === 'jobs') {
    renderNewJob(c);

    const open = jobs.filter(job => !terminalStatuses.includes(job.status));
    const needsCompany = job => dispatchRule(job)?.code === 'ASK_COMPANY';
    open.sort((a, b) => Number(needsCompany(b)) - Number(needsCompany(a)) ||
      Number(isUrgent(b)) - Number(isUrgent(a)));
    const archives = el('section');
    archives.className = 'job-archives';
    archives.setAttribute('aria-label', 'Job archives');
    for (const [status, label] of [
      ['COMPLETED', 'Closed jobs'], ['CANCELLED', 'Cancelled jobs'], ['DUPLICATE', 'Duplicate jobs']
    ]) {
      const history = el('details');
      const archived = jobs.filter(job => job.status === status);
      const canClear = status !== 'DUPLICATE';
      const storageKey = 'dispatch-hidden-archive:' + intakeKey + ':' + status;
      let cleared = new Set();
      if (canClear && intakeKey) {
        try { cleared = new Set(JSON.parse(localStorage.getItem(storageKey)) || []); } catch {}
      }
      const version = job => String(job.id) + ':' + (job.dispatch_revision ?? '');
      const summary = el('summary');
      history.append(summary);

      function showArchive() {
        const visible = archived.filter(job => !cleared.has(version(job)));
        summary.textContent = label + ' (' + visible.length + ')';
        history.replaceChildren(summary);
        if (!history.open) return;
        const controls = el('div');
        controls.className = 'job-controls';
        if (canClear && visible.length) {
          controls.append(button('Clear all', () => {
            if (confirm('Remove all ' + visible.length + ' entries from ' + label + '?')) {
              updateCleared([...cleared, ...visible.map(version)]);
            }
          }));
        }
        if (canClear && archived.some(job => cleared.has(version(job)))) {
          controls.append(button('Show removed', () => updateCleared([])));
        }
        if (controls.children.length) history.append(controls);
        if (!visible.length) history.append(el('p', 'No jobs'));
        for (const job of visible) {
          renderJob(history, job);
          if (canClear) {
            const remove = button('Remove', () => updateCleared([...cleared, version(job)]));
            remove.setAttribute('aria-label', 'Remove ' + job.external_job_id + ' from ' + label);
            history.lastElementChild.append(remove);
          }
        }
      }

      function updateCleared(entries) {
        if (intakeKey) localStorage.setItem(storageKey, JSON.stringify(entries));
        cleared = new Set(entries);
        showArchive();
      }

      history.addEventListener('toggle', showArchive);
      showArchive();
      archives.append(history);
    }
    const feed = el('section');
    feed.className = 'job-feed';
    const heading = el('h2', 'Open jobs (' + open.length + ')');
    feed.append(heading);
    if (!open.length) feed.append(el('p', 'No open jobs'));
    for (const job of open) renderJob(feed, job);
    c.append(feed, archives);

  } else if (tab === 'roster') {
    renderRoster(c);

  } else if (tab === 'map') {
    renderTechnicianMap(c);

  } else if (tab === 'techs') {
    renderTechnicians(c);

  } else {
    renderReports(c);
  }
}

/* AUTHENTICATION */

$('auth').method = 'post';

$('auth').onsubmit = run(async e => {
  e.preventDefault();

  const f = new FormData(e.target);

  check(await db.auth.signInWithPassword({
    email: f.get('email'),
    password: f.get('password')
  }));

  await boot();
});

async function boot() {
  const { data, error } = await db.auth.getSession();

  if (error) throw Error(error.message);

  if (data.session && !['dispatcher', 'admin'].includes(data.session.user.app_metadata?.dispatch_role)) {
    await db.auth.signOut();
    $('login').hidden = false;
    $('app').hidden = true;
    throw Error('This account does not have dispatch access.');
  }
  $('login').hidden = !!data.session;
  $('app').hidden = !data.session;

  if (data.session) {
    const userId = data.session.user.id;
    const key = userId ? 'dispatch-intake:' + userId : '';
    if (key !== intakeKey) {
      intakeKey = key;
      intakeDraft = {};
      try { intakeDraft = JSON.parse(sessionStorage.getItem(key)) || {}; } catch {}
    }
    try {
      await load();
    } catch (error) {
      $('app').hidden = true;
      $('login').hidden = false;
      throw error;
    }
  }
}

document.querySelectorAll('[data-tab]').forEach(b => {
  b.onclick = run(async () => {
    tab = b.dataset.tab;

    if (loadedDate !== date()) {
      await load();
    } else {
      render();
    }
  });
});

$('refresh').onclick = run(load);

$('logout').onclick = run(async () => {
  check(await db.auth.signOut());
  rememberIntake({});
  intakeKey = '';

  jobs = [];
  techs = [];
  companies = [];
  roster = [];
  loadedDate = '';

  geocodeCache.clear();

  technicianMap?.remove();
  technicianMap = null;
  $('content').replaceChildren();

  await boot();
});

setInterval(() => {
  if ($('app').hidden) return;
  for (const reminder of document.querySelectorAll('[data-confirmation]')) {
    const job = jobs.find(row => String(row.id) === reminder.dataset.confirmation);
    reminder.hidden = !job || !confirmationDue(job);
  }
  for (const reminder of document.querySelectorAll('[data-scheduled]')) {
    if (Date.parse(reminder.dataset.scheduled) <= Date.now()) reminder.textContent = 'Appointment due · review and dispatch';
  }
  for (const reminder of document.querySelectorAll('[data-call-again]')) {
    if (Date.parse(reminder.dataset.callAgain) <= Date.now()) reminder.textContent = 'Wake-up call follow-up due';
  }
}, 15_000);

run(async () => {
  const response = await fetch('/api/config', { cache: 'no-store' });
  if (!response.ok) throw Error('Dispatch environment is not configured.');
  const { url, publishableKey } = await response.json();
  db = createClient(url, publishableKey);
  $('auth').querySelector('button[type=submit]').disabled = false;
  await boot();
})();

/* END OF APP.JS */
