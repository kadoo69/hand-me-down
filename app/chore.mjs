import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MONTHS = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

const MONTH_PAT =
  '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';

const DATE_RE = new RegExp(
  [
    // 1. ISO: YYYY-MM-DD or YYYY/MM/DD
    `\\b(\\d{4})[-/](\\d{1,2})[-/](\\d{1,2})\\b`,
    // 2. Day first: 28 Dec, 28-30 Dec, 2nd of Jan 2027
    `\\b(\\d{1,2})(?:st|nd|rd|th)?(?:\\s*(?:-|–|to)\\s*(\\d{1,2})(?:st|nd|rd|th)?)?\\s+(?:of\\s+)?(${MONTH_PAT})(?:\\.|\\b)(?:,?\\s+(\\d{4})\\b)?`,
    // 3. Month first: Dec 28, Dec 28-30, Dec. 28, 2026
    `\\b(${MONTH_PAT})(?:\\.|\\b)\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:\\s*(?:-|–|to)\\s*(\\d{1,2})(?:st|nd|rd|th)?\\b(?!\\s+(?:of\\s+)?${MONTH_PAT}(?:\\.|\\b)))?(?:,?\\s+(\\d{4})\\b)?`,
  ].join('|'),
  'gi',
);

function makeUtcDate(year, month, day) {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const ms = Date.UTC(year, month - 1, day);
  const d = new Date(ms);
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) {
    return null;
  }
  return ms;
}

function toIsoDate(ms) {
  const d = new Date(ms);
  const y = String(d.getUTCFullYear()).padStart(4, '0');
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function resolveDate(explicitYear, month, day, todayUtcMs, todayYear) {
  if (explicitYear !== null) {
    return makeUtcDate(explicitYear, month, day);
  }
  let best = null;
  let bestDist = Infinity;
  for (const y of [todayYear - 1, todayYear, todayYear + 1]) {
    const ms = makeUtcDate(y, month, day);
    if (ms === null) continue;
    const dist = Math.abs(ms - todayUtcMs);
    if (dist < bestDist) {
      bestDist = dist;
      best = ms;
    }
  }
  return best;
}

export function parseNoticeDate(notice, now = new Date()) {
  if (typeof notice !== 'string' || !notice.trim()) return null;
  const ref = now instanceof Date ? now : new Date(now);
  const todayYear = ref.getUTCFullYear();
  const todayUtcMs = Date.UTC(todayYear, ref.getUTCMonth(), ref.getUTCDate());

  const dates = [];
  DATE_RE.lastIndex = 0;
  let m;
  while ((m = DATE_RE.exec(notice)) !== null) {
    if (m[1]) {
      const ms = resolveDate(Number(m[1]), Number(m[2]), Number(m[3]), todayUtcMs, todayYear);
      if (ms !== null) dates.push(ms);
    } else if (m[4]) {
      const month = MONTHS[m[6].toLowerCase()];
      const year = m[7] ? Number(m[7]) : null;
      const d1 = resolveDate(year, month, Number(m[4]), todayUtcMs, todayYear);
      if (d1 !== null) dates.push(d1);
      if (m[5]) {
        const d2 = resolveDate(year, month, Number(m[5]), todayUtcMs, todayYear);
        if (d2 !== null) dates.push(d2);
      }
    } else if (m[8]) {
      const month = MONTHS[m[8].toLowerCase()];
      const year = m[11] ? Number(m[11]) : null;
      const d1 = resolveDate(year, month, Number(m[9]), todayUtcMs, todayYear);
      if (d1 !== null) dates.push(d1);
      if (m[10]) {
        const d2 = resolveDate(year, month, Number(m[10]), todayUtcMs, todayYear);
        if (d2 !== null) dates.push(d2);
      }
    }
  }

  if (dates.length === 0) return null;
  const latest = Math.max(...dates);
  return { ms: latest, iso: toIsoDate(latest) };
}

export function stableChoreId(notice, dateIso) {
  const hash = createHash('sha256').update(String(notice)).digest('hex').slice(0, 12);
  return `clear-notice-${dateIso}-${hash}`;
}

async function fetchJson(fetchFn, url, { method = 'GET', body, timeoutMs = 12_000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, {
      method,
      ...(body !== undefined
        ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
        : {}),
      signal: controller.signal,
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    return { ok: res.ok, status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
}

export async function runChore({
  counter,
  fetch: fetchFn = globalThis.fetch,
  now = () => new Date(),
  timeoutMs = 12_000,
}) {
  if (typeof counter !== 'string' || !counter) {
    throw new Error('counter URL is required');
  }
  const base = counter.replace(/\/+$/, '');
  const current = typeof now === 'function' ? now() : now instanceof Date ? now : new Date(now);
  const todayUtcMs = Date.UTC(current.getUTCFullYear(), current.getUTCMonth(), current.getUTCDate());

  const siteRes = await fetchJson(fetchFn, `${base}/site`, { timeoutMs });
  if (!siteRes.ok || !siteRes.data || typeof siteRes.data !== 'object') {
    return {
      changed: false,
      refused: siteRes.status === 403,
      step: 'site',
      status: siteRes.status,
      why: siteRes.data?.why || 'Could not read site.',
    };
  }

  const siteObj =
    siteRes.data.site && typeof siteRes.data.site === 'object' ? siteRes.data.site : siteRes.data;
  const notice = typeof siteObj.notice === 'string' ? siteObj.notice.trim() : '';
  if (!notice) {
    return { changed: false, reason: 'no notice' };
  }

  const parsed = parseNoticeDate(notice, current);
  if (!parsed) {
    return { changed: false, reason: 'no date' };
  }
  // 31 December lasts until noon on 1 January UTC in the last places on Earth, so wait for that.
  if (current.getTime() < parsed.ms + 36 * 3_600_000) {
    return { changed: false, reason: 'not expired', date: parsed.iso };
  }

  const job = { do: 'notice', value: '' };
  // The day is part of the id: a repeat run today is harmless, but the same notice posted again later is still cleared.
  const id = `${stableChoreId(notice, parsed.iso)}-${toIsoDate(todayUtcMs)}`;

  const tryRes = await fetchJson(fetchFn, `${base}/try`, {
    method: 'POST',
    body: { jobs: [job] },
    timeoutMs,
  });
  if (!tryRes.ok || !tryRes.data?.ok || tryRes.data.version === undefined || tryRes.data.version === null) {
    return {
      changed: false,
      refused: true,
      step: 'try',
      status: tryRes.status,
      why: tryRes.data?.why || 'Counter refused preview.',
    };
  }

  const doRes = await fetchJson(fetchFn, `${base}/do`, {
    method: 'POST',
    body: { jobs: [job], version: tryRes.data.version, id },
    timeoutMs,
  });
  if (!doRes.ok || doRes.data?.ok === false) {
    return {
      changed: false,
      refused: true,
      step: 'do',
      status: doRes.status,
      why: doRes.data?.why || 'Counter refused change.',
    };
  }

  return {
    changed: !doRes.data?.alreadyDone,
    id,
    date: parsed.iso,
    was: notice,
    now: '',
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const counter = process.env.COUNTER;
  if (!counter) {
    process.stderr.write('COUNTER environment variable is required\n');
    process.exit(1);
  }
  runChore({ counter })
    .then((result) => {
      process.stdout.write(`${JSON.stringify(result)}\n`);
    })
    .catch((err) => {
      process.stderr.write(`${err.message}\n`);
      process.exit(1);
    });
}
