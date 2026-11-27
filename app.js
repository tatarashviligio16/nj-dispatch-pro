import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const db = createClient(
  'https://svrlzdfzrymtnsgkldod.supabase.co',
  'sb_publishable_cYo-qNLSrduSYsHrXNGKew_LtEf9N5S'
);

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

const active = [
  'ASSIGNED', 'ACCEPTED', 'ON_THE_WAY',
  'ON_SITE', 'IN_PROGRESS'
];

const statuses = [
  'NEW', ...active, 'POSTPONED', 'SCHEDULED',
  'NO_ANSWER', 'ON_HOLD', 'CANCELLED',
  'COMPLETED', 'DUPLICATE'
];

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
      'Efi', 'John', 'Aviv'
    ]
  }
];

const date = (value = new Date()) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(value);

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
  b.onclick = run(fn);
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

async function load() {
  const today = date();

  [techs, jobs, companies, roster] =
    await Promise.all([
      db.from('technicians').select('*').order('name'),
      db.from('jobs').select('*')
        .order('created_at', { ascending: false }),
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

const phone = s => (s || '')
  .replace(/\D/g, '')
  .replace(/^1(?=\d{10,})/, '')
  .slice(0, 10);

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

  const id =
    line('Job ID|Job Number|Job No\\.?|PDL|Job|Ticket ID|Order ID') ||
    get(/New job\s*#\s*([\w-]+)/i);

  let address =
    line('Address|Addr|Service Address|Location') ||
    get(/Cx\s*\(?[\d)\s-]+,\s*(.+?NJ\s*\d{5})/i);

  address =
    get(/^(.+?NJ\s*\d{5})\s*-\s*full address/im) ||
    address;

  if (address && !/\b\d{5}(?:-\d{4})?$/.test(address)) {
    const next = raw.split('\n').find((v, i, arr) =>
      i > 0 &&
      arr[i - 1].includes(address) &&
      /^\s*[^:]+,?\s+(?:NJ|NY|PA)\s+\d{5}/i.test(v)
    );

    if (next) address += ' ' + next.trim();
  }

  return {
    company,
    id,
    address,
    type:
      line('Job Type|Service|Service Type|Desc|Description') ||
      get(/NJ\s*\d{5}\s+(.+?)(?:\. Reply|$)/i),
    name: line('Name|Customer|Customer Name|Client|Client Name'),
    phone:
      line('Phone1|Phone|Ph|Customer Phone|Tel|Telephone') ||
      get(/Cx\s*([\d()\s-]+),/i),
    car: line('Car Type|Vehicle|Car|Vehicle Model|Car Model'),
    apt: line('Suite|Unit|Apt|Apartment'),
    price: line('Price|Amount|Quote'),
    notes: line('Notes|Note|Comments')
  };
}

function matches(j) {
  return jobs.filter(x => {
    const a = norm(j.address);
    const b = norm(x.address);

    return (
      (a && a === b) ||
      (
        phone(j.customer_phone) &&
        phone(j.customer_phone) === phone(x.customer_phone)
      ) ||
      (
        norm(j.customer_name) &&
        norm(j.customer_name) === norm(x.customer_name)
      )
    );
  });
}

function workload(id, excludeJobId = null) {
  return jobs.filter(j =>
    j.id !== excludeJobId &&
    j.technician_id === id &&
    active.includes(j.status)
  ).length;
}

function eligibleTechnicians(job) {
  return techs.filter(t =>
    t.active &&
    loadedDate === date() &&
    roster.some(r =>
      r.technician_id === t.id &&
      r.status === 'WORKING'
    ) &&
    (t.skills || []).some(s =>
      norm(s) === norm(job.job_type)
    )
  ).sort((a, b) =>
    workload(a.id, job.id) -
    workload(b.id, job.id)
  );
}

/* TECHNICIAN LOCATION */

function getTechnicianLocation(technician, currentJob = {}) {
  const r = roster.find(x =>
    x.technician_id === technician.id
  );

  const completedJobs = jobs.filter(j =>
    j.id !== currentJob.id &&
    j.technician_id === technician.id &&
    j.status === 'COMPLETED' &&
    j.completed_at &&
    Number.isFinite(Date.parse(j.completed_at)) &&
    j.address &&
    date(new Date(j.completed_at)) === date()
  ).sort((a, b) =>
    Date.parse(b.completed_at) -
    Date.parse(a.completed_at)
  );

  if (completedJobs.length) {
    return {
      address: completedJobs[0].address,
      source: 'LAST_COMPLETED_JOB',
      job_id: completedJobs[0].external_job_id,
      completed_at: completedJobs[0].completed_at
    };
  }

  if (r?.start_location?.trim()) {
    return {
      address: r.start_location,
      source: 'MORNING_CHECK_IN'
    };
  }

  return {
    address: technician.base_location || '',
    source: 'BASE_LOCATION'
  };
}

const sourceLabels = {
  LAST_COMPLETED_JOB: 'Last completed job',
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

async function dispatchGeocode(
  address,
  allowArea = false
) {
  address = String(address || '').trim();

  if (!address) {
    throw Error('Missing address');
  }

  const cacheKey =
    address.toLowerCase() + '|' + allowArea;

  const cached = geocodeCache.get(cacheKey);

  if (
    cached &&
    Date.now() - cached.savedAt < 3600000
  ) {
    return cached.point;
  }

  const data = await dispatchApi(
    '/api/geocode?address=' +
    encodeURIComponent(address)
  );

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

  const hasHouseNumber =
    /^\s*\d+[a-zA-Z]?(?:-\d+)?\s+/.test(address);

  if (!point && allowArea && !hasHouseNumber) {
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
    accuracy
  };

  geocodeCache.set(cacheKey, {
    point: result,
    savedAt: Date.now()
  });

  return result;
}

/* SMART DISPATCH ENGINE */

async function smartDispatch(job) {
  const eligible = eligibleTechnicians(job);

  if (!eligible.length) {
    throw Error('No eligible technicians');
  }

  if (eligible.length > 30) {
    throw Error('Matrix supports up to 30 technicians');
  }

  const destination = await dispatchGeocode(
    job.address,
    false
  );

  const technicians = [];
  const skipped = [];
  const locationDetails = new Map();

  for (const t of eligible) {
    const locationInfo = getTechnicianLocation(t, job);

    if (!locationInfo.address) {
      skipped.push(t.name + ': missing location');
      continue;
    }

    try {
      const allowArea =
        locationInfo.source === 'BASE_LOCATION' ||
        locationInfo.source === 'MORNING_CHECK_IN';

      const point = await dispatchGeocode(
        locationInfo.address,
        allowArea
      );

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
      skipped.push(t.name + ': ' + e.message);
    }
  }

  if (!technicians.length) {
    return {
      results: [],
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

  const results = (matrix.results || [])
    .filter(r =>
      Number.isFinite(r.eta_minutes) &&
      Number.isFinite(r.miles) &&
      r.eta_minutes >= 0 &&
      r.miles >= 0 &&
      locationDetails.has(r.id)
    )
    .map(r => {
      const t = techs.find(x => x.id === r.id);
      const count = workload(r.id, job.id);

      return {
        ...r,
        name: t?.name || 'Unknown',
        workload: count,
        score: r.eta_minutes + count * 15,
        location: locationDetails.get(r.id)
      };
    })
    .sort((a, b) => a.score - b.score);

  technicians.forEach(t => {
    if (!results.some(r => r.id === t.id)) {
      const name =
        techs.find(x => x.id === t.id)?.name || t.id;

      skipped.push(name + ': route unavailable');
    }
  });

  return { results, skipped, destination };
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

function createWhatsAppButton(job) {
  const btn = button('Copy WhatsApp message', async () => {
    if (
      job.duplicate_review !== 'CLEAR' ||
      !active.includes(job.status) ||
      !job.technician_id
    ) {
      throw Error(
        'Review duplicates and assign technician first'
      );
    }

    const company = companies.find(
      c => c.id === job.company_id
    );

    const text = job.raw_message || [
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

    const copied = await copyDispatchMessage(text);

    if (!copied) {
      prompt('Copy message manually:', text);
      msg('Automatic copy unavailable');
      return;
    }

    btn.textContent = 'Copied successfully';
    btn.style.background = '#16a34a';
    btn.style.color = 'white';

    msg('WhatsApp message copied successfully');

    setTimeout(() => {
      btn.textContent = 'Copy WhatsApp message';
      btn.style.background = '';
      btn.style.color = '';
    }, 2500);
  });

  return btn;
}

/* SMART DISPATCH INTERFACE */

function createSmartDispatchPanel(job, technicianSelect) {
  const panel = el('section');
  panel.className = 'smart-dispatch';

  panel.style.cssText =
    'margin-top:12px;padding:12px;' +
    'border:1px solid #64748b;border-radius:10px;';

  const output = el('div');

  const btn = button('Smart Dispatch', async () => {
    btn.disabled = true;

    output.replaceChildren(
      el('p', 'Calculating routes...')
    );

    try {
      const { results, skipped, destination } =
        await smartDispatch(job);

      output.replaceChildren();

      const destinationLabel = el(
        'p',
        'Destination: ' + destination.address +
        ' | ' + destination.accuracy
      );

      destinationLabel.style.color = '#22c55e';

      output.append(destinationLabel);

      if (!results.length) {
        const warning = el(
          'p',
          'No verified technician routes available'
        );

        warning.style.color = '#f59e0b';
        output.append(warning);
      }

      if (skipped.length) {
        const warning = el(
          'p',
          'Some technicians were excluded. Ranking is incomplete.'
        );

        warning.style.color = '#f59e0b';
        output.append(warning);
      }

      results.forEach((r, i) => {
        const card = el('div');

        card.style.cssText =
          'padding:12px;margin:8px 0;' +
          'border:1px solid #64748b;border-radius:8px;';

        if (i === 0) {
          card.style.borderColor = '#22c55e';
        }

        const approximate =
          r.location?.accuracy !== 'EXACT';

        const prefix = approximate ? '~' : '';

        card.append(
          el('h3',
            (i === 0
              ? 'Best calculated candidate: '
              : '') + r.name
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
          el('p', 'Priority score: ' + r.score)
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
              ? '#22c55e'
              : '#94a3b8';

          card.append(
            source,
            el('p', 'Starting address: ' + location.address),
            el('p', 'Matched address: ' + location.matched_address)
          );

          if (location.job_id) {
            card.append(
              el('p', 'Previous job: ' + location.job_id)
            );
          }

          if (location.completed_at) {
            card.append(
              el('p', 'Completed: ' +
                new Date(location.completed_at)
                  .toLocaleString('en-US', {
                    timeZone: 'America/New_York'
                  }) + ' ET'
              )
            );
          }

          if (approximate) {
            const warning = el(
              'p',
              'Approximate starting area — distance and ETA are estimates'
            );

            warning.style.color = '#f59e0b';
            card.append(warning);
          }
        }

        card.append(
          el('p', 'Estimated location — not live GPS')
        );

        card.append(button('Select technician', () => {
          if (
            !eligibleTechnicians(job).some(
              t => t.id === r.id
            )
          ) {
            throw Error('Technician is no longer eligible');
          }

          technicianSelect.value = r.id;

          if (technicianSelect.value !== r.id) {
            throw Error('Technician is no longer eligible');
          }

          msg(
            r.name +
            ' selected. Review and press Assign.'
          );
        }));

        output.append(card);
      });

      skipped.forEach(s => {
        const warning = el('p', 'Skipped: ' + s);
        warning.style.color = '#f59e0b';
        output.append(warning);
      });

    } catch (e) {
      const warning = el('div');

      warning.style.cssText =
        'margin-top:12px;padding:14px;' +
        'border:1px solid #f59e0b;' +
        'border-radius:8px;color:#fbbf24;';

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

  panel.append(btn, output);
  return panel;
}

/* NEW JOB FORM */

function renderNewJob(container) {
  const s = el('section');
  s.append(el('h2', 'New job'));

  const raw = el('textarea');
  raw.rows = 6;
  raw.placeholder = 'Paste company message';

  s.append(raw, button('Parse & review', () => {
    const p = parse(raw.value);

    s.querySelector('.job-review')?.remove();

    const f = el('section');
    f.className = 'job-review';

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
      external_job_id: field(f, 'Job ID', p.id),
      address: field(f, 'Address', p.address),
      job_type: field(f, 'Service', p.type),
      customer_name: field(f, 'Customer', p.name),
      customer_phone: field(f, 'Phone', p.phone),
      apartment: field(f, 'Unit', p.apt),
      car_model: field(f, 'Vehicle', p.car)
    };

    const companyLabel = el('label', 'Company ');
    companyLabel.append(co);
    f.prepend(companyLabel);

    field(f, 'Price (review only)', p.price).readOnly = true;
    field(f, 'Notes (review only)', p.notes).readOnly = true;

    const missing = [
      !co.value && 'Company',
      !p.id && 'Job ID',
      !p.address && 'Address',
      !p.type && 'Service',
      !p.name && 'Customer',
      !p.phone && 'Phone'
    ].filter(Boolean);

    if (missing.length) {
      f.append(
        el('p', 'Missing information: ' + missing.join(', '))
      );
    }

    f.append(button('Save new job', async () => {
      const j = Object.fromEntries(
        Object.entries(fields).map(([k, v]) => [
          k,
          v.value.trim()
        ])
      );

      if (
        !co.value ||
        !j.external_job_id ||
        !j.address ||
        !j.job_type
      ) {
        throw Error(
          'Company, ID, address and service required'
        );
      }

      j.company_id = co.value;
      j.raw_message = raw.value;
      j.duplicate_review = 'PENDING';

      check(await db.from('jobs').insert(j));

      await load();
      msg('New job saved successfully');
    }));

    s.append(f);
  }));

  container.append(s);
}

/* JOB CARDS */

function renderJob(container, j) {
  const a = el('article');

  a.append(
    el('h2', j.external_job_id + ' · ' + j.job_type),
    el('p', j.address),
    el('p',
      j.status + ' · ' +
      (
        techs.find(t => t.id === j.technician_id)?.name ||
        'Unassigned'
      )
    )
  );

  const m = matches(j).filter(x => x.id !== j.id);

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

  if (j.duplicate_review === 'PENDING') {
    a.append(button('Reviewed — not duplicate', async () => {
      if (!confirm('Confirm this is a distinct job?')) {
        return;
      }

      check(await db.from('jobs')
        .update({ duplicate_review: 'CLEAR' })
        .eq('id', j.id));

      await load();
    }));
  }

  if (m.length && !active.includes(j.status)) {
    const dup = select(
      m.map(x => [x.id, x.external_job_id]),
      m[0].id
    );

    a.append(
      dup,
      button('Mark duplicate', async () => {
        check(await db.from('jobs').update({
          status: 'DUPLICATE',
          duplicate_review: 'DUPLICATE',
          duplicate_of: dup.value,
          completed_at: null
        }).eq('id', j.id));

        await load();
      })
    );
  }

  const eligible = eligibleTechnicians(j);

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

  const assignButton = button('Assign', async () => {
    if (
      !ts.value ||
      j.duplicate_review !== 'CLEAR'
    ) {
      throw Error(
        'Review duplicates and select eligible technician'
      );
    }

    if (!eligibleTechnicians(j).some(t => t.id === ts.value)) {
      throw Error('Technician is not eligible');
    }

    if (
      m.some(x => active.includes(x.status)) &&
      !confirm('Matching active job exists. Confirm distinct service?')
    ) {
      return;
    }

    check(await db.from('jobs').update({
      technician_id: ts.value,
      status: 'ASSIGNED',
      assigned_at: new Date().toISOString(),
      completed_at: null
    }).eq('id', j.id));

    await load();
    msg('Technician assigned successfully');
  });

  const closed = [
    'COMPLETED',
    'CANCELLED',
    'DUPLICATE'
  ].includes(j.status);

  assignButton.disabled = closed;
  ts.disabled = closed;

  a.append(ts, assignButton);

  const st = select(
    statuses.map(x => [x, x]),
    j.status
  );

  a.append(
    st,
    button('Update status', async () => {
      if (
        (active.includes(st.value) ||
          st.value === 'COMPLETED') &&
        !j.technician_id
      ) {
        throw Error('Assign technician first');
      }

      if (
        (active.includes(st.value) ||
          st.value === 'COMPLETED') &&
        j.duplicate_review !== 'CLEAR'
      ) {
        throw Error('Review duplicates first');
      }

      check(await db.from('jobs').update({
        status: st.value,
        completed_at: st.value === 'COMPLETED'
          ? (j.completed_at || new Date().toISOString())
          : null
      }).eq('id', j.id));

      await load();
      msg('Status updated successfully');
    }),
    createWhatsAppButton(j)
  );

  if (!closed) {
    a.append(createSmartDispatchPanel(j, ts));
  }

  container.append(a);
}

/* JERSEY PASS STYLES */

const jerseyStyles = el('style');

jerseyStyles.textContent = `
  .jersey-board {
    display:grid;
    grid-template-columns:repeat(2,minmax(0,1fr));
    gap:18px;
    align-items:start;
  }

  .jersey-board .tech-group {
    min-width:0;
  }

  .jersey-board .group-heading {
    display:block;
    padding:14px;
    margin-bottom:12px;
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
    padding:14px;
    margin-bottom:10px;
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
    margin-bottom:10px;
  }

  .jersey-board .tech-name {
    font-size:18px;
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
    margin:5px 0;
    padding:9px;
    line-height:1.5;
    overflow-wrap:anywhere;
  }

  .jersey-board .tech-special {
    color:#86efac;
    font-size:12px;
    margin:5px 0 9px;
  }

  .jersey-board .tech-meta {
    color:#94a3b8;
    font-size:11px;
    line-height:1.6;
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
    margin-top:10px;
    border-top:1px solid #ffffff15;
    padding-top:9px;
  }

  .jersey-board summary {
    cursor:pointer;
    color:#94a3b8;
    font-size:12px;
  }

  .jersey-board label {
    display:block;
    margin:8px 0;
    font-size:12px;
  }

  .jersey-board input,
  .jersey-board select {
    width:100%;
    font-size:12px;
    padding:8px;
  }

  .jersey-board button {
    font-size:12px;
    padding:8px 12px;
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

  @media(max-width:700px) {
    .jersey-board {
      grid-template-columns:1fr;
    }
  }
`;

document.head.append(jerseyStyles);

/* TECHNICIAN STATUS */

function isTechnicianWorking(t, r) {
  return Boolean(
    t &&
    t.active &&
    loadedDate === date() &&
    r?.status === 'WORKING'
  );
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

  const originalStatus = normalizedRosterStatus(
    loadedDate === date() ? r : null
  );

  const st = select(
    rosterStatuses,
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

function jerseyRosterCard(t, type, name) {
  const card = jerseyCardHeader(
    t, type, name
  );

  const r = roster.find(
    x => x.technician_id === t.id
  );

  card.append(createQuickStatus(t, r));

  const location = getTechnicianLocation(t);

  card.append(
    meta('LAST KNOWN LOCATION'),
    addressBox(
      location.address || 'No address available'
    ),
    meta(
      sourceLabels[location.source] ||
      location.source
    )
  );

  if (location.completed_at) {
    card.append(
      meta(
        'Updated: ' +
        new Date(location.completed_at)
          .toLocaleTimeString('en-US', {
            timeZone: 'America/New_York',
            hour: '2-digit',
            minute: '2-digit'
          }) + ' ET'
      )
    );
  }

  const activeJobs = jobs.filter(j =>
    j.technician_id === t.id &&
    active.includes(j.status)
  );

  card.append(
    meta(
      'Active: ' + activeJobs.length +
      ' | Completed today: ' + completedToday(t)
    ),
    meta(
      'Start time: ' +
      (r?.start_time
        ? String(r.start_time).slice(0, 5)
        : 'Not confirmed')
    )
  );

  if (activeJobs.length) {
    const jobDetails = el('details');

    jobDetails.append(
      el('summary',
        'Active jobs (' + activeJobs.length + ')'
      )
    );

    for (const j of activeJobs) {
      jobDetails.append(
        meta(
          j.external_job_id +
          ' · ' + j.job_type +
          ' · ' + j.status
        ),
        addressBox(j.address)
      );
    }

    card.append(jobDetails);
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

  details.append(
    button('Save technician', async () => {
      check(
        await db.from('technicians').update({
          skills: sk.value.split(',')
            .map(x => x.trim())
            .filter(Boolean),
          base_location: base.value.trim()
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
  jerseyGroupBoard(
    container,
    jerseyRosterCard
  );
}

function renderTechnicians(container) {
  jerseyGroupBoard(
    container,
    jerseySettingsCard
  );
}

/* REPORTS */

function renderReports(container) {
  for (const t of techs) {
    const a = el('article');

    a.append(
      el('h2', t.name),
      el('p',
        'Active: ' + workload(t.id) +
        ' | Completed today: ' + completedToday(t)
      )
    );

    container.append(a);
  }
}

/* MAIN RENDER */

function render() {
  const c = $('content');

  c.replaceChildren();

  if (tab === 'jobs') {
    renderNewJob(c);

    for (const j of jobs) {
      renderJob(c, j);
    }

  } else if (tab === 'roster') {
    renderRoster(c);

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

  $('login').hidden = !!data.session;
  $('app').hidden = !data.session;

  if (data.session) {
    await load();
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

  jobs = [];
  techs = [];
  companies = [];
  roster = [];
  loadedDate = '';

  geocodeCache.clear();

  $('content').replaceChildren();

  await boot();
});

run(boot)();

/* END OF APP.JS */
