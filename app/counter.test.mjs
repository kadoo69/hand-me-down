import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createCounter, plan } from './counter.mjs';
import { fileStore, fileState, githubStore, repoSettings } from './store.mjs';

const DEFAULT_JOBS = [
  { do: 'notice', label: 'Put up a notice', field: 'notice', type: 'text', max: 80, perDay: 5 },
  { do: 'price', label: 'Change a price', field: 'prices', type: 'number', maxMove: 0.3, perDay: 10 },
  { do: 'hours', label: 'Change opening hours', field: 'hours', type: 'hours', perDay: 10 },
];

function makeInitialSite() {
  return {
    name: 'Corner Bakery',
    notice: '',
    hours: { Weekdays: '7 to 5', Saturday: '8 to 4', Sunday: 'Closed' },
    prices: { Croissant: 3.5, Sourdough: 7, 'Flat white': 4 },
  };
}

function makeMemoryStore(initial = makeInitialSite()) {
  let site = structuredClone(initial);
  let seq = 1;
  let version = `v${seq}`;
  return {
    readCalls: 0,
    writeCalls: 0,
    async read() {
      this.readCalls += 1;
      return { site: structuredClone(site), version };
    },
    async write(nextSite, expectedVersion) {
      this.writeCalls += 1;
      if (expectedVersion !== version) {
        const err = new Error('Conflict');
        err.code = 'CONFLICT';
        throw err;
      }
      site = structuredClone(nextSite);
      seq += 1;
      version = `v${seq}`;
    },
    mutateExternally(mutator) {
      mutator(site);
      seq += 1;
      version = `v${seq}`;
    },
  };
}

function makeMemoryStateStore(initial = null) {
  let state = initial === null ? null : structuredClone(initial);
  return {
    readCalls: 0,
    writeCalls: 0,
    get raw() {
      return state;
    },
    async readState() {
      this.readCalls += 1;
      return state === null ? null : structuredClone(state);
    },
    async writeState(next) {
      this.writeCalls += 1;
      state = structuredClone(next);
    },
  };
}

function makeGift({
  to = 'Maya',
  giver = 'Sam',
  linkHash = 'hash-maya',
  back = false,
  jobs = structuredClone(DEFAULT_JOBS),
  store = makeMemoryStore(),
  stateStore = makeMemoryStateStore(),
} = {}) {
  return { to, giver, linkHash, back, jobs, store, stateStore };
}

function makeGiftsLookup(map) {
  return async (name) => (Object.hasOwn(map, name) ? map[name] : null);
}

async function startServer(t, server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  t.after(async () => {
    if (!server.listening) return;
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  });
  return `http://127.0.0.1:${port}`;
}

async function makeTempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'counter-v2-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function reqJson(base, method, pathname, body, { sprite = 'maya', headers = {} } = {}) {
  const reqHeaders = { ...headers };
  if (sprite !== null && sprite !== undefined && !Object.hasOwn(reqHeaders, 'sprite-name')) {
    reqHeaders['sprite-name'] = sprite;
  }
  const init = { method, headers: reqHeaders };
  if (body !== undefined) {
    reqHeaders['content-type'] = 'application/json';
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const res = await fetch(`${base}${pathname}`, init);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, headers: Object.fromEntries(res.headers.entries()), text, json };
}

function rawHttpRequest(base, method, pathname, headers = {}, body = null) {
  const u = new URL(pathname, base);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: `${u.pathname}${u.search}`,
        method,
        headers: { connection: 'close', ...headers },
        agent: false,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      },
    );
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

function findLeaks(records, key) {
  const b64 = Buffer.from(key, 'utf8').toString('base64');
  const hits = [];
  for (const { source, text } of records) {
    if (typeof text !== 'string') continue;
    if (text.includes(key)) hits.push({ source, encoding: 'raw' });
    if (text.includes(b64)) hits.push({ source, encoding: 'base64' });
  }
  return hits;
}

function assertNoLeak(records, key) {
  const hits = findLeaks(records, key);
  assert.equal(hits.length, 0, `Key leaked in: ${JSON.stringify(hits)}`);
}

test('happy path: /jobs, /site, batch /try & /do in one write, /log, no-op handling, exact 30% edge', async (t) => {
  const store = makeMemoryStore();
  const gift = makeGift({
    store,
    jobs: [
      ...structuredClone(DEFAULT_JOBS),
      // Jobs without integer perDay >= 1 are not lent
      { do: 'badZero', label: 'Zero', field: 'notice', type: 'text', perDay: 0 },
      { do: 'badNeg', label: 'Neg', field: 'notice', type: 'text', perDay: -2 },
      { do: 'badFloat', label: 'Float', field: 'notice', type: 'text', perDay: 2.5 },
      { do: 'badMissing', label: 'Missing', field: 'notice', type: 'text' },
      { do: 'badStr', label: 'String', field: 'notice', type: 'text', perDay: '5' },
    ],
  });
  const base = await startServer(
    t,
    createCounter({ gifts: makeGiftsLookup({ maya: gift }), now: () => new Date('2026-06-01T10:00:00Z') }),
  );

  const jobsRes = await reqJson(base, 'GET', '/jobs');
  assert.equal(jobsRes.status, 200);
  {const {canPass,chain,from,passed,until,name,...old}=jobsRes.json;assert.deepEqual({canPass,chain,from,passed,until},{canPass:true,chain:['Sam','Maya'],from:'Sam',passed:[],until:null});jobsRes.json=old}
  assert.deepEqual(jobsRes.json, {
    ok: true,
    to: 'Maya',
    giver: 'Sam',
    linkHash: 'hash-maya',
    jobs: [
      { do: 'notice', label: 'Put up a notice', field: 'notice', type: 'text', max: 80, perDay: 5, left: 5 },
      { do: 'price', label: 'Change a price', field: 'prices', type: 'number', maxMove: 0.3, perDay: 10, left: 10 },
      { do: 'hours', label: 'Change opening hours', field: 'hours', type: 'hours', perDay: 10, left: 10 },
    ],
  });

  // Unlent jobs (bad perDay) are refused
  for (const badDo of ['badZero', 'badNeg', 'badFloat', 'badMissing', 'badStr']) {
    const r = await reqJson(base, 'POST', '/try', { jobs: [{ do: badDo, value: 'Hi' }] });
    assert.equal(r.status, 403, `${badDo} must be refused`);
    assert.equal(r.json.ok, false);
    assert.equal(r.json.at, 0);
  }

  // Batch of 3 jobs (exact +30% price edge, notice, hours) + 1 no-op job dropped from changes
  const batchJobs = [
    { do: 'notice', value: '' }, // no-op: notice is already '' -> dropped because other jobs change something
    { do: 'price', key: 'Croissant', value: 4.55 }, // exact +30% of 3.50
    { do: 'hours', key: 'Saturday', value: 'Closed' },
    { do: 'price', key: 'Sourdough', value: 9.1 }, // exact +30% of 7.00
  ];

  const tryRes = await reqJson(base, 'POST', '/try', { jobs: batchJobs });
  assert.equal(tryRes.status, 200);
  assert.equal(tryRes.json.ok, true);
  assert.equal(typeof tryRes.json.version, 'string');
  assert.equal(tryRes.json.changes.length, 3);
  assert.deepEqual(tryRes.json.changes, [
    { job: { do: 'price', key: 'Croissant', value: 4.55 }, was: 'Croissant 3.50', now: 'Croissant 4.55' },
    { job: { do: 'hours', key: 'Saturday', value: 'Closed' }, was: 'Saturday 8 to 4', now: 'Saturday Closed' },
    { job: { do: 'price', key: 'Sourdough', value: 9.1 }, was: 'Sourdough 7.00', now: 'Sourdough 9.10' },
  ]);
  assert.equal(store.writeCalls, 0);

  // Apply the whole batch in ONE single store.write
  const doRes = await reqJson(base, 'POST', '/do', {
    jobs: batchJobs,
    version: tryRes.json.version,
    id: 'batch-1',
  });
  assert.equal(doRes.status, 200);
  assert.deepEqual(doRes.json, {
    ok: true,
    id: 'batch-1',
    changes: tryRes.json.changes,
  });
  assert.equal(store.writeCalls, 1);

  const siteRes = await reqJson(base, 'GET', '/site');
  assert.equal(siteRes.status, 200);
  assert.equal(siteRes.json.prices.Croissant, 4.55);
  assert.equal(siteRes.json.prices.Sourdough, 9.1);
  assert.equal(siteRes.json.hours.Saturday, 'Closed');

  // Dropped no-op notice did NOT consume a daily notice slot; 2 price changes consumed 2 slots
  const afterJobs = await reqJson(base, 'GET', '/jobs');
  assert.equal(afterJobs.json.jobs.find((j) => j.do === 'notice').left, 5);
  assert.equal(afterJobs.json.jobs.find((j) => j.do === 'price').left, 8);
  assert.equal(afterJobs.json.jobs.find((j) => j.do === 'hours').left, 9);

  // A batch where NOTHING changes is refused with "That is already so."
  const noopSingle = await reqJson(base, 'POST', '/try', { jobs: [{ do: 'notice', value: '' }] });
  assert.equal(noopSingle.status, 403);
  assert.equal(noopSingle.json.ok, false);
  assert.equal(noopSingle.json.why, 'That is already so.');

  const noopMulti = await reqJson(base, 'POST', '/try', {
    jobs: [
      { do: 'notice', value: '' },
      { do: 'hours', key: 'Saturday', value: 'Closed' },
    ],
  });
  assert.equal(noopMulti.status, 403);
  assert.equal(noopMulti.json.why, 'That is already so.');

  // Notice set and cleared to empty string
  const n1Try = await reqJson(base, 'POST', '/try', { jobs: [{ do: 'notice', value: 'Fresh bread!' }] });
  assert.equal(n1Try.status, 200);
  const n1Do = await reqJson(base, 'POST', '/do', {
    jobs: [{ do: 'notice', value: 'Fresh bread!' }],
    version: n1Try.json.version,
    id: 'batch-2',
  });
  assert.equal(n1Do.status, 200);

  const n2Try = await reqJson(base, 'POST', '/try', { jobs: [{ do: 'notice', value: '' }] });
  assert.equal(n2Try.status, 200);
  const n2Do = await reqJson(base, 'POST', '/do', {
    jobs: [{ do: 'notice', value: '' }],
    version: n2Try.json.version,
    id: 'batch-3',
  });
  assert.equal(n2Do.status, 200);

  // GET /log returns entries newest last
  const logRes = await reqJson(base, 'GET', '/log');
  assert.equal(logRes.status, 200);
  assert.equal(logRes.json.length, 3);
  assert.deepEqual(
    logRes.json.map((e) => e.id),
    ['batch-1', 'batch-2', 'batch-3'],
  );
});

