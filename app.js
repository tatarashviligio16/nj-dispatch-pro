import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const db = createClient(
  'https://svrlzdfzrymtnsgkldod.supabase.co',
  'sb_publishable_cYo-qNLSrduSYsHrXNGKew_LtEf9N5S'
);

const companyName = name =>
  /^(?:Yogev\s+)?24\/7\s+Locksmiths?$/i.test(String(name).trim())
    ? 'Yogev 24/7 Locksmith'
    : String(name).trim();

const $ = id => document.getElementById(id);

const el = (tag, text) => {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  return e;
};

const active = [
  'ASSIGNED',
  'ACCEPTED',
  'ON_THE_WAY',
  'ON_SITE',
  'IN_PROGRESS'
];

const statuses = [
  'NEW',
  ...active,
  'POSTPONED',
  'SCHEDULED',
  'NO_ANSWER',
  'ON_HOLD',
  'CANCELLED',
  'COMPLETED',
  'DUPLICATE'
];

const rosterStatuses = [
  'NOT_CONFIRMED',
  'WAKE_UP_CALLED',
  'NO_ANSWER',
  'WORKING',
  'STARTING_LATER',
  'DAY_OFF',
  'SHIFT_ENDED'
];

const date = (value = new Date()) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(value);

setInterval(() => {
  $('clock').textContent =
    new Date().toLocaleString('en-US', {
      timeZone: 'America/New_York'
    }) + ' ET';
}, 1000);

let techs = [];
let jobs = [];
let companies = [];
let roster = [];
let tab = 'jobs';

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
  [techs, jobs, companies, roster] =
    await Promise.all([
      db.from('technicians').select('*').order('name'),
      db.from('jobs').select('*')
        .order('created_at', { ascending: false }),
      db.from('companies').select('*'),
      db.from('daily_roster').select('*')
        .eq('work_date', date())
    ]).then(rs => rs.map(check));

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

