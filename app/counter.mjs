import http from 'node:http';
import { createDoor } from './door.mjs';

const MAX_BODY_BYTES = 4000;
const MAX_BATCH_JOBS = 12;
const MAX_LOG = 200;
const MAX_READS = 3000;
const MAX_DONE = 200;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
// Reject C0/C1 controls, DEL, Unicode line/paragraph separators, Bidi controls, and < >.
const BAD_TEXT = /[\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u2028-\u202E\u2066-\u2069<>]/;
const HOURS_RE = /^(Closed|(?:0|[1-9]|1\d|2[0-3]) to (?:0|[1-9]|1\d|2[0-4]))$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const MAX_CHAIN_NAMES = 5;
const MAX_ACTIVE_LINKS = 20;
const MAX_PARENT_WALK = 100;
const NOT_A_GIFT = 'This is not a gift from here.';
const STALE_WHY = 'The website changed a moment ago. Look again.';
const ONLY_PASS_WHAT_YOU_HAVE = 'You can only pass on what you have.';
const PASSED_ENOUGH_WHY = 'This has been passed on enough times.';

// Serialize all work on the same store object, even across different gifts.
const storeLocks = new WeakMap();

function withStoreLock(store, fn) {
  const prev = storeLocks.get(store) || Promise.resolve();
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => gate);
  storeLocks.set(store, tail);

  return prev.then(async () => {
    try {
      return await fn();
    } finally {
      release();
      if (storeLocks.get(store) === tail) {
        storeLocks.delete(store);
      }
    }
  });
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function toNullProtoMap(obj, cloneValues = false) {
  const out = Object.create(null);
  if (isPlainObject(obj)) {
    for (const [k, v] of Object.entries(obj)) {
      out[k] = cloneValues ? structuredClone(v) : v;
    }
  }
  return out;
}

function normalizeState(raw) {
  const counts = Object.create(null);
  if (isPlainObject(raw?.counts)) {
    for (const [day, map] of Object.entries(raw.counts)) {
      counts[day] = toNullProtoMap(map);
    }
  }

  const startPrices = Object.create(null);
  if (isPlainObject(raw?.startPrices)) {
    for (const [day, fieldMap] of Object.entries(raw.startPrices)) {
      const fields = Object.create(null);
      if (isPlainObject(fieldMap)) {
        for (const [field, keyMap] of Object.entries(fieldMap)) {
          fields[field] = toNullProtoMap(keyMap);
        }
      }
      startPrices[day] = fields;
    }
  }

  const done = toNullProtoMap(raw?.done, true);
  const doneOrder = [];
  const doneSeen = new Set();
  if (Array.isArray(raw?.doneOrder)) {
    for (const id of raw.doneOrder) {
      if (typeof id === 'string' && Object.hasOwn(done, id) && !doneSeen.has(id)) {
        doneSeen.add(id);
        doneOrder.push(id);
      }
    }
  }
  for (const id of Object.keys(done)) {
    if (!doneSeen.has(id)) {
      doneSeen.add(id);
      doneOrder.push(id);
    }
  }

  const undone = toNullProtoMap(raw?.undone, true);
  const undoneOrder = [];
  const undoneSeen = new Set();
  if (Array.isArray(raw?.undoneOrder)) {
    for (const id of raw.undoneOrder) {
      if (typeof id === 'string' && Object.hasOwn(undone, id) && !undoneSeen.has(id)) {
        undoneSeen.add(id);
        undoneOrder.push(id);
      }
    }
  }
  for (const id of Object.keys(undone)) {
    if (!undoneSeen.has(id)) {
      undoneSeen.add(id);
      undoneOrder.push(id);
    }
  }

  return {
    counts,
    startPrices,
    log: Array.isArray(raw?.log) ? structuredClone(raw.log) : [],
    reads: Array.isArray(raw?.reads) ? structuredClone(raw.reads) : [],
    active: Array.isArray(raw?.active) ? structuredClone(raw.active) : [],
    doneOrder,
    done,
    undoneOrder,
    undone,
    pending: isPlainObject(raw?.pending) ? structuredClone(raw.pending) : null,
  };
}

function cloneState(state) {
  return normalizeState(state);
}

function pruneState(state, today) {
  const nextCounts = Object.create(null);
  if (Object.hasOwn(state.counts, today)) {
    nextCounts[today] = state.counts[today];
  }
  state.counts = nextCounts;

  const nextStartPrices = Object.create(null);
  if (Object.hasOwn(state.startPrices, today)) {
    nextStartPrices[today] = state.startPrices[today];
  }
  state.startPrices = nextStartPrices;

  if (state.log.length > MAX_LOG) {
    state.log = state.log.slice(-MAX_LOG);
  }
  if (state.reads.length > MAX_READS * 2) {
    state.reads = state.reads.slice(-MAX_READS * 2);
  }
  if (state.active.length > MAX_LOG) {
    state.active = state.active.slice(-MAX_LOG);
  }
  while (state.doneOrder.length > MAX_DONE) {
    const oldest = state.doneOrder.shift();
    delete state.done[oldest];
  }
  while (state.undoneOrder.length > MAX_DONE) {
    const oldest = state.undoneOrder.shift();
    delete state.undone[oldest];
  }
}

function isLentSpec(spec) {
  return (
    isPlainObject(spec) &&
    typeof spec.do === 'string' &&
    spec.do.length > 0 &&
    !FORBIDDEN_KEYS.has(spec.do) &&
    Number.isInteger(spec.perDay) &&
    spec.perDay >= 1 &&
    typeof spec.field === 'string' &&
    spec.field.length > 0 &&
    !FORBIDDEN_KEYS.has(spec.field)
  );
}

function hasSafeOwnKey(map, key) {
  return typeof key === 'string' && !FORBIDDEN_KEYS.has(key) && Object.hasOwn(map, key);
}

function hasAtMostTwoDecimals(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return false;
  if (Math.abs(n) >= 1e21) return true;
  return Number(n.toFixed(2)) === n;
}

function withinMaxMove(nextVal, baseVal, maxMove) {
  if (typeof maxMove !== 'number') return true;
  if (hasAtMostTwoDecimals(baseVal) && Math.abs(baseVal) < 1e13 && Math.abs(nextVal) < 1e13) {
    const baseCents = Math.round(baseVal * 100);
    const nextCents = Math.round(nextVal * 100);
    const diffCents = Math.abs(nextCents - baseCents);
    const allowed = baseCents * maxMove;
    const eps = Math.max(1e-9, allowed * 1e-12);
    return diffCents <= allowed + eps;
  }
  return Math.abs(nextVal - baseVal) <= baseVal * maxMove * (1 + 1e-9);
}

