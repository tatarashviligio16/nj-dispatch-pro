export const timeZone = 'America/New_York';
export const day = (value = new Date()) => new Intl.DateTimeFormat('en-CA', {
  timeZone, year: 'numeric', month: '2-digit', day: '2-digit'
}).format(value);
export const activeStatuses = ['ASSIGNED', 'ACCEPTED', 'ON_THE_WAY', 'ON_SITE', 'IN_PROGRESS'];
export const terminalStatuses = ['COMPLETED', 'CANCELLED', 'DUPLICATE'];
export const rekeyTechnicians = ['amir', 'ben', 'osher'];
export const greenTechnicians = ['ben', 'osher', 'liron', 'ofek', 'israel'];

export const yellowTechnicians = ['antony', 'amir', 'yuval', 'benson', 'efi', 'john', 'aviv', 'ahmed'];

export function jobKind(service = '') {
  const value = service.toLowerCase().replace(/[^a-z0-9]+/g, ' ');
  if (/garage/.test(value)) return 'GARAGE';
  if (/commercial/.test(value)) return 'COMMERCIAL';
  if (/rekey|re key/.test(value)) return 'REKEY';
  if (/lock\s*out/.test(value)) {
    if (/car|auto|vehicle/.test(value)) return 'CAR_LOCKOUT';
    return 'HOUSE_LOCKOUT';
  }
  if (/lock change/.test(value) && /car|auto|vehicle/.test(value)) return 'CAR_LOCK_CHANGE';
  if (/\b(?:car|auto|vehicle)\b.*\bkey|\bkeys?\b.*\b(?:car|auto|vehicle|made)\b/.test(value)) return 'CAR_KEY';
  return value.trim().replaceAll(' ', '_').toUpperCase();
}

export function dispatchRule(job) {
  const kind = jobKind(job.job_type);
  const vehicle = job.car_model || '';
  const year = Number(vehicle.match(/\b(?:19|20)\d{2}\b/)?.[0]);
  const office = reason => ({ code: 'ASK_OFFICE', reason });
  if (kind === 'GARAGE') return { code: 'OFFICE_ONLY', reason: 'Send to Garage Jobs / Office' };
  if (kind === 'COMMERCIAL') return office('Commercial jobs require Office approval');
  if (String(job.external_job_id).toUpperCase() === 'QM36S' && !job.ownership_verified) {
    return { code: 'HOLD', reason: 'Verify owner / proof of ownership' };
  }
  if (kind !== 'CAR_KEY') return null;
  if (year && year <= 1995) return { code: 'DEALER_ONLY', reason: '1995 and older: refer to dealer' };
  if (year >= 2018) return office('Car key for 2018 or newer');
  if (!year || !/[a-z]{2}/i.test(vehicle.replace(/\b(?:unknown|none|n\/a)\b/gi, ''))) {
    return { code: 'ASK_COMPANY', reason: 'Confirm vehicle year and make with the originating company' };
  }
  if (/\b(mercedes|opel|bentley|maybach|bmw|man|audi|porsche|fiat|volkswagen|vw|jaguar|smart|tesla|mini|land\s*rover|range\s*rover|subaru|volvo|rv)\b/i.test(vehicle)) {
    return office(/\b(audi|porsche)\b/i.test(vehicle) ? 'Special vehicle: confirm routing with Office and consider Ben' : 'Special vehicle: confirm routing with Office');
  }
  if ((year <= 2007 && /\b(gm|gmc|chevrolet|chevy|buick|cadillac|pontiac|oldsmobile|saturn|hummer)\b/i.test(vehicle)) ||
      (year >= 1999 && year <= 2004 && /\b(lexus|toyota)\b/i.test(vehicle)) ||
      (year <= 2009 && /\bprius\b/i.test(vehicle))) return office('Confirm legacy vehicle key compatibility');
  return null;
}

export function blocksDispatch(job) {
  const rule = dispatchRule(job);
  return !!rule && !(rule.code === 'ASK_OFFICE' && job.office_approved);
}

export function isUrgent(job) {
  return ['CAR_LOCKOUT', 'HOUSE_LOCKOUT'].includes(jobKind(job.job_type));
}

export function requiredTechnicians(job) {
  if (/lock[\s-]*out/i.test(job.job_type)) return yellowTechnicians;
  return jobKind(job.job_type) === 'CAR_KEY' ? greenTechnicians : null;
}

export function qualified(technician, job, manual = false) {
  const kind = jobKind(job.job_type);
  const name = technician.name.trim().toLowerCase();
  const group = requiredTechnicians(job);
  if (group) return group.includes(name) ||
    (manual && group === yellowTechnicians && greenTechnicians.includes(name));
  if (kind === 'REKEY') return rekeyTechnicians.includes(name);
  return !!kind && (greenTechnicians.includes(name) ||
    (technician.skills || []).some(skill => jobKind(skill) === kind));
}