function parse(raw) {
  raw = raw.replace(/\r\n?/g, '\n');

  const get = re => raw.match(re)?.[1]?.trim() || '';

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

function getTechnicianLocation(technician, currentJob) {
  const r = roster.find(x =>
    x.technician_id === technician.id
  );

  const completedJobs = jobs
    .filter(j =>
      j.id !== currentJob.id &&
      j.technician_id === technician.id &&
      j.status === 'COMPLETED' &&
      j.completed_at &&
      Number.isFinite(Date.parse(j.completed_at)) &&
      j.address &&
      date(new Date(j.completed_at)) === date()
    )
    .sort((a, b) =>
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

/* ADDRESS VERIFICATION */

async function dispatchGeocode(address) {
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

  if (!choices.length) {
    throw Error('Address not found: ' + address);
  }

  const exact = choices.filter(p =>
    p.accuracy === 'EXACT' &&
    p.requires_confirmation === false
  );

  let point;

  if (exact.length === 1) {
    point = exact[0];
  } else {
    const choice = prompt(
      'ADDRESS VERIFICATION\n\n' +
      'Original: ' + address + '\n\n' +
      choices.map((p, i) =>
        (i + 1) + '. ' + p.address +
        '\nAccuracy: ' +
        (p.accuracy === 'EXACT'
          ? 'EXACT'
          : 'APPROXIMATE')
      ).join('\n\n') +
      '\n\nEnter result number or Cancel:',
      ''
    );

    if (choice === null) {
      throw Error('Address verification cancelled');
    }

    if (!/^\d+$/.test(choice.trim())) {
      throw Error('Invalid address selection');
    }

    point = choices[Number(choice) - 1];

    if (!point) {
      throw Error('Invalid address selection');
    }
  }

  const approximate =
    point.accuracy !== 'EXACT' ||
    point.requires_confirmation !== false;

  if (approximate) {
    const approved = confirm(
      'WARNING: Approximate location\n\n' +
      'Requested: ' + address + '\n' +
      'Matched: ' + point.address + '\n\n' +
      'The exact building could not be verified.\n' +
      'Distance and ETA may be inaccurate.\n\n' +
      'Use approximate location?'
    );

    if (!approved) {
      throw Error('Approximate location rejected');
    }
  }

  return {
    coordinates: [
      point.longitude,
      point.latitude
    ],
    address: point.address,
    accuracy: approximate ? 'APPROXIMATE' : 'EXACT'
  };
}

/* SMART DISPATCH */

async function smartDispatch(job) {
  const eligible = eligibleTechnicians(job);

  if (!eligible.length) {
    throw Error('No eligible technicians');
  }

  if (eligible.length > 30) {
    throw Error('Matrix supports up to 30 technicians');
  }

  const destination = await dispatchGeocode(job.address);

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
      const point = await dispatchGeocode(
        locationInfo.address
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
    throw Error('No confirmed technician locations');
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
      Number.isFinite(r.miles)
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

  return {
    results,
    skipped,
    destination
  };
}

/* WHATSAPP COPY */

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

      destinationLabel.style.color =
        destination.accuracy === 'EXACT'
          ? '#22c55e'
          : '#f59e0b';

      output.append(destinationLabel);

      if (!results.length) {
        output.append(el('p', 'No available routes'));
      }

      results.forEach((r, i) => {
        const card = el('div');

        card.style.cssText =
          'padding:12px;margin:8px 0;' +
          'border:1px solid #64748b;border-radius:8px;';

        if (i === 0) {
          card.style.borderColor = '#22c55e';
        }

        const sourceLabels = {
          LAST_COMPLETED_JOB: 'Last completed job',
          MORNING_CHECK_IN: 'Morning check-in',
          BASE_LOCATION: 'Base location'
        };

        const location = r.location;

        card.append(
          el('h3',
            (i === 0 ? 'Recommended: ' : '') + r.name
          ),
          el('p', 'Distance: ' +
            r.miles.toFixed(2) + ' miles'
          ),
          el('p', 'Driving ETA: ' +
            r.eta_minutes + ' min'
          ),
          el('p', 'Active jobs: ' + r.workload),
          el('p', 'Priority score: ' + r.score)
        );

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

          if (
            location.accuracy !== 'EXACT' ||
            destination.accuracy !== 'EXACT'
          ) {
            const warning = el(
              'p',
              'Warning: approximate route location'
            );

            warning.style.color = '#f59e0b';
            card.append(warning);
          }
        }

        card.append(
          el('p', 'Estimated location — not live GPS')
        );

        card.append(button('Select technician', () => {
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
      output.replaceChildren(el('p', e.message));
    } finally {
      btn.disabled = false;
    }
  });

  btn.style.cssText =
    'background:#2563eb;color:white;' +
    'padding:10px 16px;border:0;' +
    'border-radius:8px;cursor:pointer;';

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

/* ROSTER */

function renderRoster(container) {
  for (const t of techs) {
    const r = roster.find(x =>
      x.technician_id === t.id
    );

    const a = el('article');
    a.append(el('h2', t.name));

    const st = select(
      rosterStatuses.map(x => [x, x]),
      r?.status || 'NOT_CONFIRMED'
    );

    a.append(st);

    const loc = field(
      a,
      'Start location',
      r?.start_location
    );

    const start = field(
      a,
      'Start time (HH:MM)',
      r?.start_time
    );

    a.append(button('Save', async () => {
      check(await db.from('daily_roster').upsert({
        technician_id: t.id,
        work_date: date(),
        status: st.value,
        start_location: loc.value,
        start_time: start.value || null
      }, {
        onConflict: 'technician_id,work_date'
      }));

      await load();
      msg('Roster saved successfully');
    }));

    container.append(a);
  }
}

/* TECHNICIAN SETTINGS */

function renderTechnicians(container) {
  for (const t of techs) {
    const a = el('article');

    a.append(
      el('h2', t.name + ' · ' + (t.team || ''))
    );

    const sk = field(
      a,
      'Verified skills (comma separated exact service names)',
      (t.skills || []).join(', ')
    );

    const base = field(
      a,
      'Base',
      t.base_location
    );

    a.append(button('Save', async () => {
      check(await db.from('technicians').update({
        skills: sk.value.split(',')
          .map(x => x.trim())
          .filter(Boolean),
        base_location: base.value
      }).eq('id', t.id));

      await load();
      msg('Technician saved successfully');
    }));

    container.append(a);
  }
}

/* REPORTS */

function renderReports(container) {
  for (const t of techs) {
    const a = el('article');

    const list = jobs.filter(j =>
      j.technician_id === t.id
    );

    const completedToday = list.filter(j =>
      j.status === 'COMPLETED' &&
      j.completed_at &&
      Number.isFinite(Date.parse(j.completed_at)) &&
      date(new Date(j.completed_at)) === date()
    ).length;

    a.append(
      el('h2', t.name),
      el('p',
        'Active: ' + workload(t.id) +
        ' | Completed today: ' + completedToday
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
  b.onclick = () => {
    tab = b.dataset.tab;
    render();
  };
});

$('refresh').onclick = run(load);

$('logout').onclick = run(async () => {
  check(await db.auth.signOut());

  jobs = [];
  techs = [];
  companies = [];
  roster = [];

  $('content').replaceChildren();

  await boot();
});

run(boot)();