function canonicalJobKey(job) {
  if (!isPlainObject(job)) return null;
  const doName = Object.hasOwn(job, 'do') ? job.do : undefined;
  if (typeof doName !== 'string') return null;
  const hasKey = Object.hasOwn(job, 'key') && job.key !== undefined;
  const key = hasKey ? job.key : null;
  const value = Object.hasOwn(job, 'value') ? job.value : undefined;
  if (typeof value === 'number' && !Number.isFinite(value)) return null;
  return JSON.stringify({ d: doName, hasKey, k: key, v: value === undefined ? null : value });
}

function canonicalJobsKey(jobs) {
  if (!Array.isArray(jobs)) return null;
  const parts = [];
  for (const job of jobs) {
    const k = canonicalJobKey(job);
    if (k === null) return null;
    parts.push(k);
  }
  return JSON.stringify(parts);
}

// What the shop's prices were when the day began. The shop's own record wins over one gift's.
function sharedStarts(saved, today, own) {
  const out = Object.create(null);
  const shared = isPlainObject(saved) && saved.day === today ? saved.starts : null;
  for (const from of [own, shared]) {
    if (!isPlainObject(from)) continue;
    for (const [field, keys] of Object.entries(from)) {
      out[field] ??= Object.create(null);
      if (isPlainObject(keys)) for (const [key, value] of Object.entries(keys)) out[field][key] = value;
    }
  }
  return out;
}

function getStartPrice(startPricesForDay, field, key, fallback) {
  if (
    startPricesForDay &&
    Object.hasOwn(startPricesForDay, field) &&
    startPricesForDay[field] &&
    Object.hasOwn(startPricesForDay[field], key)
  ) {
    return startPricesForDay[field][key];
  }
  return fallback;
}

function setPatchField(patch, field, key, value) {
  if (key === null) {
    patch[field] = value;
  } else {
    if (!Object.hasOwn(patch, field)) patch[field] = {};
    patch[field][key] = value;
  }
}

function findMismatch(site, patch) {
  if (!isPlainObject(site) || !isPlainObject(patch)) return 'the site';
  for (const [field, expected] of Object.entries(patch)) {
    if (FORBIDDEN_KEYS.has(field) || !Object.hasOwn(site, field)) return field;
    const actual = site[field];
    if (isPlainObject(expected)) {
      if (!isPlainObject(actual)) return field;
      for (const [key, expectedVal] of Object.entries(expected)) {
        if (FORBIDDEN_KEYS.has(key) || !Object.hasOwn(actual, key)) return `${field} (${key})`;
        if (actual[key] !== expectedVal) return `${field} (${key})`;
      }
    } else if (actual !== expected) {
      return field;
    }
  }
  return null;
}

function applyPatch(site, patch) {
  const next = structuredClone(site);
  for (const [field, val] of Object.entries(patch)) {
    if (isPlainObject(val)) {
      for (const [key, subVal] of Object.entries(val)) {
        next[field][key] = subVal;
      }
    } else {
      next[field] = val;
    }
  }
  return next;
}

function usedCount(dayCounts, doName) {
  return dayCounts && Object.hasOwn(dayCounts, doName) ? dayCounts[doName] : 0;
}

export function plan(site, job, jobsConfig, { startPricesForDay = null } = {}) {
  const res = planBatch(site, [job], jobsConfig, { startPricesForDay, checkLimits: false });
  if (!res.ok) return { ok: false, why: res.why };
  const ch = res.changes[0];
  return { ok: true, site: res.site, was: ch.was, now: ch.now };
}

