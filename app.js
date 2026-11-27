/* JERSEY PASS — TECHNICIAN BOARD V2 */

const jerseyGroups = [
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
    names: ['Antony', 'Amir', 'Benson', 'Efi', 'John', 'Aviv']
  }
];

const jerseySpecialSkills = {
  Ben: 'German Keys / Rekey',
  Osher: 'Rekey',
  Amir: 'Honda & Toyota Keys / Safe / Rekey'
};

const jerseyStyles = el('style');

jerseyStyles.textContent = `
  .jersey-board {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 16px;
    align-items: start;
  }

  .jersey-board .tech-card {
    padding: 14px;
    margin-bottom: 9px;
  }

  .jersey-board .tech-card.green {
    background: #14251f;
    border-color: #294b38;
    border-left: 4px solid #4ade80;
  }

  .jersey-board .tech-card.yellow {
    background: #28251c;
    border-color: #51472a;
    border-left: 4px solid #facc15;
  }

  .jersey-board .tech-name {
    font-size: 18px;
  }

  .jersey-board .tech-card-header {
    margin-bottom: 8px;
  }

  .jersey-board .tech-address {
    font-size: 13px;
    margin-top: 7px;
    padding: 10px;
    line-height: 1.5;
  }

  .jersey-board .tech-special {
    margin: 4px 0;
  }

  .jersey-board .tech-meta {
    font-size: 11px;
    line-height: 1.5;
  }

  .jersey-board details {
    margin-top: 10px;
    border-top: 1px solid #ffffff15;
    padding-top: 9px;
  }

  .jersey-board summary {
    cursor: pointer;
    color: #94a3b8;
    font-size: 12px;
  }

  .jersey-board label {
    margin: 8px 0;
    font-size: 12px;
  }

  .jersey-board input,
  .jersey-board select {
    font-size: 12px;
    padding: 8px;
  }

  .jersey-board button {
    font-size: 12px;
    padding: 8px 12px;
  }

  .jersey-board .group-heading {
    display: block;
  }

  .jersey-board .group-description {
    font-size: 11px;
    opacity: .75;
    margin-top: 4px;
    font-weight: 400;
  }

  @media (max-width: 650px) {
    .jersey-board {
      grid-template-columns: 1fr;
    }
  }
`;

document.head.append(jerseyStyles);

function jerseyStatus(t, r) {
  if (!t.active) {
    return ['INACTIVE', 'status-off'];
  }

  const status = r?.status || 'NOT_CONFIRMED';

  if (status === 'WORKING') {
    return workload(t.id) > 0
      ? ['BUSY', 'status-busy']
      : ['AVAILABLE', 'status-available'];
  }

  if (
    status === 'DAY_OFF' ||
    status === 'SHIFT_ENDED'
  ) {
    return [
      status.replaceAll('_', ' '),
      'status-off'
    ];
  }

  return [
    status.replaceAll('_', ' '),
    'status-pending'
  ];
}