test('identity: missing, repeated, unknown sprite-name, back:true, custom identify, dynamic gifts()', async (t) => {
  const store = makeMemoryStore();
  const giftMap = {
    maya: makeGift({ store }),
    revoked: makeGift({ to: 'Revoked', back: true, store }),
  };

  let lookupCalls = 0;
  const gifts = async (name) => {
    lookupCalls += 1;
    return Object.hasOwn(giftMap, name) ? giftMap[name] : null;
  };

  const base = await startServer(t, createCounter({ gifts, now: () => new Date('2026-06-01T10:00:00Z') }));

  // Missing header
  const missing = await reqJson(base, 'GET', '/jobs', undefined, { sprite: null });
  assert.equal(missing.status, 403);
  assert.deepEqual(missing.json, { ok: false, why: 'This is not a gift from here.' });

  // Empty header
  const empty = await reqJson(base, 'GET', '/jobs', undefined, { sprite: '   ' });
  assert.equal(empty.status, 403);
  assert.deepEqual(empty.json, { ok: false, why: 'This is not a gift from here.' });

  // Repeated sprite-name header (same value twice and two different values)
  const repSame = await rawHttpRequest(base, 'GET', '/jobs', { 'sprite-name': ['maya', 'maya'] });
  assert.equal(repSame.status, 403);
  assert.deepEqual(repSame.json, { ok: false, why: 'This is not a gift from here.' });

  const repDiff = await rawHttpRequest(base, 'GET', '/jobs', { 'sprite-name': ['maya', 'revoked'] });
  assert.equal(repDiff.status, 403);
  assert.deepEqual(repDiff.json, { ok: false, why: 'This is not a gift from here.' });

  // Unknown sprite-name
  const unknown = await reqJson(base, 'GET', '/jobs', undefined, { sprite: 'stranger' });
  assert.equal(unknown.status, 403);
  assert.deepEqual(unknown.json, { ok: false, why: 'This is not a gift from here.' });

  // back: true -> 403 {ok:false, gone:true}
  const gone = await reqJson(base, 'GET', '/jobs', undefined, { sprite: 'revoked' });
  assert.equal(gone.status, 403);
  assert.deepEqual(gone.json, { ok: false, gone: true });

  // gifts(name) is called on every request so edits apply at once
  const beforeCalls = lookupCalls;
  const r1 = await reqJson(base, 'GET', '/jobs', undefined, { sprite: 'maya' });
  assert.equal(r1.status, 200);
  assert.equal(r1.json.jobs.find((j) => j.do === 'notice').perDay, 5);
  assert.ok(lookupCalls >= beforeCalls + 1);

  // Edit gift in place: change perDay and remove hours
  giftMap.maya.jobs = [
    { do: 'notice', label: 'Put up a notice', field: 'notice', type: 'text', max: 40, perDay: 2 },
  ];
  const r2 = await reqJson(base, 'GET', '/jobs', undefined, { sprite: 'maya' });
  assert.equal(r2.status, 200);
  assert.equal(r2.json.jobs.length, 1);
  assert.equal(r2.json.jobs[0].perDay, 2);
  assert.ok(lookupCalls >= beforeCalls + 2); // looked up again once it is this request's turn

  // Revoke gift dynamically
  giftMap.maya.back = true;
  const r3 = await reqJson(base, 'GET', '/site', undefined, { sprite: 'maya' });
  assert.equal(r3.status, 403);
  assert.deepEqual(r3.json, { ok: false, gone: true });

  // Custom identify function
  const customGift = makeGift({ to: 'Custom', store });
  const customBase = await startServer(
    t,
    createCounter({
      gifts: makeGiftsLookup({ 'custom-user': customGift }),
      identify: (req) => req.headers['x-custom-id'],
    }),
  );
  const customOk = await reqJson(customBase, 'GET', '/jobs', undefined, {
    sprite: null,
    headers: { 'x-custom-id': 'custom-user' },
  });
  assert.equal(customOk.status, 200);
  assert.equal(customOk.json.to, 'Custom');
});