export function planBatch(site, jobs, jobsConfig, { startPricesForDay = null, dayCounts = null, checkLimits = true } = {}) {
  const giver = typeof jobsConfig?.giver === 'string' && jobsConfig.giver ? jobsConfig.giver : 'The giver';
  const list = Array.isArray(jobsConfig?.jobs) ? jobsConfig.jobs : [];
  const no = (why, at) => (at === undefined ? { ok: false, why } : { ok: false, why, at });

  if (!isPlainObject(site)) return no('The site data could not be read.', 0);
  if (!Array.isArray(jobs) || jobs.length < 1 || jobs.length > MAX_BATCH_JOBS) {
    return no(`Send between 1 and ${MAX_BATCH_JOBS} jobs.`);
  }

  const draft = structuredClone(site);
  const seenTargets = new Set();
  const changes = [];
  const changeIndices = [];
  const before = {};
  const after = {};
  const priceStarts = [];

  for (let i = 0; i < jobs.length; i += 1) {
    const job = jobs[i];
    if (!isPlainObject(job) || typeof job.do !== 'string') {
      return no(`${giver} did not lend that.`, i);
    }

    const spec = list.find((j) => isLentSpec(j) && j.do === job.do);
    if (!spec || !Object.hasOwn(draft, spec.field)) {
      return no(`${giver} did not lend that.`, i);
    }

    const target = draft[spec.field];

    if (spec.type === 'text') {
      const max = typeof spec.max === 'number' ? spec.max : 80;
      if (typeof job.value !== 'string' || job.value.length > max || BAD_TEXT.test(job.value)) {
        return no(
          `A notice must be plain text, up to ${max} characters, without control characters or < >.`,
          i,
        );
      }

      if (typeof target === 'string') {
        if (Object.hasOwn(job, 'key') && job.key !== undefined) {
          return no(`${spec.label} does not take a key.`, i);
        }
        const targetId = JSON.stringify([spec.field, null]);
        if (seenTargets.has(targetId)) {
          return no(`Only one job per request can change ${spec.field}.`, i);
        }
        seenTargets.add(targetId);

        const prev = target;
        if (job.value !== prev) {
          draft[spec.field] = job.value;
          setPatchField(before, spec.field, null, prev);
          setPatchField(after, spec.field, null, job.value);
          changes.push({
            job: structuredClone(job),
            was: prev || 'No notice',
            now: job.value || 'No notice',
          });
          changeIndices.push(i);
        }
        continue;
      }

      if (isPlainObject(target)) {
        if (!hasSafeOwnKey(target, job.key)) {
          return no('That entry is not on the site.', i);
        }
        const targetId = JSON.stringify([spec.field, job.key]);
        if (seenTargets.has(targetId)) {
          return no(`Only one job per request can change ${spec.field} (${job.key}).`, i);
        }
        seenTargets.add(targetId);

        const prev = target[job.key];
        if (job.value !== prev) {
          target[job.key] = job.value;
          setPatchField(before, spec.field, job.key, prev);
          setPatchField(after, spec.field, job.key, job.value);
          changes.push({
            job: structuredClone(job),
            was: `${job.key} ${prev || 'Empty'}`,
            now: `${job.key} ${job.value || 'Empty'}`,
          });
          changeIndices.push(i);
        }
        continue;
      }

      return no(`${giver} did not lend that.`, i);
    }

    if (spec.type === 'number') {
      if (!isPlainObject(target) || !hasSafeOwnKey(target, job.key)) {
        return no('That item is not on the menu.', i);
      }
      const targetId = JSON.stringify([spec.field, job.key]);
      if (seenTargets.has(targetId)) {
        return no(`Only one job per request can change ${spec.field} (${job.key}).`, i);
      }
      seenTargets.add(targetId);

      if (typeof job.value !== 'number' || !Number.isFinite(job.value)) {
        return no('A price must be a finite number.', i);
      }
      if (!(job.value > 0)) {
        return no('A price must be greater than zero.', i);
      }
      if (!hasAtMostTwoDecimals(job.value)) {
        return no('A price can have at most 2 decimal places.', i);
      }

      const oldVal = target[job.key];
      if (typeof oldVal !== 'number' || !Number.isFinite(oldVal) || !(oldVal > 0)) {
        return no('That item cannot be repriced.', i);
      }

      const baseVal = getStartPrice(startPricesForDay, spec.field, job.key, oldVal);
      if (typeof baseVal !== 'number' || !Number.isFinite(baseVal) || !(baseVal > 0)) {
        return no('That item cannot be repriced.', i);
      }

      if (typeof spec.maxMove === 'number' && !withinMaxMove(job.value, baseVal, spec.maxMove)) {
        const pct = Math.round(spec.maxMove * 100);
        return no(`Prices can move by ${pct}% at most in a day. Ask ${giver} for more.`, i);
      }

      if (job.value !== oldVal) {
        target[job.key] = job.value;
        setPatchField(before, spec.field, job.key, oldVal);
        setPatchField(after, spec.field, job.key, job.value);
        priceStarts.push({ field: spec.field, key: job.key, value: baseVal });
        changes.push({
          job: structuredClone(job),
          was: `${job.key} ${oldVal.toFixed(2)}`,
          now: `${job.key} ${job.value.toFixed(2)}`,
        });
        changeIndices.push(i);
      }
      continue;
    }

    // One of a short list the giver wrote down, such as the colours of a page.
    if (spec.type === 'choice') {
      if (typeof target !== 'string' || (Object.hasOwn(job, 'key') && job.key !== undefined)) return no(`${giver} did not lend that.`, i);
      const targetId = JSON.stringify([spec.field, null]);
      if (seenTargets.has(targetId)) return no(`Only one job per request can change ${spec.field}.`, i);
      seenTargets.add(targetId);
      if (typeof job.value !== 'string' || !Array.isArray(spec.options) || !spec.options.includes(job.value)) return no('That is not one of the choices.', i);
      if (job.value !== target) {
        draft[spec.field] = job.value;
        setPatchField(before, spec.field, null, target);
        setPatchField(after, spec.field, null, job.value);
        changes.push({ job: structuredClone(job), was: target, now: job.value });
        changeIndices.push(i);
      }
      continue;
    }

    if (spec.type === 'hours') {
      if (!isPlainObject(target) || !hasSafeOwnKey(target, job.key)) {
        return no('That day is not on the site.', i);
      }
      const targetId = JSON.stringify([spec.field, job.key]);
      if (seenTargets.has(targetId)) {
        return no(`Only one job per request can change ${spec.field} (${job.key}).`, i);
      }
      seenTargets.add(targetId);

      if (typeof job.value !== 'string' || !HOURS_RE.test(job.value)) {
        return no('Hours must look like "8 to 4" or "Closed".', i);
      }

      const oldVal = target[job.key];
      if (job.value !== oldVal) {
        target[job.key] = job.value;
        setPatchField(before, spec.field, job.key, oldVal);
        setPatchField(after, spec.field, job.key, job.value);
        changes.push({
          job: structuredClone(job),
          was: `${job.key} ${oldVal}`,
          now: `${job.key} ${job.value}`,
        });
        changeIndices.push(i);
      }
      continue;
    }

    return no(`${giver} did not lend that.`, i);
  }

  if (changes.length === 0) {
    return no('That is already so.', 0);
  }

  if (checkLimits) {
    const batchCounts = Object.create(null);
    for (let idx = 0; idx < changes.length; idx += 1) {
      const ch = changes[idx];
      const doName = ch.job.do;
      const spec = list.find((j) => isLentSpec(j) && j.do === doName);
      const used = usedCount(dayCounts, doName);
      const inBatch = Object.hasOwn(batchCounts, doName) ? batchCounts[doName] : 0;
      if (used + inBatch + 1 > spec.perDay) {
        return no(
          `Daily limit reached for ${(spec.label || doName).toLowerCase()}. Try again tomorrow.`,
          changeIndices[idx],
        );
      }
      batchCounts[doName] = inBatch + 1;
    }
  }

  return { ok: true, site: draft, changes, before, after, priceStarts };
}

function send(res, status, payload, extraHeaders = {}) {
  if (res.writableEnded) return;
  const text = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    ...extraHeaders,
  });
  res.end(text);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;

    const fail = (status, why) => {
      if (settled) return;
      settled = true;
      const err = new Error(why);
      err.status = status;
      err.why = why;
      reject(err);
    };

    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        req.resume();
        fail(413, 'Request body is too large.');
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) {
        fail(400, 'Could not read that JSON.');
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        fail(400, 'Could not read that JSON.');
        return;
      }
      if (!isPlainObject(parsed)) {
        fail(400, 'Request body must be a JSON object.');
        return;
      }
      settled = true;
      resolve(parsed);
    });

    req.on('error', () => fail(400, 'Could not read the request.'));
  });
}

function sendStoreError(res, err) {
  if (err?.code === 'CONFLICT') {
    return send(res, 409, { ok: false, stale: true, why: STALE_WHY });
  }
  if (err?.code === 'TIMEOUT') {
    return send(res, 504, { ok: false, why: 'The site store timed out. Please try again.' });
  }
  return send(res, 502, { ok: false, why: 'The site store could not complete that request.' });
}

function defaultIdentify(req) {
  if (Array.isArray(req.rawHeaders)) {
    let count = 0;
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      if (typeof req.rawHeaders[i] === 'string' && req.rawHeaders[i].toLowerCase() === 'sprite-name') {
        count += 1;
        if (count > 1) return null;
      }
    }
  }
  const val = req.headers?.['sprite-name'];
  if (typeof val !== 'string' || !val.trim() || val.includes(',')) return null;
  return val;
}

function readLinkHeader(req) {
  let rawCount = 0;
  if (Array.isArray(req.rawHeaders)) {
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      if (typeof req.rawHeaders[i] === 'string' && req.rawHeaders[i].toLowerCase() === 'x-link') {
        rawCount += 1;
      }
    }
  }
  const hasHeader =
    rawCount > 0 ||
    (req.headers && Object.hasOwn(req.headers, 'x-link') && req.headers['x-link'] !== undefined);
  if (!hasHeader) return { present: false, hash: null };
  if (rawCount > 1) return { present: true, hash: null };
  const val = req.headers?.['x-link'];
  if (typeof val !== 'string' || !HEX64_RE.test(val)) {
    return { present: true, hash: null };
  }
  return { present: true, hash: val };
}