function jerseyGroupBoard(container, createCard) {
  const board = el('div');
  board.className = 'jersey-board';

  const displayed = new Set();

  for (const group of jerseyGroups) {
    const column = el('div');

    column.className =
      'tech-group ' + group.type + '-group';

    const heading = el('div');
    heading.className = 'group-heading';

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

    heading.append(description);
    column.append(heading);

    for (const name of group.names) {
      const t = techs.find(x =>
        String(x.name).trim().toLowerCase() ===
        name.toLowerCase()
      );

      if (!t) {
        const missing = el('div');

        missing.className =
          'tech-card ' + group.type;

        const title = el('div', name);
        title.className = 'tech-name';

        const warning = el(
          'div',
          'Not found in database'
        );

        warning.className = 'tech-meta';

        missing.append(title, warning);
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

  container.append(board);

  const otherTechs = techs.filter(
    t => !displayed.has(t.id)
  );

  if (otherTechs.length) {
    const other = el('section');

    other.append(
      el('h2', 'Other technicians')
    );

    for (const t of otherTechs) {
      other.append(
        createCard(t, 'other', t.name)
      );
    }

    container.append(other);
  }
}

function jerseyCardHeader(t, type, name) {
  const card = el('div');

  card.className = 'tech-card ' + type;

  const r = roster.find(
    x => x.technician_id === t.id
  );

  const header = el('div');
  header.className = 'tech-card-header';

  const title = el('div', name);
  title.className = 'tech-name';

  const [statusText, statusClass] =
    jerseyStatus(t, r);

  const status = el('span', '● ' + statusText);

  status.className =
    'tech-status ' + statusClass;

  header.append(title, status);
  card.append(header);

  if (jerseySpecialSkills[name]) {
    const special = el(
      'div',
      jerseySpecialSkills[name]
    );

    special.className = 'tech-special';

    card.append(special);
  }

  return card;
}

function jerseyRosterCard(t, type, name) {
  const card = jerseyCardHeader(
    t, type, name
  );

  const r = roster.find(
    x => x.technician_id === t.id
  );

  const location = getTechnicianLocation(
    t, {}
  );

  const locationLabel = el(
    'div',
    'LAST KNOWN LOCATION'
  );

  locationLabel.className = 'tech-meta';

  const address = el(
    'div',
    location.address || 'No address available'
  );

  address.className = 'tech-address';

  const sourceLabels = {
    LAST_COMPLETED_JOB: 'Last completed job',
    MORNING_CHECK_IN: 'Morning check-in',
    BASE_LOCATION: 'Base location'
  };

  const source = el(
    'div',
    sourceLabels[location.source] ||
    location.source
  );

  source.className = 'tech-meta';

  card.append(
    locationLabel,
    address,
    source
  );

  if (location.completed_at) {
    const updated = el(
      'div',
      'Updated: ' +
      new Date(location.completed_at)
        .toLocaleTimeString('en-US', {
          timeZone: 'America/New_York',
          hour: '2-digit',
          minute: '2-digit'
        }) + ' ET'
    );

    updated.className = 'tech-meta';

    card.append(updated);
  }

  const activeJobs = jobs.filter(j =>
    j.technician_id === t.id &&
    active.includes(j.status)
  );

  const completedToday = jobs.filter(j =>
    j.technician_id === t.id &&
    j.status === 'COMPLETED' &&
    j.completed_at &&
    Number.isFinite(Date.parse(j.completed_at)) &&
    date(new Date(j.completed_at)) === date()
  ).length;

  const stats = el(
    'div',
    'Active: ' + activeJobs.length +
    ' | Completed today: ' + completedToday
  );

  stats.className = 'tech-meta';

  card.append(stats);

  if (r?.start_time) {
    const time = el(
      'div',
      'Start time: ' +
      String(r.start_time).slice(0, 5)
    );

    time.className = 'tech-meta';

    card.append(time);
  }

  if (activeJobs.length) {
    const jobDetails = el('details');

    jobDetails.append(
      el('summary',
        'Active jobs (' + activeJobs.length + ')'
      )
    );

    for (const j of activeJobs) {
      const jobLine = el(
        'div',
        j.external_job_id +
        ' · ' + j.job_type +
        ' · ' + j.status
      );

      jobLine.className = 'tech-meta';

      const jobAddress = el(
        'div',
        j.address
      );

      jobAddress.className = 'tech-address';

      jobDetails.append(
        jobLine,
        jobAddress
      );
    }

    card.append(jobDetails);
  }

  const details = el('details');

  details.append(
    el('summary', 'Morning check-in / Edit')
  );

  const statusLabel = el(
    'label',
    'Work status'
  );

  const st = select(
    rosterStatuses.map(x => [
      x,
      x.replaceAll('_', ' ')
    ]),
    r?.status || 'NOT_CONFIRMED'
  );

  statusLabel.append(st);
  details.append(statusLabel);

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

      check(
        await db.from('daily_roster').upsert({
          technician_id: t.id,
          work_date: date(),
          status: st.value,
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

function jerseySettingsCard(t, type, name) {
  const card = jerseyCardHeader(
    t, type, name
  );

  const baseLabel = el(
    'div',
    'BASE LOCATION'
  );

  baseLabel.className = 'tech-meta';

  const address = el(
    'div',
    t.base_location || 'Not configured'
  );

  address.className = 'tech-address';

  card.append(baseLabel, address);

  const skills = el(
    'div',
    'Verified skills: ' +
    ((t.skills || []).join(', ') || 'Not configured')
  );

  skills.className = 'tech-meta';

  card.append(skills);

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

/* REPLACE OLD BOARD RENDERERS */

renderRoster = function(container) {
  jerseyGroupBoard(
    container,
    jerseyRosterCard
  );
};

renderTechnicians = function(container) {
  jerseyGroupBoard(
    container,
    jerseySettingsCard
  );
};

if (!$('app').hidden) {
  render();
}

/* END JERSEY PASS V2 */