test('two gifts on one store at the same moment: per-store lock, isolation, and partial-field undo', async (t) => {
  const inner = makeMemoryStore();
  let inFlightWrites = 0;
  let maxConcurrentWrites = 0;
  const sharedStore = {
    read: () => inner.read(),
    async write(site, version) {
      inFlightWrites += 1;
      maxConcurrentWrites = Math.max(maxConcurrentWrites, inFlightWrites);
      await new Promise((r) => setTimeout(r, 30));
      try {
        await inner.write(site, version);
      } finally {
        inFlightWrites -= 1;
      }
    },
  };

  const giftA = makeGift({ to: 'Alice', linkHash: 'hash-a', store: sharedStore });
  const giftB = makeGift({ to: 'Bob', linkHash: 'hash-b', store: sharedStore });

  const base = await startServer(
    t,
    createCounter({
      gifts: makeGiftsLookup({ alice: giftA, bob: giftB }),
      now: () => new Date('2026-06-01T10:00:00Z'),
    }),
  );

  // Both preview the same initial version
  const [tryA, tryB] = await Promise.all([
    reqJson(base, 'POST', '/try', { jobs: [{ do: 'notice', value: 'Alice notice' }] }, { sprite: 'alice' }),
    reqJson(base, 'POST', '/try', { jobs: [{ do: 'price', key: 'Croissant', value: 4 }] }, { sprite: 'bob' }),
  ]);
  assert.equal(tryA.status, 200);
  assert.equal(tryB.status, 200);
  assert.equal(tryA.json.version, tryB.json.version);

  // Both submit /do at the exact same moment on the shared store
  const [doA, doB] = await Promise.all([
    reqJson(
      base,
      'POST',
      '/do',
      { jobs: [{ do: 'notice', value: 'Alice notice' }], version: tryA.json.version, id: 'shared-id' },
      { sprite: 'alice' },
    ),
    reqJson(
      base,
      'POST',
      '/do',
      { jobs: [{ do: 'price', key: 'Croissant', value: 4 }], version: tryB.json.version, id: 'shared-id' },
      { sprite: 'bob' },
    ),
  ]);

  assert.equal(maxConcurrentWrites, 1, 'writes on the same store must run one at a time');
  const statuses = [doA.status, doB.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 409]);
  const loser = doA.status === 409 ? doA : doB;
  assert.deepEqual(loser.json, {
    ok: false,
    stale: true,
    why: 'The website changed a moment ago. Look again.',
  });

  // Ensure both Alice (notice) and Bob (Croissant price) complete their edits cleanly
  const loserSprite = doA.status === 409 ? 'alice' : 'bob';
  const loserJob =
    loserSprite === 'alice'
      ? { do: 'notice', value: 'Alice notice' }
      : { do: 'price', key: 'Croissant', value: 4 };
  const retryTry = await reqJson(base, 'POST', '/try', { jobs: [loserJob] }, { sprite: loserSprite });
  // Reusing 'shared-id' on the OTHER gift succeeds (ids are per gift!)
  const retryDo = await reqJson(
    base,
    'POST',
    '/do',
    { jobs: [loserJob], version: retryTry.json.version, id: 'shared-id' },
    { sprite: loserSprite },
  );
  assert.equal(retryDo.status, 200);

  // Logs and limits are completely isolated per gift
  const logA = await reqJson(base, 'GET', '/log', undefined, { sprite: 'alice' });
  const logB = await reqJson(base, 'GET', '/log', undefined, { sprite: 'bob' });
  assert.equal(logA.json.length, 1);
  assert.equal(logA.json[0].changes[0].job.do, 'notice');
  assert.equal(logB.json.length, 1);
  assert.equal(logB.json[0].changes[0].job.do, 'price');

  const jobsA = await reqJson(base, 'GET', '/jobs', undefined, { sprite: 'alice' });
  const jobsB = await reqJson(base, 'GET', '/jobs', undefined, { sprite: 'bob' });
  assert.equal(jobsA.json.jobs.find((j) => j.do === 'notice').left, 4);
  assert.equal(jobsA.json.jobs.find((j) => j.do === 'price').left, 10);
  assert.equal(jobsB.json.jobs.find((j) => j.do === 'notice').left, 5);
  assert.equal(jobsB.json.jobs.find((j) => j.do === 'price').left, 9);

  // Partial-field undo: Alice undoes her notice while keeping Bob's price change!
  const undoA = await reqJson(base, 'POST', '/undo', { id: 'shared-id' }, { sprite: 'alice' });
  assert.equal(undoA.status, 200);
  const siteAfterUndoA = (await reqJson(base, 'GET', '/site', undefined, { sprite: 'alice' })).json;
  assert.equal(siteAfterUndoA.notice, '');
  assert.equal(siteAfterUndoA.prices.Croissant, 4, "Bob's price change must be preserved");

  // Bob cannot undo Alice's non-existent id or vice versa
  const pA2 = await reqJson(
    base,
    'POST',
    '/try',
    {
      jobs: [
        { do: 'notice', value: 'Morning sale' },
        { do: 'hours', key: 'Saturday', value: 'Closed' },
      ],
    },
    { sprite: 'alice' },
  );
  await reqJson(
    base,
    'POST',
    '/do',
    {
      jobs: [
        { do: 'notice', value: 'Morning sale' },
        { do: 'hours', key: 'Saturday', value: 'Closed' },
      ],
      version: pA2.json.version,
      id: 'alice-only-id',
    },
    { sprite: 'alice' },
  );

  // Bob tries to undo Alice's id -> 403
  const bobStealUndo = await reqJson(base, 'POST', '/undo', { id: 'alice-only-id' }, { sprite: 'bob' });
  assert.equal(bobStealUndo.status, 403);

  // Bob edits notice (one of the two fields Alice changed)
  const pB2 = await reqJson(base, 'POST', '/try', { jobs: [{ do: 'notice', value: 'Bob override' }] }, { sprite: 'bob' });
  await reqJson(
    base,
    'POST',
    '/do',
    { jobs: [{ do: 'notice', value: 'Bob override' }], version: pB2.json.version, id: 'bob-2' },
    { sprite: 'bob' },
  );

  // Now Alice tries to undo alice-only-id -> refused because Bob changed notice; Saturday stays Closed!
  const conflictUndo = await reqJson(base, 'POST', '/undo', { id: 'alice-only-id' }, { sprite: 'alice' });
  assert.equal(conflictUndo.status, 409);
  assert.equal(conflictUndo.json.ok, false);
  assert.match(conflictUndo.json.why, /notice/i);
  const siteNow = (await reqJson(base, 'GET', '/site', undefined, { sprite: 'alice' })).json;
  assert.equal(siteNow.notice, 'Bob override');
  assert.equal(siteNow.hours.Saturday, 'Closed');
});