function isUntilPassed(until, nowDate) {
  if (until === undefined || until === null) return false;
  if (typeof until !== 'string') return true;
  const t = Date.parse(until);
  return Number.isNaN(t) || t <= nowDate.getTime();
}

function buildLinkIndex(gift) {
  const rootNode = {
    hash: gift.linkHash,
    parent: null,
    to: gift.to,
    jobs: Array.isArray(gift.jobs) ? gift.jobs : [],
    until: gift.until ?? null,
    back: Boolean(gift.back),
    isRoot: true,
  };
  const rawLinks = Array.isArray(gift.links) ? gift.links : [];
  const byHash = new Map();
  if (typeof rootNode.hash === 'string') {
    byHash.set(rootNode.hash, rootNode);
  }
  for (const link of rawLinks) {
    if (
      isPlainObject(link) &&
      typeof link.hash === 'string' &&
      HEX64_RE.test(link.hash) &&
      !byHash.has(link.hash)
    ) {
      byHash.set(link.hash, link);
    }
  }
  return { rootNode, rawLinks, byHash };
}

function isDescendantOf(node, ancestorHash, byHash) {
  if (!node || node.isRoot) return false;
  const visited = new Set([node.hash]);
  let curParent = node.parent;
  for (let step = 0; step < MAX_PARENT_WALK; step += 1) {
    if (typeof curParent !== 'string') return false;
    if (curParent === ancestorHash) return true;
    if (visited.has(curParent)) return false;
    visited.add(curParent);
    const parentNode = byHash.get(curParent);
    if (!parentNode || parentNode.isRoot) return false;
    curParent = parentNode.parent;
  }
  return false;
}

function computeEffectiveJobs(chainNodes) {
  const rootJobs = Array.isArray(chainNodes[0]?.jobs) ? chainNodes[0].jobs.filter(isLentSpec) : [];
  const effective = [];

  for (const rootSpec of rootJobs) {
    const spec = {
      do: rootSpec.do,
      label: rootSpec.label,
      field: rootSpec.field,
      type: rootSpec.type,
      perDay: rootSpec.perDay,
    };
    if (typeof rootSpec.max === 'number') spec.max = rootSpec.max;
    if (typeof rootSpec.maxMove === 'number') spec.maxMove = rootSpec.maxMove;
    if (Array.isArray(rootSpec.options)) spec.options = rootSpec.options;

    let ok = true;
    for (let i = 1; i < chainNodes.length; i += 1) {
      const nodeJobs = Array.isArray(chainNodes[i]?.jobs) ? chainNodes[i].jobs : [];
      const match = nodeJobs.find((j) => isPlainObject(j) && j.do === spec.do);
      if (!match) {
        ok = false;
        break;
      }
      if (match.perDay !== undefined) {
        if (!Number.isInteger(match.perDay) || match.perDay < 1) {
          ok = false;
          break;
        }
        spec.perDay = Math.min(spec.perDay, match.perDay);
      }
      if (match.maxMove !== undefined) {
        if (typeof match.maxMove !== 'number' || !Number.isFinite(match.maxMove) || !(match.maxMove > 0)) {
          ok = false;
          break;
        }
        spec.maxMove = spec.maxMove === undefined ? match.maxMove : Math.min(spec.maxMove, match.maxMove);
      }
      if (match.max !== undefined) {
        if (typeof match.max !== 'number' || !Number.isFinite(match.max) || !(match.max >= 0)) {
          ok = false;
          break;
        }
        spec.max = spec.max === undefined ? match.max : Math.min(spec.max, match.max);
      }
    }
    if (ok) effective.push(spec);
  }
  return effective;
}

function resolveLink(gift, linkHeader, nowDate) {
  const { rootNode, rawLinks, byHash } = buildLinkIndex(gift);

  if (!linkHeader.present) {
    if (isUntilPassed(rootNode.until, nowDate)) {
      return { ok: false, status: 403, payload: { ok: false, gone: true } };
    }
    const chainNodes = [rootNode];
    const chain = [gift.giver, rootNode.to];
    const activeLinks = rawLinks.filter((l) => isPlainObject(l) && l.back !== true).length;
    const passed = rawLinks
      .filter((l) => isPlainObject(l) && l.parent === rootNode.hash)
      .map((l) => ({
        id: typeof l.hash === 'string' ? l.hash.slice(0, 12) : '',
        to: l.to,
        jobs: Array.isArray(l.jobs) ? l.jobs.map((j) => (typeof j === 'string' ? j : j?.do)).filter(Boolean) : [],
        until: l.until ?? null,
        back: Boolean(l.back),
      }));
    const until = typeof rootNode.until === 'string' ? rootNode.until : null;
    return {
      ok: true,
      hasHeader: false,
      target: rootNode,
      from: gift.giver,
      chain,
      until,
      untilMs: until === null ? Infinity : Date.parse(until),
      effectiveJobs: computeEffectiveJobs(chainNodes),
      passed,
      canPass: chain.length < MAX_CHAIN_NAMES && activeLinks < MAX_ACTIVE_LINKS,
      by: gift.to,
      link: null,
      rawLinks,
      byHash,
    };
  }

  if (!linkHeader.hash || !byHash.has(linkHeader.hash)) {
    return { ok: false, status: 401, payload: { ok: false, locked: true, giver: gift.giver } };
  }

  const target = byHash.get(linkHeader.hash);
  const from = target.isRoot
    ? gift.giver
    : (typeof target.parent === 'string' && byHash.get(target.parent)?.to) || gift.giver;

  const pathNodes = [];
  const visited = new Set();
  let cur = target;
  let broken = false;

  for (let step = 0; step < MAX_PARENT_WALK; step += 1) {
    if (!cur || visited.has(cur.hash)) {
      broken = true;
      break;
    }
    visited.add(cur.hash);
    pathNodes.push(cur);
    if (cur.isRoot) break;
    if (typeof cur.parent !== 'string' || !byHash.has(cur.parent)) {
      broken = true;
      break;
    }
    cur = byHash.get(cur.parent);
  }
  if (!broken && !pathNodes[pathNodes.length - 1]?.isRoot) {
    broken = true;
  }

  if (broken) {
    return { ok: false, status: 403, payload: { ok: false, gone: true, from } };
  }

  for (const node of pathNodes) {
    if (node.back === true || isUntilPassed(node.until, nowDate)) {
      return { ok: false, status: 403, payload: { ok: false, gone: true, from } };
    }
  }

  const chainNodes = [...pathNodes].reverse();
  const chain = [gift.giver, ...chainNodes.map((n) => n.to)];
  let until = null;
  let untilMs = Infinity;
  for (const node of chainNodes) {
    if (typeof node.until === 'string') {
      const t = Date.parse(node.until);
      if (!Number.isNaN(t) && t < untilMs) {
        untilMs = t;
        until = node.until;
      }
    }
  }

  const activeLinks = rawLinks.filter((l) => isPlainObject(l) && l.back !== true).length;
  const passed = rawLinks
    .filter((l) => isPlainObject(l) && l.parent === target.hash)
    .map((l) => ({
      id: typeof l.hash === 'string' ? l.hash.slice(0, 12) : '',
      to: l.to,
      jobs: Array.isArray(l.jobs) ? l.jobs.map((j) => (typeof j === 'string' ? j : j?.do)).filter(Boolean) : [],
      until: l.until ?? null,
      back: Boolean(l.back),
    }));

  return {
    ok: true,
    hasHeader: true,
    target,
    from,
    chain,
    until,
    untilMs,
    effectiveJobs: computeEffectiveJobs(chainNodes),
    passed,
    canPass: chain.length < MAX_CHAIN_NAMES && activeLinks < MAX_ACTIVE_LINKS,
    by: target.to,
    link: target.hash,
    rawLinks,
    byHash,
  };
}