export function technicianAvailable(technician, roster, now = new Date()) {
  const localTime = new Intl.DateTimeFormat('en-GB', {
    timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).format(now);
  return technician.active && roster?.work_date === day(now) && roster.status === 'WORKING' &&
    (!roster.start_time || roster.start_time.slice(0, 5) <= localTime);
}

export function technicianRouteOrigin(technician, roster, jobs, excludedJobId, workDay = day()) {
  const candidates = [];
  const add = (address, source, at, jobId) => {
    if (address?.trim() && Number.isFinite(Date.parse(at))) {
      candidates.push({ address, source, at, job_id: jobId });
    }
  };
  const todayRoster = roster?.work_date === workDay ? roster : null;
  if (todayRoster) add(todayRoster.current_location, 'CONFIRMED_LOCATION', todayRoster.location_updated_at);
  for (const job of jobs) {
    if (job.id === excludedJobId || job.technician_id !== technician.id) continue;
    if (job.status === 'COMPLETED' && Number.isFinite(Date.parse(job.completed_at)) &&
        day(new Date(job.completed_at)) === workDay) {
      add(job.address, 'LAST_COMPLETED_JOB', job.completed_at, job.external_job_id);
    } else if (['ON_THE_WAY', 'ON_SITE', 'IN_PROGRESS'].includes(job.status)) {
      add(job.address, job.status === 'ON_THE_WAY' ? 'EN_ROUTE_JOB' : 'ACTIVE_JOB',
        job.location_event_at || job.assigned_at || job.created_at, job.external_job_id);
    }
  }
  candidates.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return candidates[0] || (todayRoster?.start_location?.trim()
    ? { address: todayRoster.start_location, source: 'MORNING_CHECK_IN' }
    : { address: technician.base_location || '', source: 'BASE_LOCATION' });
}

export function lockoutRouteCanBeRecommended(route, job) {
  return !isUrgent(job) || !greenTechnicians.includes(route.name.trim().toLowerCase()) || route.eta <= 20;
}

export function rankRoutes(routes, job) {
  const kind = jobKind(job.job_type);
  const lockoutPriority = isUrgent(job) || kind === 'CAR_LOCK_CHANGE';
  const address = job.address || '';
  let area = job.dispatch_area;
  if (!area) {
    if (/\bNY\s*,?\s*\d{5}\b|\bNew York\s*,?\s*\d{5}\b/i.test(address)) area = 'NEW_YORK';
    else if (/\blyndhurst\b/i.test(address)) area = 'LYNDHURST';
    else if (/\bnewark\b/i.test(address)) area = 'NEWARK';
  }
  const carKey = kind === 'CAR_KEY';
  const regional = {
    NEWARK_NORTH: ['osher'],
    NEWARK: carKey ? ['ofek'] : lockoutPriority ? ['amir'] : [],
    NEWARK_SOUTH: carKey ? ['liron'] : lockoutPriority ? ['yuval'] : [],
    SOUTH: carKey ? ['liron'] : lockoutPriority ? ['yuval'] : [],
    LYNDHURST: carKey ? ['liron'] : [],
    NEW_YORK: ['osher', 'ofek', 'amir']
  }[area] || [];
  return routes.map(route => {
    const eta = route.eta_minutes + route.wait;
    const name = route.name.toLowerCase();
    const green = greenTechnicians.includes(name);
    const preferred = carKey ? green : !lockoutPriority || !green;
    const regionalPreference = regional.includes(name);
    const score = eta + (preferred || regionalPreference ? 0 : 10) - (regionalPreference ? 8 : 0);
    return { ...route, eta, score };
  }).sort((a, b) => {
    if (isUrgent(job)) {
      const areaOrder = Number(isOutOfArea(a.eta_minutes)) - Number(isOutOfArea(b.eta_minutes));
      const groupOrder = Number(greenTechnicians.includes(a.name.trim().toLowerCase())) -
        Number(greenTechnicians.includes(b.name.trim().toLowerCase()));
      if (areaOrder || groupOrder) return areaOrder || groupOrder;
    } else {
      const targetOrder = Number(a.eta > 45) - Number(b.eta > 45);
      if (targetOrder) return targetOrder;
    }
    return a.score - b.score || a.eta - b.eta || a.name.localeCompare(b.name);
  });
}

export function isOutOfArea(drivingMinutes) {
  return Number.isFinite(drivingMinutes) && drivingMinutes > 60;
}

export function allRoutesOutOfArea(routes, skipped) {
  return routes.length > 0 && skipped.length === 0 &&
    routes.every(route => isOutOfArea(route.eta_minutes));
}

export function confirmationDue(job, now = Date.now()) {
  return job.status === 'ASSIGNED' && Number.isFinite(Date.parse(job.assigned_at)) &&
    now - Date.parse(job.assigned_at) >= 5 * 60_000;
}

export function rosterAddressKey(value) {
  const aliases = { street: 'st', avenue: 'ave', drive: 'dr', road: 'rd', court: 'ct', boulevard: 'blvd', place: 'pl', lane: 'ln', terrace: 'ter', parkway: 'pkwy' };
  return String(value ?? '').toLowerCase()
    .replace(/\b(street|avenue|drive|road|court|boulevard|place|lane|terrace|parkway)\b/g, word => aliases[word])
    .replace(/[^a-z0-9]/g, '');
}

function similarJobAddress(left, right) {
  function parts(address) {
    const match = String(address || '').trim().match(/^(\d+[a-z]?(?:-\d+)?)\s+(.+?)[, ]+(NJ|NY|PA|CT|DE)[, ]+(\d{5})(?:-\d{4})?$/i);
    if (!match) return null;
    const streetCity = rosterAddressKey(match[2]).replace(/^north/, 'n').replace(/^south/, 's')
      .replace(/^east/, 'e').replace(/^west/, 'w');
    return { house: match[1].toLowerCase(), region: match[3].toUpperCase() + match[4], streetCity };
  }
  const a = parts(left), b = parts(right);
  if (!a || !b || a.house !== b.house || a.region !== b.region) return false;
  const x = a.streetCity, y = b.streetCity;
  if (x === y) return true;
  if (Math.min(x.length, y.length) < 8 || Math.abs(x.length - y.length) > 1) return false;
  let i = 0;
  while (i < x.length && x[i] === y[i]) i++;
  if (x.length === y.length) return x.slice(i + 1) === y.slice(i + 1);
  return x.length > y.length ? x.slice(i + 1) === y.slice(i) : x.slice(i) === y.slice(i + 1);
}

export function duplicateReason(job, other) {
  const clean = value => String(value ?? '').toLowerCase().trim().replace(/[^a-z0-9]/g, '');
  const address = value => clean(String(value ?? '').toLowerCase().replace(
    /\b(street|avenue|drive|road|court|boulevard|place|lane)\b/g,
    word => ({ street: 'st', avenue: 'ave', drive: 'dr', road: 'rd', court: 'ct', boulevard: 'blvd', place: 'pl', lane: 'ln' })[word]
  ));
  const phone = value => String(value ?? '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  const same = (field, normalize, other) => {
    const key = normalize(job[field]);
    return !!key && key === normalize(other[field]);
  };
  if (other.id === job.id || other.status === 'DUPLICATE') return '';
  if (job.company_id === other.company_id && same('external_job_id', clean, other)) return terminalStatuses.includes(other.status) ? '' : 'Same company job ID';
  if (!terminalStatuses.includes(other.status) && similarJobAddress(job.address, other.address)) return 'Similar address · ' + other.address;
  if (Math.abs(Date.parse(job.created_at || new Date()) - Date.parse(other.created_at)) > 48 * 3_600_000) return '';
  if (jobKind(job.job_type) !== jobKind(other.job_type)) return '';
  if (clean(job.apartment) && clean(other.apartment) && !same('apartment', clean, other)) return '';
  if (clean(job.car_model) && clean(other.car_model) && !same('car_model', clean, other)) return '';
  if (same('customer_phone', phone, other)) return 'Same phone · ' + other.customer_phone;
  if (same('address', address, other)) return 'Same address · ' + other.address;
  if (same('customer_name', clean, other) && same('car_model', clean, other)) {
    return 'Same customer and vehicle · ' + other.customer_name + ', ' + other.car_model;
  }
  return '';
}

export function duplicateCandidates(job, jobs) {
  return jobs.filter(other => duplicateReason(job, other));
}

export function reportForDay(jobs, date) {
  const occurs = (value) => Number.isFinite(Date.parse(value)) && day(new Date(value)) === date;
  return jobs.reduce((report, job) => {
    if (occurs(job.created_at)) report.received++;
    if (occurs(job.assigned_at)) report.assigned++;
    if (occurs(job.completed_at) && job.status === 'COMPLETED') report.completed++;
    if (occurs(job.created_at) && job.status === 'DUPLICATE') report.duplicates++;
    if (occurs(job.created_at) && job.status === 'CANCELLED') report.cancelledFromIntake++;
    return report;
  }, { received: 0, assigned: 0, completed: 0, duplicates: 0, cancelledFromIntake: 0 });
}