test('ten 30% rises: maxMove anchored to start of UTC day, resets next UTC day', async (t) => {
  let clock = new Date('2026-06-01T08:00:00Z');
  const store = makeMemoryStore();
  const gift = makeGift({
    store,
    jobs: [
      { do: 'price', label: 'Change a price', field: 'prices', type: 'number', maxMove: 0.3, perDay: 20 },
    ],
  });
  const base = await startServer(t, createCounter({ gifts: makeGiftsLookup({ maya: gift }), now: () => clock }));

  // Attempt ten successive 30% rises on Croissant (starts at 3.50)
  let succeeded = 0;
  let refused = 0;
  for (let i = 1; i <= 10; i += 1) {
    const curPrice = (await reqJson(base, 'GET', '/site')).json.prices.Croissant;
    const nextPrice = Math.floor(curPrice * 1.3 * 100 + 1e-9) / 100;
    const tr = await reqJson(base, 'POST', '/try', {
      jobs: [{ do: 'price', key: 'Croissant', value: nextPrice }],
    });
    if (tr.status === 200) {
      const dr = await reqJson(base, 'POST', '/do', {
        jobs: [{ do: 'price', key: 'Croissant', value: nextPrice }],
        version: tr.json.version,
        id: `rise-${i}`,
      });
      assert.equal(dr.status, 200);
      succeeded += 1;
    } else {
      assert.equal(tr.status, 403);
      assert.equal(tr.json.ok, false);
      assert.equal(tr.json.at, 0);
      refused += 1;
    }
  }
  assert.equal(succeeded, 1);
  assert.equal(refused, 9);
  assert.equal((await reqJson(base, 'GET', '/site')).json.prices.Croissant, 4.55);

  // Small steps on Sourdough (starts at 7.00, +30% cap is 9.10) cannot add up past 9.10
  for (const [id, val, ok] of [
    ['s1', 7.7, true],
    ['s2', 8.4, true],
    ['s3', 9.1, true],
    ['s4', 9.11, false],
    ['s5', 4.9, true], // exact -30% of start price 7.00 is still allowed!
    ['s6', 4.89, false],
  ]) {
    const tr = await reqJson(base, 'POST', '/try', { jobs: [{ do: 'price', key: 'Sourdough', value: val }] });
    if (ok) {
      assert.equal(tr.status, 200, `Sourdough -> ${val} should succeed`);
      const dr = await reqJson(base, 'POST', '/do', {
        jobs: [{ do: 'price', key: 'Sourdough', value: val }],
        version: tr.json.version,
        id,
      });
      assert.equal(dr.status, 200);
    } else {
      assert.equal(tr.status, 403, `Sourdough -> ${val} must be refused`);
    }
  }

  // Next UTC day: Croissant start price becomes 4.55, so +30% up to 5.91 is allowed, 5.92 refused
  clock = new Date('2026-06-02T00:01:00Z');
  const overDay2 = await reqJson(base, 'POST', '/try', { jobs: [{ do: 'price', key: 'Croissant', value: 5.92 }] });
  assert.equal(overDay2.status, 403);

  const okDay2 = await reqJson(base, 'POST', '/try', { jobs: [{ do: 'price', key: 'Croissant', value: 5.91 }] });
  assert.equal(okDay2.status, 200);
  const doDay2 = await reqJson(base, 'POST', '/do', {
    jobs: [{ do: 'price', key: 'Croissant', value: 5.91 }],
    version: okDay2.json.version,
    id: 'day2-rise',
  });
  assert.equal(doDay2.status, 200);
  assert.equal((await reqJson(base, 'GET', '/site')).json.prices.Croissant, 5.91);
});