function commitPendingDo(state, pending, currentDay) {
  const recordDay = pending.day || currentDay;
  if (!Object.hasOwn(state.counts, recordDay)) {
    state.counts[recordDay] = Object.create(null);
  }
  for (const ch of pending.changes) {
    const doName = ch.job.do;
    const prev = usedCount(state.counts[recordDay], doName);
    state.counts[recordDay][doName] = prev + 1;
  }

  if (Array.isArray(pending.priceStarts) && pending.priceStarts.length > 0) {
    if (!Object.hasOwn(state.startPrices, recordDay)) {
      state.startPrices[recordDay] = Object.create(null);
    }
    for (const { field, key, value } of pending.priceStarts) {
      if (!Object.hasOwn(state.startPrices[recordDay], field)) {
        state.startPrices[recordDay][field] = Object.create(null);
      }
      if (!Object.hasOwn(state.startPrices[recordDay][field], key)) {
        state.startPrices[recordDay][field][key] = value;
      }
    }
  }

  const response = { ok: true, id: pending.id, changes: structuredClone(pending.changes) };
  const logEntry = {
    id: pending.id,
    action: 'do',
    changes: structuredClone(pending.changes),
    at: pending.at,
  };
  if (pending.by !== undefined) logEntry.by = pending.by;
  if (pending.link !== undefined) logEntry.link = pending.link;
  state.log.push(logEntry);

  const activeEntry = {
    id: pending.id,
    changes: structuredClone(pending.changes),
    before: structuredClone(pending.before),
    after: structuredClone(pending.after),
  };
  if (pending.by !== undefined) activeEntry.by = pending.by;
  if (pending.link !== undefined) activeEntry.link = pending.link;
  state.active.push(activeEntry);

  if (!Object.hasOwn(state.done, pending.id)) {
    state.doneOrder.push(pending.id);
  }
  const doneEntry = { jobsKey: pending.jobsKey, response: structuredClone(response) };
  if (pending.link !== undefined) doneEntry.link = pending.link;
  state.done[pending.id] = doneEntry;
  state.pending = null;
  pruneState(state, currentDay);
  return response;
}

function commitPendingUndo(state, pending, currentDay) {
  const top = state.active[state.active.length - 1];
  if (top && top.id === pending.id) {
    state.active.pop();
  }
  const response = { ok: true, id: pending.id, changes: structuredClone(pending.changes) };
  if (!Object.hasOwn(state.undone, pending.id)) {
    state.undoneOrder.push(pending.id);
  }
  state.undone[pending.id] = structuredClone(response);
  const logEntry = {
    id: pending.id,
    action: 'undo',
    changes: structuredClone(pending.changes),
    at: pending.at,
  };
  if (pending.by !== undefined) logEntry.by = pending.by;
  if (pending.link !== undefined) logEntry.link = pending.link;
  state.log.push(logEntry);
  state.pending = null;
  pruneState(state, currentDay);
  return response;
}