test('refusals: routes, bad JSON, body size, batch limits, duplicates, decimals, hours, text, bidi, HTML, prototype keys', async (t) => {
  const store = makeMemoryStore();
  const gift = makeGift({ store });
  const base = await startServer(
    t,
    createCounter({ gifts: makeGiftsLookup({ maya: gift }), now: () => new Date('2026-06-01T10:00:00Z') }),
  );

  // Anything else -> 403 {ok:false}
  for (const [method, p] of [
    ['GET', '/unknown'],
    ['POST', '/unknown'],
    ['POST', '/site'],
    ['DELETE', '/site'],
    ['PUT', '/jobs'],
    ['GET', '/do'],
    ['GET', '/try'],
    ['GET', '/undo'],
    ['GET', '/site?extra=1'],
  ]) {
    const r = await reqJson(base, method, p);
    assert.equal(r.status, 403, `${method} ${p} should be 403`);
    assert.deepEqual(r.json, { ok: false });
  }

  // Bad JSON -> 400
  for (const badBody of ['{not valid json', '', '[]', '123', '"text"']) {
    const r = await reqJson(base, 'POST', '/try', badBody);
    assert.equal(r.status, 400, `body ${badBody} should be 400`);
    assert.equal(r.json.ok, false);
  }

  // Missing/empty/too-many jobs -> 400
  assert.equal((await reqJson(base, 'POST', '/try', {})).status, 400);
  assert.equal((await reqJson(base, 'POST', '/try', { jobs: [] })).status, 400);
  assert.equal(
    (
      await reqJson(base, 'POST', '/try', {
        jobs: Array.from({ length: 13 }, (_, i) => ({ do: 'notice', value: `n${i}` })),
      })
    ).status,
    400,
  );

  // Missing id / version on /do and /undo -> 400
  assert.equal((await reqJson(base, 'POST', '/do', { jobs: [{ do: 'notice', value: 'Hi' }], version: 'v1' })).status, 400);
  assert.equal((await reqJson(base, 'POST', '/do', { jobs: [{ do: 'notice', value: 'Hi' }], id: 'x1' })).status, 400);
  assert.equal((await reqJson(base, 'POST', '/undo', {})).status, 400);

  // Body over 4000 bytes -> 413 (ASCII and multi-byte UTF-8)
  const overAscii = JSON.stringify({ jobs: [{ do: 'notice', value: 'a'.repeat(4001) }] });
  assert.equal((await reqJson(base, 'POST', '/try', overAscii)).status, 413);

  const overUtf8 = JSON.stringify({ jobs: [{ do: 'notice', value: '€'.repeat(1500) }] });
  assert.ok(overUtf8.length < 4000 && Buffer.byteLength(overUtf8) > 4000);
  assert.equal((await reqJson(base, 'POST', '/try', overUtf8)).status, 413);

  // Exactly 4000 bytes is accepted
  const baseStr = '{"jobs":[{"do":"notice","value":"ok"}]}';
  const exact4000 = `${baseStr}${' '.repeat(4000 - Buffer.byteLength(baseStr))}`;
  assert.equal(Buffer.byteLength(exact4000), 4000);
  assert.equal((await reqJson(base, 'POST', '/try', exact4000)).status, 200);

  // Duplicate target in one request: two notices, two same prices, two same hours
  const dupNotice = await reqJson(base, 'POST', '/try', {
    jobs: [
      { do: 'notice', value: 'One' },
      { do: 'notice', value: 'Two' },
    ],
  });
  assert.equal(dupNotice.status, 403);
  assert.equal(dupNotice.json.at, 1);
  assert.match(dupNotice.json.why, /notice/i);

  const dupPrice = await reqJson(base, 'POST', '/try', {
    jobs: [
      { do: 'price', key: 'Croissant', value: 4 },
      { do: 'price', key: 'Croissant', value: 4.1 },
    ],
  });
  assert.equal(dupPrice.status, 403);
  assert.equal(dupPrice.json.at, 1);
  assert.match(dupPrice.json.why, /Croissant/);

  const dupHours = await reqJson(base, 'POST', '/try', {
    jobs: [
      { do: 'hours', key: 'Saturday', value: 'Closed' },
      { do: 'hours', key: 'Saturday', value: '9 to 5' },
    ],
  });
  assert.equal(dupHours.status, 403);
  assert.equal(dupHours.json.at, 1);
  assert.match(dupHours.json.why, /Saturday/);

  // Batch atomicity: refusal at index 1 refuses all (site untouched)
  const partialBad = await reqJson(base, 'POST', '/try', {
    jobs: [
      { do: 'notice', value: 'Good notice' },
      { do: 'price', key: 'Croissant', value: 9.99 },
    ],
  });
  assert.equal(partialBad.status, 403);
  assert.equal(partialBad.json.at, 1);

  // Batch exceeding daily limit refuses all
  const tightGift = makeGift({
    store,
    jobs: [{ do: 'price', label: 'Change a price', field: 'prices', type: 'number', maxMove: 0.3, perDay: 2 }],
  });
  const tightBase = await startServer(
    t,
    createCounter({ gifts: makeGiftsLookup({ maya: tightGift }), now: () => new Date('2026-06-01T10:00:00Z') }),
  );
  const overBatchLimit = await reqJson(tightBase, 'POST', '/try', {
    jobs: [
      { do: 'price', key: 'Croissant', value: 4 },
      { do: 'price', key: 'Sourdough', value: 8 },
      { do: 'price', key: 'Flat white', value: 4.5 },
    ],
  });
  assert.equal(overBatchLimit.status, 403);
  assert.equal(overBatchLimit.json.at, 2);
  assert.equal(store.writeCalls, 0);

  // Policy refusals: prices, decimals, hours, text
  const refusedJobs = [
    null,
    {},
    { do: 'deleteSite', value: true },
    { do: 'notice', value: 'x'.repeat(81) },
    { do: 'notice', value: 123 },
    { do: 'notice', key: 'extra', value: 'Hi' },
    { do: 'price', key: 'Cake', value: 5 },
    { do: 'price', key: 'Croissant', value: 4.56 },
    { do: 'price', key: 'Croissant', value: 2.44 },
    { do: 'price', key: 'Croissant', value: 0 },
    { do: 'price', key: 'Croissant', value: -3.5 },
    { do: 'price', key: 'Croissant', value: 0.001 },
    { do: 'price', key: 'Croissant', value: 3.505 },
    { do: 'price', key: 'Croissant', value: 4.123 },
    { do: 'price', key: 'Croissant', value: '4' },
    { do: 'price', key: 'Croissant', value: null },
    { do: 'hours', key: 'Funday', value: '8 to 4' },
    { do: 'hours', key: 'Sunday', value: 'closed' },
    { do: 'hours', key: 'Sunday', value: '8-4' },
    { do: 'hours', key: 'Sunday', value: '99 to 99' },
    { do: 'hours', key: 'Sunday', value: '8 to 4\n' },
    { do: 'hours', key: 'Sunday', value: 8 },
  ];
  for (const job of refusedJobs) {
    const r = await reqJson(base, 'POST', '/try', { jobs: [job] });
    assert.equal(r.status, 403, `expected 403 for ${JSON.stringify(job)}`);
    assert.equal(r.json.ok, false);
    assert.equal(r.json.at, 0);
  }

  // Non-JSON numbers via direct plan() and 1e309 / -1e309 via JSON
  const site = makeInitialSite();
  for (const badVal of [NaN, Infinity, -Infinity, '4', true, [4], { valueOf: () => 4 }]) {
    assert.equal(plan(site, { do: 'price', key: 'Croissant', value: badVal }, gift).ok, false);
  }
  assert.equal(
    (await reqJson(base, 'POST', '/try', '{"jobs":[{"do":"price","key":"Croissant","value":1e309}]}')).status,
    403,
  );
  assert.equal(
    (await reqJson(base, 'POST', '/try', '{"jobs":[{"do":"price","key":"Croissant","value":-1e309}]}')).status,
    403,
  );

  // Control characters, bidi controls, and < >
  const forbiddenTexts = [
    'Hello\u0000world',
    'Line1\nLine2',
    'Line1\rLine2',
    'Col1\tCol2',
    'Bold\u001b[31m',
    'Oops\u007f',
    'Next\u0085line',
    'Para\u2028break',
    'Para\u2029break',
    'Text\u061Cmore',
    'Text\u200Emore',
    'Text\u200Fmore',
    'Text\u202Amore',
    'Text\u202Bmore',
    'Text\u202Cmore',
    'Text\u202Dmore',
    'Open\u202EdesolC',
    'Text\u2066more',
    'Text\u2067more',
    'Text\u2068more',
    'Text\u2069more',
    '2 < 3',
    '3 > 2',
    '<b>Sale</b>',
  ];
  for (const value of forbiddenTexts) {
    const r = await reqJson(base, 'POST', '/try', { jobs: [{ do: 'notice', value }] });
    assert.equal(r.status, 403, `forbidden text must be refused: ${JSON.stringify(value)}`);
  }

  // Prototype pollution / own-property checks
  for (const key of ['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty', ['Croissant']]) {
    assert.equal((await reqJson(base, 'POST', '/try', { jobs: [{ do: 'price', key, value: 4 }] })).status, 403);
    assert.equal((await reqJson(base, 'POST', '/try', { jobs: [{ do: 'hours', key, value: 'Closed' }] })).status, 403);
  }
  for (const badDo of ['__proto__', 'constructor', 'toString']) {
    assert.equal((await reqJson(base, 'POST', '/try', { jobs: [{ do: badDo, value: 'Hi' }] })).status, 403);
  }

  // __proto__ and constructor as request ids must not collide with Object.prototype
  const p1 = await reqJson(base, 'POST', '/try', { jobs: [{ do: 'notice', value: 'Safe 1' }] });
  assert.equal(
    (
      await reqJson(base, 'POST', '/do', {
        jobs: [{ do: 'notice', value: 'Safe 1' }],
        version: p1.json.version,
        id: '__proto__',
      })
    ).status,
    200,
  );
  const p2 = await reqJson(base, 'POST', '/try', { jobs: [{ do: 'notice', value: 'Safe 2' }] });
  assert.equal(
    (
      await reqJson(base, 'POST', '/do', {
        jobs: [{ do: 'notice', value: 'Safe 2' }],
        version: p2.json.version,
        id: 'constructor',
      })
    ).status,
    200,
  );
  assert.equal(({}).polluted, undefined);
});

test('replays, stale version, and undo order (LIFO, whole batch, no limit refund)', async (t) => {
  const store = makeMemoryStore();
  const gift = makeGift({ store });
  const base = await startServer(
    t,
    createCounter({ gifts: makeGiftsLookup({ maya: gift }), now: () => new Date('2026-06-01T10:00:00Z') }),
  );

  // Replay: same id + same jobs (concurrent & sequential with stale version) -> same answer, 1 write
  const p1 = await reqJson(base, 'POST', '/try', { jobs: [{ do: 'notice', value: 'Closed Friday' }] });
  const payload1 = {
    jobs: [{ do: 'notice', value: 'Closed Friday' }],
    version: p1.json.version,
    id: 'rep-1',
  };
  const [r1, r2] = await Promise.all([
    reqJson(base, 'POST', '/do', payload1),
    reqJson(base, 'POST', '/do', payload1),
  ]);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  assert.deepEqual(r1.json, r2.json);
  assert.equal(store.writeCalls, 1);

  const r3 = await reqJson(base, 'POST', '/do', payload1);
  assert.equal(r3.status, 200);
  assert.deepEqual(r3.json, r1.json);
  assert.equal(store.writeCalls, 1);

  // Same id + different jobs -> 409
  const pFresh = await reqJson(base, 'POST', '/try', { jobs: [{ do: 'notice', value: 'Different' }] });
  const diffReuse = await reqJson(base, 'POST', '/do', {
    jobs: [{ do: 'notice', value: 'Different' }],
    version: pFresh.json.version,
    id: 'rep-1',
  });
  assert.equal(diffReuse.status, 409);

  // Stale version -> 409 {ok:false, stale:true, why:...}
  const staleRes = await reqJson(base, 'POST', '/do', {
    jobs: [{ do: 'notice', value: 'Stale' }],
    version: p1.json.version,
    id: 'stale-1',
  });
  assert.equal(staleRes.status, 409);
  assert.deepEqual(staleRes.json, {
    ok: false,
    stale: true,
    why: 'The website changed a moment ago. Look again.',
  });

  // Apply a multi-job batch c2
  const batch2 = [
    { do: 'price', key: 'Croissant', value: 4 },
    { do: 'hours', key: 'Saturday', value: 'Closed' },
  ];
  const p2 = await reqJson(base, 'POST', '/try', { jobs: batch2 });
  const d2 = await reqJson(base, 'POST', '/do', { jobs: batch2, version: p2.json.version, id: 'rep-2' });
  assert.equal(d2.status, 200);

  // Cannot undo older rep-1 while rep-2 is newest
  assert.equal((await reqJson(base, 'POST', '/undo', { id: 'rep-1' })).status, 403);

  // Undo newest rep-2 reverts the whole batch in one write
  const writesBeforeUndo = store.writeCalls;
  const u2 = await reqJson(base, 'POST', '/undo', { id: 'rep-2' });
  assert.equal(u2.status, 200);
  assert.equal(store.writeCalls, writesBeforeUndo + 1);
  const siteAfterU2 = (await reqJson(base, 'GET', '/site')).json;
  assert.equal(siteAfterU2.prices.Croissant, 3.5);
  assert.equal(siteAfterU2.hours.Saturday, '8 to 4');
  assert.equal(siteAfterU2.notice, 'Closed Friday');

  // Replaying undo rep-2 is idempotent and does not write again or undo rep-1
  const u2Again = await reqJson(base, 'POST', '/undo', { id: 'rep-2' });
  assert.equal(u2Again.status, 200);
  assert.deepEqual(u2Again.json, u2.json);
  assert.equal(store.writeCalls, writesBeforeUndo + 1);

  // Undo gives NO daily limit back
  const jobsAfterUndo = await reqJson(base, 'GET', '/jobs');
  assert.equal(jobsAfterUndo.json.jobs.find((j) => j.do === 'price').left, 9);
  assert.equal(jobsAfterUndo.json.jobs.find((j) => j.do === 'hours').left, 9);
  assert.equal(jobsAfterUndo.json.jobs.find((j) => j.do === 'notice').left, 4);

  // Now rep-1 can be undone
  assert.equal((await reqJson(base, 'POST', '/undo', { id: 'rep-1' })).status, 200);
  assert.equal((await reqJson(base, 'GET', '/site')).json.notice, '');
  // Nothing left to undo -> 403
  assert.equal((await reqJson(base, 'POST', '/undo', { id: 'other' })).status, 403);
});