export function createCounter({ gifts, now = () => new Date(), identify, codes, lend } = {}) {
  if (typeof gifts !== 'function') {
    throw new Error('createCounter requires a gifts(name) function.');
  }
  const identifyFn = typeof identify === 'function' ? identify : defaultIdentify;
  const fallbackStateStores = new Map();
  const door = createDoor({ codes, now });
  // Even an address that is there but empty shuts the door.
  const forOne = (gift) => Object.hasOwn(gift, 'only');

  function currentDate() {
    return new Date(now());
  }

  function utcDay(date = currentDate()) {
    return date.toISOString().slice(0, 10);
  }

  function getStateStore(name, gift) {
    if (
      gift.stateStore &&
      typeof gift.stateStore.readState === 'function' &&
      typeof gift.stateStore.writeState === 'function'
    ) {
      return gift.stateStore;
    }
    if (!fallbackStateStores.has(name)) {
      let saved = null;
      fallbackStateStores.set(name, {
        async readState() {
          return saved === null ? null : cloneState(saved);
        },
        async writeState(next) {
          saved = cloneState(next);
        },
      });
    }
    return fallbackStateStores.get(name);
  }

  async function loadAndRecover(gift, persistence, today) {
    const raw = await persistence.readState();
    const state = normalizeState(raw);
    if (!state.pending) {
      return { state, current: null };
    }

    const pending = state.pending;
    const current = await gift.store.read();
    if (findMismatch(current.site, pending.after) === null) {
      if (pending.action === 'undo') {
        commitPendingUndo(state, pending, today);
      } else {
        commitPendingDo(state, pending, today);
      }
    } else {
      state.pending = null;
      pruneState(state, today);
    }
    await persistence.writeState(cloneState(state));
    return { state, current };
  }

  async function handle(req, res) {
    const name = await identifyFn(req);
    if (typeof name !== 'string' || !name.trim()) {
      return send(res, 403, { ok: false, why: NOT_A_GIFT });
    }

    const gift = await gifts(name);
    if (!isPlainObject(gift)) {
      return send(res, 403, { ok: false, why: NOT_A_GIFT });
    }
    if (gift.back === true) {
      return send(res, 403, { ok: false, gone: true });
    }

    const { method, url } = req;
    // The public page only: visitors lending made-up folders. Its rules are in lend.mjs.
    if (lend && gift.lends === true && url.startsWith('/lend/')) {
      let body = null;
      if (method === 'POST') {
        try {
          body = await readJsonBody(req);
        } catch (err) {
          return send(res, err.status || 400, { ok: false, why: err.why || 'Could not read that JSON.' }, err.status === 413 ? { connection: 'close' } : {});
        }
      }
      const [status, payload] = lend({ method, url, link: readLinkHeader(req).hash, owner: req.headers?.['x-owner'], body });
      return send(res, status, payload);
    }
    const fileId = method === 'GET' ? /^\/files\/(\d{1,20})$/.exec(url)?.[1] : undefined;
    const isGet = method === 'GET' && (url === '/jobs' || url === '/site' || url === '/log' || url === '/files' || fileId);
    const isPost =
      method === 'POST' &&
      (url === '/try' || url === '/do' || url === '/undo' || url === '/pass' || url === '/unpass' || (forOne(gift) && (url === '/door' || url === '/door/open')));
    if (!isGet && !isPost) {
      return send(res, 403, { ok: false });
    }

    if (!gift.store || typeof gift.store.read !== 'function' || typeof gift.store.write !== 'function') {
      return send(res, 502, { ok: false, why: 'The site store is not configured.' });
    }

    const linkHeader = readLinkHeader(req);

    let body = null;
    if (isPost) {
      try {
        body = await readJsonBody(req);
      } catch (err) {
        const headers = err.status === 413 ? { connection: 'close' } : {};
        return send(
          res,
          err.status || 400,
          { ok: false, why: err.why || 'Could not read that JSON.' },
          headers,
        );
      }
    }

    // Asking for a code and typing it in. This waits for WorkOS, so it does not hold up the site's other work.
    if (url === '/door' || url === '/door/open') {
      const known = resolveLink(gift, linkHeader, currentDate());
      if (!known.ok) return send(res, known.status, known.payload);
      if (!known.hasHeader || known.target.parent) return send(res, 403, { ok: false });
      const said = url === '/door' ? await door.ask(name, gift) : await door.open(name, gift, known.link, body.code);
      const status = { down: 502, many: 429, wait: 429, six: 400 }[said.state] || (said.ok ? 200 : 403);
      return send(res, status, said);
    }

    const persistence = getStateStore(name, gift);

    return withStoreLock(gift.store, async () => {
      // It may have been taken back while this request waited its turn.
      const still = await gifts(name);
      if (!isPlainObject(still) || still.back === true) {
        return send(res, 403, { ok: false, gone: true });
      }

      const nowDate = currentDate();
      const today = utcDay(nowDate);

      const resolved = resolveLink(still, linkHeader, nowDate);
      if (!resolved.ok) {
        return send(res, resolved.status, resolved.payload);
      }

      // A gift for one person opens to nothing but a live door session: not to its link alone, and not to a request with no link.
      if (forOne(still)) {
        if (!resolved.hasHeader || resolved.target.parent) return send(res, 403, { ok: false });
        if (!(await door.live(name, still, resolved.link, req.headers?.['x-door']))) {
          return send(res, 401, await door.shut(name, still));
        }
        resolved.canPass = false;
      }

      let state;
      let recoveredCurrent;
      try {
        ({ state, current: recoveredCurrent } = await loadAndRecover(still, persistence, today));
      } catch (err) {
        return sendStoreError(res, err);
      }

      const dayCounts = Object.hasOwn(state.counts, today) ? state.counts[today] : null;
      // The day's starting prices belong to the shop, not to one gift, so two gifts can never add their limits together.
      let startPricesForDay = Object.hasOwn(state.startPrices, today) ? state.startPrices[today] : null;
      if (still.starts) {
        try {
          startPricesForDay = sharedStarts(await still.starts.readState(), today, startPricesForDay);
        } catch (err) {
          return sendStoreError(res, err);
        }
      }
      const lentJobs = resolved.effectiveJobs;
      const effectiveGiftConfig = { ...still, jobs: lentJobs };

      if (method === 'GET' && url === '/jobs') {
        const payload = {
          ok: true,
          name,
          yarn: still.yarn,
          to: resolved.target.to,
          giver: still.giver,
          from: resolved.from,
          chain: resolved.chain,
          until: resolved.until,
          passed: resolved.passed,
          canPass: resolved.canPass,
          ...(still.folder && resolved.hasHeader && !resolved.target.parent ? { folder: still.folder.name } : {}),
          jobs: lentJobs.map((spec) => {
            const entry = {
              do: spec.do,
              label: spec.label,
              field: spec.field,
              type: spec.type,
              perDay: spec.perDay,
              left: Math.max(0, spec.perDay - usedCount(dayCounts, spec.do)),
            };
            if (spec.max !== undefined) entry.max = spec.max;
            if (spec.maxMove !== undefined) entry.maxMove = spec.maxMove;
            if (spec.options !== undefined) entry.options = spec.options;
            return entry;
          }),
        };
        if (!resolved.hasHeader) {
          payload.linkHash = still.linkHash;
        }
        return send(res, 200, payload);
      }

      // A lent folder belongs to the first link only. It is never passed on with the rest.
      if (method === 'GET' && (url === '/files' || fileId)) {
        const no = () => send(res, 403, { ok: false, why: `${still.giver} did not lend that.` });
        if (!still.folder || !still.files || !resolved.hasHeader || resolved.target.parent) return no();
        try {
          if (url === '/files') return send(res, 200, { ok: true, folder: still.folder.name, files: await still.files.list(still.folder.id) });
          const reads = state.reads.filter((r) => r.at.slice(0, 10) === today).length;
          if (reads >= MAX_READS) return send(res, 403, { ok: false, why: 'That is enough files for today.' });
          const got = await still.files.read(still.folder.id, fileId);
          state.reads.push({ at: nowDate.toISOString(), file: got ? got.name : null, ok: Boolean(got) });
          pruneState(state, today);
          await persistence.writeState(cloneState(state));
          return got ? send(res, 200, { ok: true, name: got.name, data: got.data.toString('base64') }) : send(res, 403, { ok: false, why: `${still.giver} did not lend that.`, ...(still.listed ? { listed: true } : {}) });
        } catch (err) {
          if (err.code === 'TOO_BIG') return send(res, 403, { ok: false, why: err.message });
          return sendStoreError(res, err);
        }
      }

      if (method === 'GET' && url === '/site') {
        try {
          const current = recoveredCurrent || (await still.store.read());
          return send(res, 200, current.site);
        } catch (err) {
          return sendStoreError(res, err);
        }
      }

      if (method === 'GET' && url === '/log') {
        return send(
          res,
          200,
          state.log.slice(-MAX_LOG).map((entry) => {
            if (!isPlainObject(entry)) return entry;
            const { link, ...rest } = entry;
            return rest;
          }),
        );
      }

      if (url === '/pass') {
        if (!resolved.hasHeader) {
          return send(res, 403, { ok: false, why: 'A link is required to pass this on.' });
        }
        if (forOne(still)) {
          return send(res, 403, { ok: false, why: `This is only for ${still.to}.` });
        }
        if (!resolved.canPass) {
          return send(res, 403, { ok: false, why: PASSED_ENOUGH_WHY });
        }

        if (typeof body.to !== 'string' || BAD_TEXT.test(body.to)) {
          return send(res, 400, { ok: false, why: 'Name must be 1 to 40 plain characters.' });
        }
        const to = body.to.trim();
        if (to.length < 1 || to.length > 40) {
          return send(res, 400, { ok: false, why: 'Name must be 1 to 40 plain characters.' });
        }

        if (typeof body.linkHash !== 'string' || !HEX64_RE.test(body.linkHash)) {
          return send(res, 400, { ok: false, why: 'A valid link hash is required.' });
        }
        if (
          body.linkHash === still.linkHash ||
          resolved.rawLinks.some((l) => isPlainObject(l) && l.hash === body.linkHash)
        ) {
          return send(res, 409, { ok: false, why: 'That link hash is already used.' });
        }

        if (!Array.isArray(body.jobs) || body.jobs.length < 1 || body.jobs.length > MAX_BATCH_JOBS) {
          return send(res, 400, { ok: false, why: `Send between 1 and ${MAX_BATCH_JOBS} jobs.` });
        }

        const seenDo = new Set();
        const passedJobs = [];
        for (const reqJob of body.jobs) {
          if (!isPlainObject(reqJob) || typeof reqJob.do !== 'string' || !reqJob.do) {
            return send(res, 400, { ok: false, why: 'Each job must name what to do.' });
          }
          if (seenDo.has(reqJob.do)) {
            return send(res, 400, { ok: false, why: 'Each job can only appear once.' });
          }
          seenDo.add(reqJob.do);

          const callerSpec = lentJobs.find((s) => s.do === reqJob.do);
          if (!callerSpec) {
            return send(res, 403, { ok: false, why: ONLY_PASS_WHAT_YOU_HAVE });
          }

          let maxMove = callerSpec.maxMove;
          if (Object.hasOwn(reqJob, 'maxMove') && reqJob.maxMove !== undefined) {
            if (typeof reqJob.maxMove !== 'number' || !Number.isFinite(reqJob.maxMove) || !(reqJob.maxMove > 0)) {
              return send(res, 400, { ok: false, why: 'maxMove must be greater than zero.' });
            }
            if (callerSpec.maxMove !== undefined && reqJob.maxMove > callerSpec.maxMove) {
              return send(res, 403, { ok: false, why: ONLY_PASS_WHAT_YOU_HAVE });
            }
            if (callerSpec.type === 'number') {
              maxMove = reqJob.maxMove;
            }
          }

          let perDay = callerSpec.perDay;
          if (Object.hasOwn(reqJob, 'perDay') && reqJob.perDay !== undefined) {
            if (!Number.isInteger(reqJob.perDay) || reqJob.perDay < 1) {
              return send(res, 400, { ok: false, why: 'perDay must be a positive whole number.' });
            }
            if (reqJob.perDay > callerSpec.perDay) {
              return send(res, 403, { ok: false, why: ONLY_PASS_WHAT_YOU_HAVE });
            }
            perDay = reqJob.perDay;
          }

          let max = callerSpec.max;
          if (Object.hasOwn(reqJob, 'max') && reqJob.max !== undefined) {
            if (!Number.isInteger(reqJob.max) || reqJob.max < 1) {
              return send(res, 400, { ok: false, why: 'max must be a positive whole number.' });
            }
            if (callerSpec.max !== undefined && reqJob.max > callerSpec.max) {
              return send(res, 403, { ok: false, why: ONLY_PASS_WHAT_YOU_HAVE });
            }
            if (callerSpec.type === 'text') {
              max = reqJob.max;
            }
          }

          const fullSpec = {
            do: callerSpec.do,
            label: callerSpec.label,
            field: callerSpec.field,
            type: callerSpec.type,
            perDay,
          };
          if (max !== undefined) fullSpec.max = max;
          if (maxMove !== undefined) fullSpec.maxMove = maxMove;
          if (callerSpec.options !== undefined) fullSpec.options = callerSpec.options;
          passedJobs.push(fullSpec);
        }

        let linkUntil = resolved.until;
        if (Object.hasOwn(body, 'until') && body.until !== undefined && body.until !== null) {
          if (typeof body.until !== 'string' || !ISO_DATE_RE.test(body.until)) {
            return send(res, 400, { ok: false, why: 'Invalid until date.' });
          }
          const t = Date.parse(body.until);
          if (Number.isNaN(t) || t <= nowDate.getTime()) {
            return send(res, 400, { ok: false, why: 'until must be in the future.' });
          }
          if (resolved.until !== null && t > resolved.untilMs) {
            return send(res, 403, { ok: false, why: ONLY_PASS_WHAT_YOU_HAVE });
          }
          linkUntil = body.until;
        }

        if (typeof still.addLink !== 'function') {
          return send(res, 502, { ok: false, why: 'Passing on is not supported for this gift.' });
        }

        const rec = {
          hash: body.linkHash,
          parent: resolved.target.hash,
          to,
          jobs: passedJobs,
          until: linkUntil,
          back: false,
          madeAt: nowDate.toISOString(),
        };

        try {
          await still.addLink(rec);
        } catch {
          return send(res, 502, { ok: false, why: 'Could not save the link.' });
        }

        return send(res, 200, { ok: true, id: rec.hash.slice(0, 12) });
      }

      if (url === '/unpass') {
        const id = Object.hasOwn(body, 'id') ? body.id : undefined;
        if (typeof id !== 'string' || !id.trim()) {
          return send(res, 400, { ok: false, why: 'A link id is required.' });
        }

        const match = resolved.rawLinks.find(
          (l) => isPlainObject(l) && typeof l.hash === 'string' && l.hash.slice(0, 12) === id,
        );
        if (!match || !isDescendantOf(match, resolved.target.hash, resolved.byHash)) {
          return send(res, 403, { ok: false, why: 'You cannot take back that link.' });
        }

        if (typeof still.dropLink !== 'function') {
          return send(res, 502, { ok: false, why: 'Taking back links is not supported for this gift.' });
        }

        try {
          await still.dropLink(match.hash);
        } catch {
          return send(res, 502, { ok: false, why: 'Could not take back that link.' });
        }

        return send(res, 200, { ok: true });
      }

      if (url === '/try') {
        if (!Array.isArray(body.jobs) || body.jobs.length < 1 || body.jobs.length > MAX_BATCH_JOBS) {
          return send(res, 400, { ok: false, why: `Send between 1 and ${MAX_BATCH_JOBS} jobs.` });
        }

        let current;
        try {
          current = recoveredCurrent || (await still.store.read());
        } catch (err) {
          return sendStoreError(res, err);
        }

        const planned = planBatch(current.site, body.jobs, effectiveGiftConfig, {
          startPricesForDay,
          dayCounts,
          checkLimits: true,
        });
        if (!planned.ok) {
          const payload = { ok: false, why: planned.why.trim() };
          if (planned.at !== undefined) payload.at = planned.at;
          return send(res, 403, payload);
        }

        return send(res, 200, {
          ok: true,
          version: current.version,
          changes: planned.changes,
        });
      }

      if (url === '/do') {
        const id = Object.hasOwn(body, 'id') ? body.id : undefined;
        if (typeof id !== 'string' || !id.trim() || id.length > 128) {
          return send(res, 400, { ok: false, why: 'A request id is required.' });
        }

        if (!Array.isArray(body.jobs) || body.jobs.length < 1 || body.jobs.length > MAX_BATCH_JOBS) {
          return send(res, 400, { ok: false, why: `Send between 1 and ${MAX_BATCH_JOBS} jobs.` });
        }

        const jobsKey = canonicalJobsKey(body.jobs);
        if (Object.hasOwn(state.done, id)) {
          const prevDone = state.done[id];
          const prevLink = Object.hasOwn(prevDone, 'link') ? prevDone.link : null;
          if (prevLink !== resolved.link) {
            return send(res, 409, { ok: false, why: 'That id was already used by another link.' });
          }
          if (jobsKey !== null && prevDone.jobsKey === jobsKey) {
            return send(res, 200, prevDone.response);
          }
          return send(res, 409, { ok: false, why: 'That id was already used for different jobs.' });
        }

        const expectedVersion = Object.hasOwn(body, 'version') ? body.version : undefined;
        if (typeof expectedVersion !== 'string' || !expectedVersion) {
          return send(res, 400, { ok: false, why: 'A version from /try is required.' });
        }

        let current;
        try {
          current = recoveredCurrent || (await still.store.read());
        } catch (err) {
          return sendStoreError(res, err);
        }

        if (expectedVersion !== current.version) {
          return send(res, 409, { ok: false, stale: true, why: STALE_WHY });
        }

        const planned = planBatch(current.site, body.jobs, effectiveGiftConfig, {
          startPricesForDay,
          dayCounts,
          checkLimits: true,
        });
        if (!planned.ok) {
          const payload = { ok: false, why: planned.why.trim() };
          if (planned.at !== undefined) payload.at = planned.at;
          return send(res, 403, payload);
        }

        const pending = {
          action: 'do',
          id,
          jobs: structuredClone(body.jobs),
          jobsKey,
          changes: planned.changes,
          before: planned.before,
          after: planned.after,
          priceStarts: planned.priceStarts,
          day: today,
          at: nowDate.toISOString(),
          by: resolved.by,
          link: resolved.link,
        };

        const pendingState = cloneState(state);
        pendingState.pending = pending;
        try {
          if (still.starts && planned.priceStarts.length > 0) {
            const starts = sharedStarts(null, today, startPricesForDay);
            for (const { field, key, value } of planned.priceStarts) {
              starts[field] ??= Object.create(null);
              if (!Object.hasOwn(starts[field], key)) starts[field][key] = value;
            }
            await still.starts.writeState({ day: today, starts });
          }
          await persistence.writeState(cloneState(pendingState));
        } catch {
          return send(res, 502, {
            ok: false,
            why: 'Could not save state before writing. Nothing was changed.',
          });
        }

        let saved;
        try {
          saved = await still.store.write(planned.site, current.version);
        } catch (err) {
          if (err?.code === 'CONFLICT') {
            const cleared = cloneState(pendingState);
            cleared.pending = null;
            await persistence.writeState(cloneState(cleared)).catch(() => {});
          }
          return sendStoreError(res, err);
        }

        const committedState = cloneState(pendingState);
        const response = commitPendingDo(committedState, pending, today);
        if (typeof saved === 'string') response.saved = saved;
        try {
          await persistence.writeState(cloneState(committedState));
        } catch {
          return send(res, 502, {
            ok: false,
            why: 'The site was updated, but state could not be saved.',
          });
        }

        return send(res, 200, response);
      }

      if (url === '/undo') {
        const id = Object.hasOwn(body, 'id') ? body.id : undefined;
        if (typeof id !== 'string' || !id.trim() || id.length > 128) {
          return send(res, 400, { ok: false, why: 'A change id is required to undo.' });
        }

        if (Object.hasOwn(state.undone, id)) {
          return send(res, 200, state.undone[id]);
        }

        const newest = state.active[state.active.length - 1];
        if (!newest) {
          return send(res, 403, { ok: false, why: 'Nothing to undo.' });
        }
        if (newest.id !== id) {
          return send(res, 403, { ok: false, why: 'Only the newest change can be undone.' });
        }

        if (resolved.hasHeader) {
          const batchLink = Object.hasOwn(newest, 'link') ? newest.link : undefined;
          let canUndo = false;
          if (typeof batchLink === 'string') {
            canUndo =
              batchLink === resolved.target.hash ||
              (resolved.byHash.has(batchLink) &&
                isDescendantOf(resolved.byHash.get(batchLink), resolved.target.hash, resolved.byHash));
          } else if (resolved.target.isRoot && (batchLink === null || batchLink === undefined)) {
            canUndo = true;
          }
          if (!canUndo) {
            const ownerName = typeof newest.by === 'string' && newest.by ? newest.by : still.to;
            return send(res, 403, { ok: false, why: `Only ${ownerName} can undo that.` });
          }
        }

        let current;
        try {
          current = recoveredCurrent || (await still.store.read());
        } catch (err) {
          return sendStoreError(res, err);
        }

        const mismatch = findMismatch(current.site, newest.after);
        if (mismatch !== null) {
          return send(res, 409, {
            ok: false,
            why: `Someone else changed ${mismatch} since then, so it cannot be undone.`,
          });
        }

        const revertedSite = applyPatch(current.site, newest.before);
        const undoChanges = newest.changes.map((c) => ({
          job: structuredClone(c.job),
          was: c.now,
          now: c.was,
        }));

        const pending = {
          action: 'undo',
          id,
          jobs: newest.changes.map((c) => structuredClone(c.job)),
          changes: undoChanges,
          before: structuredClone(newest.after),
          after: structuredClone(newest.before),
          day: today,
          at: nowDate.toISOString(),
          by: resolved.by,
          link: resolved.link,
        };

        const pendingState = cloneState(state);
        pendingState.pending = pending;
        try {
          await persistence.writeState(cloneState(pendingState));
        } catch {
          return send(res, 502, {
            ok: false,
            why: 'Could not save state before undoing. Nothing was changed.',
          });
        }

        try {
          await still.store.write(revertedSite, current.version);
        } catch (err) {
          if (err?.code === 'CONFLICT') {
            const cleared = cloneState(pendingState);
            cleared.pending = null;
            await persistence.writeState(cloneState(cleared)).catch(() => {});
          }
          return sendStoreError(res, err);
        }

        const committedState = cloneState(pendingState);
        const response = commitPendingUndo(committedState, pending, today);
        try {
          await persistence.writeState(cloneState(committedState));
        } catch {
          return send(res, 502, {
            ok: false,
            why: 'The undo was written, but state could not be saved.',
          });
        }

        return send(res, 200, response);
      }
    });
  }

  return http.createServer((req, res) => {
    handle(req, res).catch(() => {
      send(res, 500, { ok: false, why: 'Something went wrong.' });
    });
  });
}