test('crash safety: throw from writeState before, from store.write, and from writeState after, plus restart', async (t) => {
  const dir = await makeTempDir(t);
  const siteDir = path.join(dir, 'site');
  const statePath = path.join(dir, 'maya-state.json');

  const realStore = fileStore(siteDir, makeInitialSite());
  const realState = fileState(statePath);

  let failWriteStateOnCall = 0; // 1-indexed relative to counter
  let writeStateCallNum = 0;
  let storeWriteMode = 'ok'; // 'ok' | 'throw-before-write' | 'throw-after-write'

  const store = {
    writeCalls: 0,
    read: () => realStore.read(),
    async write(site, version) {
      this.writeCalls += 1;
      if (storeWriteMode === 'throw-before-write') {
        storeWriteMode = 'ok';
        const err = new Error('Simulated crash before disk write');
        err.code = 'EIO';
        throw err;
      }
      await realStore.write(site, version);
      if (storeWriteMode === 'throw-after-write') {
        storeWriteMode = 'ok';
        const err = new Error('Simulated crash right after disk write');
        err.code = 'EIO';
        throw err;
      }
    },
  };

  const stateStore = {
    readState: () => realState.readState(),
    async writeState(next) {
      writeStateCallNum += 1;
      if (failWriteStateOnCall === writeStateCallNum) {
        failWriteStateOnCall = 0;
        throw new Error('Simulated state write failure');
      }
      return realState.writeState(next);
    },
  };

  const makeServer = () =>
    createCounter({
      gifts: makeGiftsLookup({ maya: makeGift({ store, stateStore }) }),
      now: () => new Date('2026-06-01T10:00:00Z'),
    });

  let srv = makeServer();
  let base = await startServer(t, srv);

  // 1) Crash Point A: throw from writeState BEFORE store.write -> refuse & change nothing
  const pA = await reqJson(base, 'POST', '/try', { jobs: [{ do: 'notice', value: 'Crash A' }] });
  const writesBeforeA = store.writeCalls;
  writeStateCallNum = 0;
  failWriteStateOnCall = 1; // 1st writeState (saving pending) throws
  const resA = await reqJson(base, 'POST', '/do', {
    jobs: [{ do: 'notice', value: 'Crash A' }],
    version: pA.json.version,
    id: 'crash-a',
  });
  assert.equal(resA.status, 502);
  assert.equal(store.writeCalls, writesBeforeA, 'store.write must NOT be called if pre-write writeState fails');
  assert.equal((await reqJson(base, 'GET', '/site')).json.notice, '');
  assert.equal((await reqJson(base, 'GET', '/jobs')).json.jobs.find((j) => j.do === 'notice').left, 5);
  assert.equal((await reqJson(base, 'GET', '/log')).json.length, 0);

  // 2) Crash Point B1: throw from store.write BEFORE store changes -> pending saved, then dropped on next request
  storeWriteMode = 'throw-before-write';
  const resB1 = await reqJson(base, 'POST', '/do', {
    jobs: [{ do: 'notice', value: 'Crash B1' }],
    version: pA.json.version,
    id: 'crash-b1',
  });
  assert.equal(resB1.status, 502);
  const rawAfterB1 = await realState.readState();
  assert.equal(rawAfterB1.pending.id, 'crash-b1');

  // Next request (GET /log) reconciles: store didn't change -> drops pending!
  const logAfterB1 = await reqJson(base, 'GET', '/log');
  assert.equal(logAfterB1.status, 200);
  assert.equal(logAfterB1.json.length, 0);
  assert.equal((await realState.readState()).pending, null);
  assert.equal((await reqJson(base, 'GET', '/jobs')).json.jobs.find((j) => j.do === 'notice').left, 5);

  // Replaying crash-b1 now succeeds cleanly!
  const replayB1 = await reqJson(base, 'POST', '/do', {
    jobs: [{ do: 'notice', value: 'Crash B1' }],
    version: pA.json.version,
    id: 'crash-b1',
  });
  assert.equal(replayB1.status, 200);
  assert.equal((await reqJson(base, 'GET', '/site')).json.notice, 'Crash B1');
  assert.equal((await reqJson(base, 'GET', '/jobs')).json.jobs.find((j) => j.do === 'notice').left, 4);

  // 3) Crash Point B2: throw from store.write AFTER remote write landed -> pending committed on next request!
  const pB2 = await reqJson(base, 'POST', '/try', { jobs: [{ do: 'price', key: 'Croissant', value: 4.2 }] });
  storeWriteMode = 'throw-after-write';
  const resB2 = await reqJson(base, 'POST', '/do', {
    jobs: [{ do: 'price', key: 'Croissant', value: 4.2 }],
    version: pB2.json.version,
    id: 'crash-b2',
  });
  assert.equal(resB2.status, 502);
  assert.equal((await realState.readState()).pending.id, 'crash-b2');

  // Replay same id -> recovery sees store matches "after", commits it, and returns 200 with NO second write!
  const writesBeforeReplayB2 = store.writeCalls;
  const replayB2 = await reqJson(base, 'POST', '/do', {
    jobs: [{ do: 'price', key: 'Croissant', value: 4.2 }],
    version: pB2.json.version,
    id: 'crash-b2',
  });
  assert.equal(replayB2.status, 200);
  assert.equal(replayB2.json.id, 'crash-b2');
  assert.equal(store.writeCalls, writesBeforeReplayB2, 'must not write a second time on recovery replay');
  assert.equal((await realState.readState()).pending, null);
  assert.equal((await reqJson(base, 'GET', '/jobs')).json.jobs.find((j) => j.do === 'price').left, 9);

  // 4) Crash Point C: throw from writeState AFTER store.write succeeded, followed by a full server RESTART!
  const pC = await reqJson(base, 'POST', '/try', { jobs: [{ do: 'hours', key: 'Saturday', value: 'Closed' }] });
  writeStateCallNum = 0;
  failWriteStateOnCall = 2; // 1st writeState (pending) succeeds; 2nd writeState (commit) throws!
  const resC = await reqJson(base, 'POST', '/do', {
    jobs: [{ do: 'hours', key: 'Saturday', value: 'Closed' }],
    version: pC.json.version,
    id: 'crash-c',
  });
  assert.equal(resC.status, 502);
  assert.equal((await realState.readState()).pending.id, 'crash-c');

  // Simulate full process restart: shut down srv and launch a fresh createCounter instance on the same files
  srv.closeAllConnections?.();
  await new Promise((r) => srv.close(r));

  srv = makeServer();
  base = await startServer(t, srv);

  // First request after restart recovers and commits crash-c!
  const logAfterRestart = await reqJson(base, 'GET', '/log');
  assert.equal(logAfterRestart.status, 200);
  assert.deepEqual(
    logAfterRestart.json.map((e) => e.id),
    ['crash-b1', 'crash-b2', 'crash-c'],
  );
  assert.equal((await realState.readState()).pending, null);
  assert.equal((await reqJson(base, 'GET', '/jobs')).json.jobs.find((j) => j.do === 'hours').left, 9);

  // Replaying crash-c after restart returns cached 200 with no second write
  const writesBeforeReplayC = store.writeCalls;
  const replayC = await reqJson(base, 'POST', '/do', {
    jobs: [{ do: 'hours', key: 'Saturday', value: 'Closed' }],
    version: 'any-old-version',
    id: 'crash-c',
  });
  assert.equal(replayC.status, 200);
  assert.equal(store.writeCalls, writesBeforeReplayC);

  // Undo crash-c also works after recovery, including crash during undo writeState after store.write!
  writeStateCallNum = 0;
  failWriteStateOnCall = 1; // pre-write writeState throws -> undo refused, site unchanged
  const undoPreFail = await reqJson(base, 'POST', '/undo', { id: 'crash-c' });
  assert.equal(undoPreFail.status, 502);
  assert.equal((await reqJson(base, 'GET', '/site')).json.hours.Saturday, 'Closed');

  storeWriteMode = 'throw-before-write'; // store.write throws before writing -> pending dropped on next request
  const undoWriteFail = await reqJson(base, 'POST', '/undo', { id: 'crash-c' });
  assert.equal(undoWriteFail.status, 502);
  assert.equal((await reqJson(base, 'GET', '/site')).json.hours.Saturday, 'Closed');
  assert.equal((await realState.readState()).pending, null);

  writeStateCallNum = 0;
  failWriteStateOnCall = 2; // post-write writeState throws after undo wrote to store -> recovered on replay!
  const undoPostFail = await reqJson(base, 'POST', '/undo', { id: 'crash-c' });
  assert.equal(undoPostFail.status, 502);
  assert.equal((await realState.readState()).pending.id, 'crash-c');

  const writesBeforeUndoReplay = store.writeCalls;
  const undoC = await reqJson(base, 'POST', '/undo', { id: 'crash-c' });
  assert.equal(undoC.status, 200);
  assert.equal(store.writeCalls, writesBeforeUndoReplay, 'recovered undo must not write a second time');
  assert.equal((await reqJson(base, 'GET', '/site')).json.hours.Saturday, '8 to 4');
});

test('fileState mode 0600, atomic rename, restart persistence, and 200 log/done + today-only pruning', async (t) => {
  const dir = await makeTempDir(t);
  const stateFile = path.join(dir, 'nested', 'gift-state.json');
  const fsState = fileState(stateFile);

  // Initially null when file does not exist
  assert.equal(await fsState.readState(), null);

  let clock = new Date('2026-06-01T12:00:00Z');
  const store = fileStore(path.join(dir, 'site'), makeInitialSite());
  const makeServer = () =>
    createCounter({
      gifts: makeGiftsLookup({
        maya: makeGift({
          store,
          stateStore: fsState,
          jobs: [
            { do: 'notice', label: 'Put up a notice', field: 'notice', type: 'text', max: 80, perDay: 300 },
            { do: 'price', label: 'Change a price', field: 'prices', type: 'number', maxMove: 0.3, perDay: 300 },
          ],
        }),
      }),
      now: () => clock,
    });

  const srv1 = makeServer();
  const base1 = await startServer(t, srv1);

  // Do 205 changes (including 1 price change to record startPrices)
  const pPrice = await reqJson(base1, 'POST', '/try', { jobs: [{ do: 'price', key: 'Croissant', value: 4 }] });
  assert.equal(
    (
      await reqJson(base1, 'POST', '/do', {
        jobs: [{ do: 'price', key: 'Croissant', value: 4 }],
        version: pPrice.json.version,
        id: 'id-0',
      })
    ).status,
    200,
  );

  for (let i = 1; i <= 204; i += 1) {
    const tr = await reqJson(base1, 'POST', '/try', { jobs: [{ do: 'notice', value: `Msg ${i}` }] });
    assert.equal(tr.status, 200);
    const dr = await reqJson(base1, 'POST', '/do', {
      jobs: [{ do: 'notice', value: `Msg ${i}` }],
      version: tr.json.version,
      id: `id-${i}`,
    });
    assert.equal(dr.status, 200);
  }

  // Verify file mode is 0600 and no stray .tmp files exist
  const st = await fs.stat(stateFile);
  assert.equal(st.mode & 0o777, 0o600, 'fileState file must have mode 0600');
  const entries = await fs.readdir(path.dirname(stateFile));
  assert.equal(entries.filter((f) => f.endsWith('.tmp')).length, 0);

  // Verify log and done ids are capped at 200 (newest kept)
  const logRes = await reqJson(base1, 'GET', '/log');
  assert.equal(logRes.json.length, 200);
  assert.equal(logRes.json[0].id, 'id-5');
  assert.equal(logRes.json[199].id, 'id-204');

  const persisted1 = await fsState.readState();
  assert.equal(Object.keys(persisted1.done).length, 200);
  assert.equal(persisted1.done['id-0'], undefined);
  assert.ok(persisted1.done['id-204']);
  assert.deepEqual(Object.keys(persisted1.counts), ['2026-06-01']);
  assert.deepEqual(Object.keys(persisted1.startPrices), ['2026-06-01']);

  // Restart server and advance to next UTC day -> previous day counts & startPrices pruned on write
  srv1.closeAllConnections?.();
  await new Promise((r) => srv1.close(r));

  clock = new Date('2026-06-02T01:00:00Z');
  const srv2 = makeServer();
  const base2 = await startServer(t, srv2);

  // Counts reset on new UTC day
  const jobsDay2 = await reqJson(base2, 'GET', '/jobs');
  assert.equal(jobsDay2.json.jobs.find((j) => j.do === 'notice').left, 300);

  const pNext = await reqJson(base2, 'POST', '/try', { jobs: [{ do: 'notice', value: 'Day 2' }] });
  assert.equal(
    (
      await reqJson(base2, 'POST', '/do', {
        jobs: [{ do: 'notice', value: 'Day 2' }],
        version: pNext.json.version,
        id: 'day2-1',
      })
    ).status,
    200,
  );

  const persisted2 = await fsState.readState();
  assert.deepEqual(Object.keys(persisted2.counts), ['2026-06-02']);
  assert.deepEqual(Object.keys(persisted2.startPrices), []);
});

test('fileStore detects stale version conflicts without corrupting site.json', async (t) => {
  const dir = await makeTempDir(t);
  const store = fileStore(dir, makeInitialSite());
  const first = await store.read();
  await store.write({ ...first.site, notice: 'First write' }, first.version);

  await assert.rejects(
    () => store.write({ ...first.site, notice: 'Stale write' }, first.version),
    (err) => err.code === 'CONFLICT',
  );

  const after = await store.read();
  assert.equal(after.site.notice, 'First write');
});

test('githubStore: gateway URL, no Authorization header, status codes, timeout, and no secret leaks', async (t) => {
  const PLANTED_KEY = 'INVENTED-PLANTED-KEY-8a7b6c5d4e3f'; // gitleaks:allow, made up for this test
  const records = [];
  const calls = [];
  let mode = 'ok';
  let currentSite = makeInitialSite();
  let currentSha = 'sha-001';

  const mockFetch = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers });
    assert.equal(init.headers.authorization, undefined);
    assert.equal(init.headers.Authorization, undefined);

    if (mode === 'throw') throw new Error(`Network failed using ${PLANTED_KEY}`);
    if (mode === 'timeout') return new Promise(() => {});
    if (typeof mode === 'object' && mode?.putStatus && init.method === 'PUT') {
      return {
        ok: false,
        status: mode.putStatus,
        async text() {
          return JSON.stringify({ message: `Upstream PUT error ${mode.putStatus} ${PLANTED_KEY}` });
        },
      };
    }
    if (typeof mode === 'number') {
      return {
        ok: false,
        status: mode,
        async text() {
          return JSON.stringify({ message: `Upstream error ${mode} ${PLANTED_KEY}` });
        },
      };
    }
    if (init.method === 'GET') {
      const b64 = Buffer.from(JSON.stringify(currentSite), 'utf8').toString('base64');
      const chunked = b64.match(/.{1,40}/g).join('\n') + '\n';
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify({ sha: currentSha, encoding: 'base64', content: chunked });
        },
      };
    }
    const body = JSON.parse(init.body);
    if (body.sha !== currentSha) {
      return { ok: false, status: 409, async text() { return '{"message":"sha mismatch"}'; } };
    }
    currentSite = JSON.parse(Buffer.from(body.content, 'base64').toString('utf8'));
    currentSha = 'sha-002';
    return { ok: true, status: 200, async text() { return JSON.stringify({ content: { sha: currentSha } }); } };
  };

  const gh = githubStore({
    base: 'http://sprite.internal/v1/gateway/github/conn-42/',
    repo: 'sam/bakery',
    path: 'data/site.json',
    fetch: mockFetch,
    timeoutMs: 40,
  });

  const base = await startServer(
    t,
    createCounter({
      gifts: makeGiftsLookup({ maya: makeGift({ store: gh }) }),
      now: () => new Date('2026-06-01T10:00:00Z'),
    }),
  );

  const recordRes = async (label, method, pathname, body) => {
    const r = await reqJson(base, method, pathname, body);
    records.push({ source: `${label}:body`, text: r.text });
    records.push({ source: `${label}:headers`, text: JSON.stringify(r.headers) });
    return r;
  };

  const p = await recordRes('try', 'POST', '/try', { jobs: [{ do: 'notice', value: 'From GitHub' }] });
  assert.equal(p.status, 200);
  assert.equal(p.json.version, 'sha-001');
  assert.equal(calls[0].url, 'http://sprite.internal/v1/gateway/github/conn-42/repos/sam/bakery/contents/data/site.json');

  const d = await recordRes('do', 'POST', '/do', {
    jobs: [{ do: 'notice', value: 'From GitHub' }],
    version: 'sha-001',
    id: 'gh-1',
  });
  assert.equal(d.status, 200);
  assert.equal((await recordRes('site', 'GET', '/site')).json.notice, 'From GitHub');

  const expected = [
    [401, 'AUTH_ERROR', 502],
    [403, 'FORBIDDEN', 502],
    [404, 'NOT_FOUND', 502],
    [409, 'CONFLICT', 409],
    [422, 'INVALID_UPSTREAM', 502],
    [500, 'UPSTREAM_ERROR', 502],
  ];

  for (const [ghStatus, errCode, httpStatus] of expected) {
    mode = ghStatus;
    await assert.rejects(() => gh.write(currentSite, currentSha), (err) => err.code === errCode);

    mode = { putStatus: ghStatus };
    const doErr = await recordRes(`put-${ghStatus}`, 'POST', '/do', {
      jobs: [{ do: 'notice', value: `Try ${ghStatus}` }],
      version: currentSha,
      id: `gh-put-${ghStatus}`,
    });
    assert.equal(doErr.status, httpStatus);
    assert.equal(doErr.json.ok, false);
    if (ghStatus === 409) {
      assert.equal(doErr.json.stale, true);
    }

    mode = ghStatus;
    const readErr = await recordRes(`get-${ghStatus}`, 'GET', '/site');
    assert.equal(readErr.status, httpStatus);
    assert.equal(readErr.json.ok, false);
  }

  mode = 'throw';
  await recordRes('throw', 'GET', '/site');

  mode = 'timeout';
  await assert.rejects(() => gh.read(), (err) => err.code === 'TIMEOUT');
  const timeoutRes = await recordRes('timeout', 'GET', '/site');
  assert.equal(timeoutRes.status, 504);

  assertNoLeak(records, PLANTED_KEY);
});

test('GitHub through the connector: found by itself, changed for real, and it says so plainly until it is connected', async (t) => {
  let connected = false;
  let file = { sha: 'a', site: makeInitialSite() };
  const seen = [];
  const gateway = http.createServer((q, r) => {
    let b = '';
    q.on('data', (d) => (b += d));
    q.on('end', () => {
      seen.push([q.method, q.url, q.headers.authorization]);
      const send = (o) => r.end(JSON.stringify(o));
      if (q.url.startsWith('/list')) {
        const url = `http://127.0.0.1:${gateway.address().port}/gh`;
        return send({ available: [{ provider: 'github' }], restricted: [], connections: connected ? [{ provider: 'slack' }, { provider: 'github', gateway_base_url: url }] : [] });
      }
      if (q.method === 'PUT') {
        const x = JSON.parse(b);
        file = { sha: 'b', site: JSON.parse(Buffer.from(x.content, 'base64').toString()) };
        return send({});
      }
      send({ sha: file.sha, content: Buffer.from(JSON.stringify(file.site)).toString('base64') });
    });
  });
  await new Promise((ok) => gateway.listen(0, '127.0.0.1', ok));
  t.after(() => gateway.close());

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hmd-repo-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  assert.equal(await repoSettings(dir, {}), undefined);
  await fs.writeFile(path.join(dir, 'repo'), 'sam/bakery\n');
  const { repo, base } = await repoSettings(dir, {});
  assert.equal(repo, 'sam/bakery');

  const store = githubStore({ repo, path: 'bakery.json', base: () => base({ list: `http://127.0.0.1:${gateway.address().port}/list` }) });
  await assert.rejects(store.read(), { code: 'NOT_CONNECTED' });
  connected = true;
  const { site, version } = await store.read();
  await store.write({ ...site, notice: 'Closed Friday' }, version);
  assert.equal(file.site.notice, 'Closed Friday');
  assert.ok(seen.some(([m, u]) => m === 'PUT' && u === '/gh/repos/sam/bakery/contents/bakery.json'));
  assert.ok(seen.every(([, , auth]) => auth === undefined), 'this Sprite never holds a login');
});
