import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { createCounter } from './counter.mjs';
import { giftBook, checkGift } from './gifts.mjs';

const GIFTS_CLI = fileURLToPath(new URL('./gifts.mjs', import.meta.url));

const BASE_SITE = {
  name: 'Corner Bakery',
  notice: '',
  hours: {
    Weekdays: '7 to 17',
    Saturday: '8 to 16',
    Sunday: 'Closed',
  },
  prices: {
    Croissant: 3.5,
    Sourdough: 7,
    'Flat white': 4,
  },
};

const BASE_JOBS = [
  {
    do: 'notice',
    label: 'Put up a notice',
    field: 'notice',
    type: 'text',
    max: 80,
    perDay: 5,
  },
  {
    do: 'price',
    label: 'Change a price',
    field: 'prices',
    type: 'number',
    maxMove: 0.3,
    perDay: 10,
  },
  {
    do: 'hours',
    label: 'Change opening hours',
    field: 'hours',
    type: 'hours',
    perDay: 10,
  },
];

function sha(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function request(port, method, urlPath, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const reqHeaders = { ...headers };
    if (payload !== null) {
      reqHeaders['content-type'] = 'application/json';
      reqHeaders['content-length'] = Buffer.byteLength(payload);
    }
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        method,
        path: urlPath,
        headers: reqHeaders,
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
          } catch {}
          resolve({ status: res.statusCode, json, text });
        });
      },
    );
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

async function withHarness({ startTime = '2026-06-01T12:00:00.000Z', gift = true, until = null, jobs = BASE_JOBS } = {}, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'counter-v3-'));
  let nowDate = new Date(startTime);
  const now = () => new Date(nowDate.getTime());
  const setNow = (iso) => {
    nowDate = new Date(iso);
  };

  const book = giftBook(dir, { firstSite: structuredClone(BASE_SITE), now });
  const rosaHash = sha('rosa-root-key');
  if (gift) {
    book.add('bakery', {
      to: 'Rosa',
      giver: 'Sam',
      linkHash: rosaHash,
      site: 'bakery',
      jobs: structuredClone(jobs),
      until,
    });
  }

  const identify = (req) => {
    const val = req.headers['sprite-name'];
    return typeof val === 'string' ? val : null;
  };

  const server = createCounter({ gifts: book.gifts, identify, now });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  const call = (method, urlPath, { link, body, sprite = 'bakery', extraHeaders = {} } = {}) => {
    const headers = { ...extraHeaders };
    if (sprite !== null) headers['sprite-name'] = sprite;
    if (link !== undefined) headers['x-link'] = link;
    return request(port, method, urlPath, { headers, body });
  };

  const doJobs = async (id, reqJobs, { link } = {}) => {
    const tried = await call('POST', '/try', { link, body: { jobs: reqJobs } });
    if (tried.status !== 200) return tried;
    return call('POST', '/do', {
      link,
      body: { id, version: tried.json.version, jobs: reqJobs },
    });
  };

  try {
    await fn({ dir, book, server, port, rosaHash, now, setNow, call, doJobs });
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function runCli(dir, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [GIFTS_CLI, ...args], {
      env: { ...process.env, DIR: dir },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => {
      stdout += d;
    });
    child.stderr.on('data', (d) => {
      stderr += d;
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

test('passing on with less and /jobs fields', async () => {
  await withHarness({ until: '2026-07-01T00:00:00.000Z' }, async ({ rosaHash, call, doJobs }) => {
    const machineJobs = await call('GET', '/jobs');
    assert.equal(machineJobs.status, 200);
    assert.equal(machineJobs.json.to, 'Rosa');
    assert.equal(machineJobs.json.giver, 'Sam');
    assert.equal(machineJobs.json.linkHash, rosaHash);
    assert.equal(machineJobs.json.from, 'Sam');
    assert.deepEqual(machineJobs.json.chain, ['Sam', 'Rosa']);
    assert.equal(machineJobs.json.until, '2026-07-01T00:00:00.000Z');
    assert.deepEqual(machineJobs.json.passed, []);
    assert.equal(machineJobs.json.canPass, true);

    const rosaJobs = await call('GET', '/jobs', { link: rosaHash });
    assert.equal(rosaJobs.status, 200);
    assert.equal('linkHash' in rosaJobs.json, false);
    assert.equal(rosaJobs.json.to, 'Rosa');
    assert.equal(rosaJobs.json.from, 'Sam');
    assert.deepEqual(rosaJobs.json.chain, ['Sam', 'Rosa']);

    const boHash = sha('bo-key');
    const noHeaderPass = await call('POST', '/pass', {
      body: { to: 'Bo', linkHash: boHash, jobs: [{ do: 'notice' }] },
    });
    assert.equal(noHeaderPass.status, 403);

    const passed = await call('POST', '/pass', {
      link: rosaHash,
      body: {
        to: '  Bo  ',
        linkHash: boHash,
        jobs: [{ do: 'price', maxMove: 0.15 }, { do: 'notice' }],
        until: '2026-06-20T00:00:00.000Z',
      },
    });
    assert.equal(passed.status, 200);
    assert.deepEqual(passed.json, { ok: true, id: boHash.slice(0, 12) });

    const rosaJobsAfter = await call('GET', '/jobs', { link: rosaHash });
    assert.deepEqual(rosaJobsAfter.json.passed, [
      {
        id: boHash.slice(0, 12),
        to: 'Bo',
        jobs: ['price', 'notice'],
        until: '2026-06-20T00:00:00.000Z',
        back: false,
      },
    ]);

    const boJobs = await call('GET', '/jobs', { link: boHash });
    assert.equal(boJobs.status, 200);
    assert.equal('linkHash' in boJobs.json, false);
    assert.equal(boJobs.json.to, 'Bo');
    assert.equal(boJobs.json.giver, 'Sam');
    assert.equal(boJobs.json.from, 'Rosa');
    assert.deepEqual(boJobs.json.chain, ['Sam', 'Rosa', 'Bo']);
    assert.equal(boJobs.json.until, '2026-06-20T00:00:00.000Z');
    assert.deepEqual(boJobs.json.passed, []);
    assert.equal(boJobs.json.canPass, true);
    assert.deepEqual(
      boJobs.json.jobs.map((j) => j.do),
      ['notice', 'price'],
    );
    assert.equal(boJobs.json.jobs.find((j) => j.do === 'price').maxMove, 0.15);

    const hoursTry = await call('POST', '/try', {
      link: boHash,
      body: { jobs: [{ do: 'hours', key: 'Sunday', value: '9 to 12' }] },
    });
    assert.equal(hoursTry.status, 403);

    const tooBigPrice = await call('POST', '/try', {
      link: boHash,
      body: { jobs: [{ do: 'price', key: 'Croissant', value: 4.2 }] },
    });
    assert.equal(tooBigPrice.status, 403);

    const okPrice = await doJobs('bo-price-1', [{ do: 'price', key: 'Croissant', value: 3.85 }], { link: boHash });
    assert.equal(okPrice.status, 200);
    const siteRes = await call('GET', '/site', { link: boHash });
    assert.equal(siteRes.json.prices.Croissant, 3.85);
  });
});

test('refusal of more: extra job, bigger maxMove, longer until, and invalid pass payloads', async () => {
  await withHarness({ until: '2026-07-01T00:00:00.000Z' }, async ({ rosaHash, call }) => {
    const boHash = sha('bo-refusal');
    const p1 = await call('POST', '/pass', {
      link: rosaHash,
      body: {
        to: 'Bo',
        linkHash: boHash,
        jobs: [{ do: 'price', maxMove: 0.15 }],
        until: '2026-06-15T00:00:00.000Z',
      },
    });
    assert.equal(p1.status, 200);

    const extraJob = await call('POST', '/pass', {
      link: boHash,
      body: { to: 'Cy', linkHash: sha('cy-1'), jobs: [{ do: 'hours' }] },
    });
    assert.equal(extraJob.status, 403);
    assert.equal(extraJob.json.why, 'You can only pass on what you have.');

    const biggerMove = await call('POST', '/pass', {
      link: boHash,
      body: { to: 'Cy', linkHash: sha('cy-2'), jobs: [{ do: 'price', maxMove: 0.2 }] },
    });
    assert.equal(biggerMove.status, 403);
    assert.equal(biggerMove.json.why, 'You can only pass on what you have.');

    const zeroMove = await call('POST', '/pass', {
      link: boHash,
      body: { to: 'Cy', linkHash: sha('cy-3'), jobs: [{ do: 'price', maxMove: 0 }] },
    });
    assert.equal(zeroMove.status, 400);

    const longerUntil = await call('POST', '/pass', {
      link: boHash,
      body: {
        to: 'Cy',
        linkHash: sha('cy-4'),
        jobs: [{ do: 'price', maxMove: 0.1 }],
        until: '2026-06-20T00:00:00.000Z',
      },
    });
    assert.equal(longerUntil.status, 403);
    assert.equal(longerUntil.json.why, 'You can only pass on what you have.');

    const pastUntil = await call('POST', '/pass', {
      link: boHash,
      body: {
        to: 'Cy',
        linkHash: sha('cy-5'),
        jobs: [{ do: 'price', maxMove: 0.1 }],
        until: '2026-05-01T00:00:00.000Z',
      },
    });
    assert.equal(pastUntil.status, 400);

    const dupHash = await call('POST', '/pass', {
      link: boHash,
      body: { to: 'Cy', linkHash: rosaHash, jobs: [{ do: 'price', maxMove: 0.1 }] },
    });
    assert.equal(dupHash.status, 409);

    const dupJob = await call('POST', '/pass', {
      link: boHash,
      body: { to: 'Cy', linkHash: sha('cy-6'), jobs: [{ do: 'price' }, { do: 'price' }] },
    });
    assert.equal(dupJob.status, 400);

    const badName = await call('POST', '/pass', {
      link: boHash,
      body: { to: '<Cy>', linkHash: sha('cy-7'), jobs: [{ do: 'price' }] },
    });
    assert.equal(badName.status, 400);

    const cyHash = sha('cy-ok');
    const inheritUntil = await call('POST', '/pass', {
      link: boHash,
      body: { to: 'Cy', linkHash: cyHash, jobs: [{ do: 'price', maxMove: 0.1 }] },
    });
    assert.equal(inheritUntil.status, 200);
    const cyJobs = await call('GET', '/jobs', { link: cyHash });
    assert.equal(cyJobs.json.until, '2026-06-15T00:00:00.000Z');
  });
});

test('chain of three enforces smallest limits along the way', async () => {
  await withHarness({ until: '2026-07-01T00:00:00.000Z' }, async ({ dir, rosaHash, call }) => {
    const boHash = sha('bo-chain');
    const cyHash = sha('cy-chain');

    const r1 = await call('POST', '/pass', {
      link: rosaHash,
      body: {
        to: 'Bo',
        linkHash: boHash,
        jobs: [
          { do: 'notice', max: 50, perDay: 4 },
          { do: 'price', maxMove: 0.2, perDay: 6 },
        ],
        until: '2026-06-20T00:00:00.000Z',
      },
    });
    assert.equal(r1.status, 200);

    const r2 = await call('POST', '/pass', {
      link: boHash,
      body: {
        to: 'Cy',
        linkHash: cyHash,
        jobs: [
          { do: 'notice', max: 30, perDay: 2 },
          { do: 'price', maxMove: 0.1, perDay: 4 },
        ],
        until: '2026-06-15T00:00:00.000Z',
      },
    });
    assert.equal(r2.status, 200);

    // Tighten Bo's record directly in gifts.json to confirm intersection takes min along every ancestor.
    const giftsFile = path.join(dir, 'gifts.json');
    const data = JSON.parse(fs.readFileSync(giftsFile, 'utf8'));
    const boLink = data.bakery.links.find((l) => l.hash === boHash);
    boLink.until = '2026-06-10T00:00:00.000Z';
    boLink.jobs.find((j) => j.do === 'price').perDay = 3;
    boLink.jobs.find((j) => j.do === 'notice').max = 20;
    fs.writeFileSync(giftsFile, JSON.stringify(data, null, 2));

    const cyJobs = await call('GET', '/jobs', { link: cyHash });
    assert.equal(cyJobs.status, 200);
    assert.deepEqual(cyJobs.json.chain, ['Sam', 'Rosa', 'Bo', 'Cy']);
    assert.equal(cyJobs.json.from, 'Bo');
    assert.equal(cyJobs.json.until, '2026-06-10T00:00:00.000Z');
    const notice = cyJobs.json.jobs.find((j) => j.do === 'notice');
    const price = cyJobs.json.jobs.find((j) => j.do === 'price');
    assert.equal(notice.max, 20);
    assert.equal(notice.perDay, 2);
    assert.equal(price.maxMove, 0.1);
    assert.equal(price.perDay, 3);

    const tooLongNotice = await call('POST', '/try', {
      link: cyHash,
      body: { jobs: [{ do: 'notice', value: 'x'.repeat(25) }] },
    });
    assert.equal(tooLongNotice.status, 403);

    const okNotice = await call('POST', '/try', {
      link: cyHash,
      body: { jobs: [{ do: 'notice', value: 'Short notice' }] },
    });
    assert.equal(okNotice.status, 200);

    const tooBigPrice = await call('POST', '/try', {
      link: cyHash,
      body: { jobs: [{ do: 'price', key: 'Flat white', value: 4.5 }] },
    });
    assert.equal(tooBigPrice.status, 403);

    const okPrice = await call('POST', '/try', {
      link: cyHash,
      body: { jobs: [{ do: 'price', key: 'Flat white', value: 4.4 }] },
    });
    assert.equal(okPrice.status, 200);
  });
});

test('/unpass in the middle stops everyone below at once and leaves the one above', async () => {
  await withHarness({}, async ({ rosaHash, call }) => {
    const boHash = sha('bo-unpass');
    const cyHash = sha('cy-unpass');
    const diHash = sha('di-unpass');

    const pBo = await call('POST', '/pass', {
      link: rosaHash,
      body: { to: 'Bo', linkHash: boHash, jobs: [{ do: 'notice' }] },
    });
    const pCy = await call('POST', '/pass', {
      link: boHash,
      body: { to: 'Cy', linkHash: cyHash, jobs: [{ do: 'notice' }] },
    });
    const pDi = await call('POST', '/pass', {
      link: cyHash,
      body: { to: 'Di', linkHash: diHash, jobs: [{ do: 'notice' }] },
    });
    assert.equal(pBo.status, 200);
    assert.equal(pCy.status, 200);
    assert.equal(pDi.status, 200);

    // Lower or same links cannot unpass themselves or ancestors.
    assert.equal((await call('POST', '/unpass', { link: cyHash, body: { id: pBo.json.id } })).status, 403);
    assert.equal((await call('POST', '/unpass', { link: boHash, body: { id: pBo.json.id } })).status, 403);
    assert.equal((await call('POST', '/unpass', { link: diHash, body: { id: pCy.json.id } })).status, 403);

    // Rosa unpasses Bo (middle of chain).
    const unpass1 = await call('POST', '/unpass', { link: rosaHash, body: { id: pBo.json.id } });
    assert.equal(unpass1.status, 200);
    assert.deepEqual(unpass1.json, { ok: true });

    // Doing it twice is fine.
    const unpass2 = await call('POST', '/unpass', { link: rosaHash, body: { id: pBo.json.id } });
    assert.equal(unpass2.status, 200);
    assert.deepEqual(unpass2.json, { ok: true });

    const boRes = await call('GET', '/jobs', { link: boHash });
    assert.equal(boRes.status, 403);
    assert.deepEqual(boRes.json, { ok: false, gone: true, from: 'Rosa' });

    const cyRes = await call('GET', '/jobs', { link: cyHash });
    assert.equal(cyRes.status, 403);
    assert.deepEqual(cyRes.json, { ok: false, gone: true, from: 'Bo' });

    const diRes = await call('GET', '/jobs', { link: diHash });
    assert.equal(diRes.status, 403);
    assert.deepEqual(diRes.json, { ok: false, gone: true, from: 'Cy' });

    // Rosa above is unaffected.
    assert.equal((await call('GET', '/jobs', { link: rosaHash })).status, 200);

    // Ancestor can also directly unpass a grandchild without stopping the child.
    const bo2Hash = sha('bo2-unpass');
    const cy2Hash = sha('cy2-unpass');
    await call('POST', '/pass', { link: rosaHash, body: { to: 'Bo2', linkHash: bo2Hash, jobs: [{ do: 'notice' }] } });
    const pCy2 = await call('POST', '/pass', {
      link: bo2Hash,
      body: { to: 'Cy2', linkHash: cy2Hash, jobs: [{ do: 'notice' }] },
    });
    const unpassGrandchild = await call('POST', '/unpass', { link: rosaHash, body: { id: pCy2.json.id } });
    assert.equal(unpassGrandchild.status, 200);
    assert.equal((await call('GET', '/jobs', { link: cy2Hash })).status, 403);
    assert.equal((await call('GET', '/jobs', { link: bo2Hash })).status, 200);
  });
});

test('the gift back flag stops all links and the machine', async () => {
  await withHarness({}, async ({ book, rosaHash, call }) => {
    const boHash = sha('bo-back');
    const cyHash = sha('cy-back');
    await call('POST', '/pass', { link: rosaHash, body: { to: 'Bo', linkHash: boHash, jobs: [{ do: 'notice' }] } });
    await call('POST', '/pass', { link: boHash, body: { to: 'Cy', linkHash: cyHash, jobs: [{ do: 'notice' }] } });

    book.back('bakery');

    for (const link of [undefined, rosaHash, boHash, cyHash]) {
      const res = await call('GET', '/jobs', { link });
      assert.equal(res.status, 403);
      assert.equal(res.json.gone, true);
    }
  });
});

test('until validation and expiry stops a link first and then the whole gift', async () => {
  const baseNow = new Date('2026-06-01T12:00:00.000Z');
  const sample = {
    to: 'Rosa',
    giver: 'Sam',
    linkHash: sha('check-gift'),
    site: 'bakery',
    jobs: BASE_JOBS,
  };
  assert.equal(checkGift(sample, baseNow).until, null);
  assert.equal(checkGift({ ...sample, until: null }, baseNow).until, null);
  assert.equal(
    checkGift({ ...sample, until: '2026-06-10T00:00:00.000Z' }, baseNow).until,
    '2026-06-10T00:00:00.000Z',
  );
  assert.throws(() => checkGift({ ...sample, until: '2026-06-01T12:00:00.000Z' }, baseNow));
  assert.throws(() => checkGift({ ...sample, until: '2026-05-01T00:00:00.000Z' }, baseNow));
  assert.throws(() => checkGift({ ...sample, until: '2028-01-01T00:00:00.000Z' }, baseNow));
  assert.throws(() => checkGift({ ...sample, until: 'next week' }, baseNow));

  await withHarness(
    { startTime: '2026-06-01T12:00:00.000Z', until: '2026-06-20T00:00:00.000Z' },
    async ({ book, rosaHash, setNow, call }) => {
      const boHash = sha('bo-until');
      const cyHash = sha('cy-until');
      await call('POST', '/pass', {
        link: rosaHash,
        body: {
          to: 'Bo',
          linkHash: boHash,
          jobs: [{ do: 'notice' }],
          until: '2026-06-05T00:00:00.000Z',
        },
      });
      await call('POST', '/pass', {
        link: boHash,
        body: { to: 'Cy', linkHash: cyHash, jobs: [{ do: 'notice' }] },
      });

      setNow('2026-06-04T23:59:59.000Z');
      assert.equal((await call('GET', '/jobs', { link: rosaHash })).status, 200);
      assert.equal((await call('GET', '/jobs', { link: boHash })).status, 200);
      assert.equal((await call('GET', '/jobs', { link: cyHash })).status, 200);

      setNow('2026-06-05T00:00:01.000Z');
      const boExpired = await call('GET', '/jobs', { link: boHash });
      assert.equal(boExpired.status, 403);
      assert.deepEqual(boExpired.json, { ok: false, gone: true, from: 'Rosa' });
      const cyExpired = await call('GET', '/jobs', { link: cyHash });
      assert.equal(cyExpired.status, 403);
      assert.deepEqual(cyExpired.json, { ok: false, gone: true, from: 'Bo' });
      assert.equal((await call('GET', '/jobs', { link: rosaHash })).status, 200);

      setNow('2026-06-20T00:00:01.000Z');
      assert.equal((await book.gifts('bakery')).back, true);
      for (const link of [undefined, rosaHash, boHash, cyHash]) {
        const res = await call('GET', '/jobs', { link });
        assert.equal(res.status, 403);
        assert.equal(res.json.gone, true);
      }
    },
  );
});

test('shared daily counts across links never create extra allowance or negative left', async () => {
  const jobs = [
    { do: 'notice', label: 'Put up a notice', field: 'notice', type: 'text', max: 80, perDay: 3 },
  ];
  await withHarness({ jobs }, async ({ rosaHash, call, doJobs }) => {
    const boHash = sha('bo-counts');
    await call('POST', '/pass', {
      link: rosaHash,
      body: { to: 'Bo', linkHash: boHash, jobs: [{ do: 'notice', perDay: 2 }] },
    });

    assert.equal((await doJobs('n1', [{ do: 'notice', value: 'One' }], { link: rosaHash })).status, 200);
    assert.equal((await call('GET', '/jobs', { link: rosaHash })).json.jobs[0].left, 2);
    assert.equal((await call('GET', '/jobs', { link: boHash })).json.jobs[0].left, 1);

    assert.equal((await doJobs('n2', [{ do: 'notice', value: 'Two' }], { link: boHash })).status, 200);
    assert.equal((await call('GET', '/jobs', { link: rosaHash })).json.jobs[0].left, 1);
    assert.equal((await call('GET', '/jobs', { link: boHash })).json.jobs[0].left, 0);

    const boBlocked = await call('POST', '/try', {
      link: boHash,
      body: { jobs: [{ do: 'notice', value: 'Three by Bo' }] },
    });
    assert.equal(boBlocked.status, 403);

    assert.equal((await doJobs('n3', [{ do: 'notice', value: 'Three by Rosa' }], { link: rosaHash })).status, 200);
    assert.equal((await call('GET', '/jobs', { link: rosaHash })).json.jobs[0].left, 0);
    assert.equal((await call('GET', '/jobs', { link: boHash })).json.jobs[0].left, 0);

    const rosaBlocked = await call('POST', '/try', {
      link: rosaHash,
      body: { jobs: [{ do: 'notice', value: 'Four' }] },
    });
    assert.equal(rosaBlocked.status, 403);
  });
});

test('prices are capped by the start of the day across links', async () => {
  await withHarness({}, async ({ rosaHash, call, doJobs }) => {
    const boHash = sha('bo-prices');
    await call('POST', '/pass', {
      link: rosaHash,
      body: { to: 'Bo', linkHash: boHash, jobs: [{ do: 'price', maxMove: 0.1 }] },
    });

    // Croissant starts at 3.50. Rosa moves it +20% to 4.20 (within 30%).
    assert.equal(
      (await doJobs('p1', [{ do: 'price', key: 'Croissant', value: 4.2 }], { link: rosaHash })).status,
      200,
    );

    // Bo cannot move to 4.30 (+22.9% from start 3.50, even though only +2.4% from 4.20).
    const boOverStart = await call('POST', '/try', {
      link: boHash,
      body: { jobs: [{ do: 'price', key: 'Croissant', value: 4.3 }] },
    });
    assert.equal(boOverStart.status, 403);

    // Bo can move to 3.85 (+10% from start 3.50).
    assert.equal(
      (await doJobs('p2', [{ do: 'price', key: 'Croissant', value: 3.85 }], { link: boHash })).status,
      200,
    );

    // Rosa cannot move from 3.85 to 4.80 (+37.1% from start 3.50, even though <30% from 3.85).
    const rosaOverStart = await call('POST', '/try', {
      link: rosaHash,
      body: { jobs: [{ do: 'price', key: 'Croissant', value: 4.8 }] },
    });
    assert.equal(rosaOverStart.status, 403);

    // Rosa can move to 4.55 (+30% from start 3.50).
    assert.equal(
      (await doJobs('p3', [{ do: 'price', key: 'Croissant', value: 4.55 }], { link: rosaHash })).status,
      200,
    );
  });
});

test('undo rules and repeated id across links', async () => {
  await withHarness({}, async ({ dir, rosaHash, call, doJobs }) => {
    const boHash = sha('bo-undo');
    const cyHash = sha('cy-undo');
    const danHash = sha('dan-undo');

    await call('POST', '/pass', { link: rosaHash, body: { to: 'Bo', linkHash: boHash, jobs: [{ do: 'notice' }] } });
    await call('POST', '/pass', { link: boHash, body: { to: 'Cy', linkHash: cyHash, jobs: [{ do: 'notice' }] } });
    await call('POST', '/pass', { link: rosaHash, body: { to: 'Dan', linkHash: danHash, jobs: [{ do: 'notice' }] } });

    // Bo makes change c1.
    const c1 = await doJobs('c1', [{ do: 'notice', value: 'By Bo' }], { link: boHash });
    assert.equal(c1.status, 200);

    // Idempotent replay by same link returns 200; repeated id via another link returns 409.
    const replaySame = await call('POST', '/do', {
      link: boHash,
      body: { id: 'c1', version: 'stale', jobs: [{ do: 'notice', value: 'By Bo' }] },
    });
    assert.equal(replaySame.status, 200);
    const replayOther = await call('POST', '/do', {
      link: rosaHash,
      body: { id: 'c1', version: 'stale', jobs: [{ do: 'notice', value: 'By Bo' }] },
    });
    assert.equal(replayOther.status, 409);

    // Child Cy and sibling Dan cannot undo Bo's change.
    const cyUndo = await call('POST', '/undo', { link: cyHash, body: { id: 'c1' } });
    assert.equal(cyUndo.status, 403);
    assert.equal(cyUndo.json.why, 'Only Bo can undo that.');

    const danUndo = await call('POST', '/undo', { link: danHash, body: { id: 'c1' } });
    assert.equal(danUndo.status, 403);
    assert.equal(danUndo.json.why, 'Only Bo can undo that.');

    // Parent Rosa can undo Bo's change.
    assert.equal((await call('POST', '/undo', { link: rosaHash, body: { id: 'c1' } })).status, 200);

    // Bo can undo Bo's own change.
    assert.equal((await doJobs('c2', [{ do: 'notice', value: 'Bo again' }], { link: boHash })).status, 200);
    assert.equal((await call('POST', '/undo', { link: boHash, body: { id: 'c2' } })).status, 200);

    // Bo cannot undo Rosa's change; Rosa can.
    assert.equal((await doJobs('c3', [{ do: 'notice', value: 'By Rosa' }], { link: rosaHash })).status, 200);
    const boUndoRosa = await call('POST', '/undo', { link: boHash, body: { id: 'c3' } });
    assert.equal(boUndoRosa.status, 403);
    assert.equal(boUndoRosa.json.why, 'Only Rosa can undo that.');
    assert.equal((await call('POST', '/undo', { link: rosaHash, body: { id: 'c3' } })).status, 200);

    // Machine (no header) makes c4; Bo cannot undo it, root link Rosa can.
    assert.equal((await doJobs('c4', [{ do: 'notice', value: 'By Machine' }])).status, 200);
    const boUndoMachine = await call('POST', '/undo', { link: boHash, body: { id: 'c4' } });
    assert.equal(boUndoMachine.status, 403);
    assert.equal(boUndoMachine.json.why, 'Only Rosa can undo that.');
    assert.equal((await call('POST', '/undo', { link: rosaHash, body: { id: 'c4' } })).status, 200);

    // Machine (no header) can undo any newest change (e.g. Bo's c5).
    assert.equal((await doJobs('c5', [{ do: 'notice', value: 'Bo c5' }], { link: boHash })).status, 200);
    assert.equal((await call('POST', '/undo', { body: { id: 'c5' } })).status, 200);

    // Legacy active batch without link/by: Bo refused, root link Rosa allowed.
    const sitePath = path.join(dir, 'sites', 'bakery', 'site.json');
    const site = JSON.parse(fs.readFileSync(sitePath, 'utf8'));
    site.notice = 'Legacy notice';
    fs.writeFileSync(sitePath, JSON.stringify(site, null, 2) + '\n');

    const statePath = path.join(dir, 'state', 'bakery.json');
    const st = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    st.active.push({
      id: 'legacy-1',
      changes: [{ job: { do: 'notice', value: 'Legacy notice' }, was: 'No notice', now: 'Legacy notice' }],
      before: { notice: '' },
      after: { notice: 'Legacy notice' },
    });
    fs.writeFileSync(statePath, JSON.stringify(st, null, 2) + '\n');

    const boUndoLegacy = await call('POST', '/undo', { link: boHash, body: { id: 'legacy-1' } });
    assert.equal(boUndoLegacy.status, 403);
    assert.equal(boUndoLegacy.json.why, 'Only Rosa can undo that.');
    assert.equal((await call('POST', '/undo', { link: rosaHash, body: { id: 'legacy-1' } })).status, 200);
  });
});

test('unknown, malformed, and repeated x-link headers return 401 locked', async () => {
  await withHarness({}, async ({ rosaHash, call }) => {
    const boHash = sha('bo-hdr');
    await call('POST', '/pass', { link: rosaHash, body: { to: 'Bo', linkHash: boHash, jobs: [{ do: 'notice' }] } });

    const cases = [
      sha('completely-unknown'),
      'short',
      '',
      rosaHash.toUpperCase(),
      'g'.repeat(64),
      [rosaHash, rosaHash],
      [rosaHash, boHash],
    ];

    for (const bad of cases) {
      const res = await call('GET', '/jobs', { link: bad });
      assert.equal(res.status, 401);
      assert.deepEqual(res.json, { ok: false, locked: true, giver: 'Sam' });
    }
  });
});

test('no hash leaks from /jobs with x-link, /log, or list()', async () => {
  await withHarness({}, async ({ dir, book, rosaHash, call, doJobs }) => {
    const boHash = sha('bo-leak');
    const cyHash = sha('cy-leak');
    const allHashes = [rosaHash, boHash, cyHash];

    await call('POST', '/pass', { link: rosaHash, body: { to: 'Bo', linkHash: boHash, jobs: [{ do: 'notice' }] } });
    await call('POST', '/pass', { link: boHash, body: { to: 'Cy', linkHash: cyHash, jobs: [{ do: 'notice' }] } });

    assert.equal((await doJobs('l1', [{ do: 'notice', value: 'From Rosa' }], { link: rosaHash })).status, 200);
    assert.equal((await doJobs('l2', [{ do: 'notice', value: 'From Bo' }], { link: boHash })).status, 200);
    assert.equal((await call('POST', '/undo', { link: boHash, body: { id: 'l2' } })).status, 200);
    assert.equal((await doJobs('l3', [{ do: 'notice', value: 'From Machine' }])).status, 200);

    // State file itself records by and link.
    const rawState = JSON.parse(fs.readFileSync(path.join(dir, 'state', 'bakery.json'), 'utf8'));
    assert.equal(rawState.log[0].by, 'Rosa');
    assert.equal(rawState.log[0].link, rosaHash);
    assert.equal(rawState.log[1].by, 'Bo');
    assert.equal(rawState.log[1].link, boHash);
    assert.equal(rawState.log[3].by, 'Rosa');
    assert.equal(rawState.log[3].link, null);
    assert.equal(rawState.active[0].by, 'Rosa');
    assert.equal(rawState.active[0].link, rosaHash);

    for (const link of [rosaHash, boHash, cyHash]) {
      const jobsRes = await call('GET', '/jobs', { link });
      assert.equal(jobsRes.status, 200);
      assert.equal('linkHash' in jobsRes.json, false);
      for (const h of allHashes) {
        assert.equal(jobsRes.text.includes(h), false);
      }
    }

    for (const link of [undefined, rosaHash, boHash]) {
      const logRes = await call('GET', '/log', { link });
      assert.equal(logRes.status, 200);
      assert.equal(logRes.json.length, 4);
      assert.deepEqual(
        logRes.json.map((e) => e.by),
        ['Rosa', 'Bo', 'Bo', 'Rosa'],
      );
      for (const entry of logRes.json) {
        assert.equal('link' in entry, false);
      }
      for (const h of allHashes) {
        assert.equal(logRes.text.includes(h), false);
      }
    }

    const listed = await book.list();
    assert.equal(listed.length, 1);
    assert.equal('linkHash' in listed[0], false);
    assert.deepEqual(listed[0].links, [
      { id: boHash.slice(0, 12), to: 'Bo', from: 'Rosa', jobs: ['notice'], until: null, back: false },
      { id: cyHash.slice(0, 12), to: 'Cy', from: 'Bo', jobs: ['notice'], until: null, back: false },
    ]);
    assert.deepEqual(
      listed[0].log.map((e) => e.by),
      ['Rosa', 'Bo', 'Bo', 'Rosa'],
    );
    for (const entry of listed[0].log) {
      assert.equal('link' in entry, false);
    }
    const listText = JSON.stringify(listed);
    for (const h of allHashes) {
      assert.equal(listText.includes(h), false);
    }
  });
});

test('loops and missing parent are treated as over', async () => {
  await withHarness({}, async ({ dir, rosaHash, call }) => {
    const loopA = sha('loop-a');
    const loopB = sha('loop-b');
    const selfLoop = sha('self-loop');
    const orphan = sha('orphan');
    const missingParent = sha('does-not-exist');

    const giftsFile = path.join(dir, 'gifts.json');
    const data = JSON.parse(fs.readFileSync(giftsFile, 'utf8'));
    data.bakery.links = [
      { hash: loopA, parent: loopB, to: 'LoopA', jobs: BASE_JOBS, until: null, back: false, madeAt: '2026-06-01T12:00:00.000Z' },
      { hash: loopB, parent: loopA, to: 'LoopB', jobs: BASE_JOBS, until: null, back: false, madeAt: '2026-06-01T12:00:00.000Z' },
      { hash: selfLoop, parent: selfLoop, to: 'Self', jobs: BASE_JOBS, until: null, back: false, madeAt: '2026-06-01T12:00:00.000Z' },
      { hash: orphan, parent: missingParent, to: 'Orphan', jobs: BASE_JOBS, until: null, back: false, madeAt: '2026-06-01T12:00:00.000Z' },
    ];
    fs.writeFileSync(giftsFile, JSON.stringify(data, null, 2));

    for (const bad of [loopA, loopB, selfLoop, orphan]) {
      const res = await call('GET', '/jobs', { link: bad });
      assert.equal(res.status, 403);
      assert.equal(res.json.gone, true);
      assert.equal(typeof res.json.from, 'string');
    }

    assert.equal((await call('GET', '/jobs', { link: rosaHash })).status, 200);
  });
});

test('old records without until, links, by, or link still work', async () => {
  await withHarness({ gift: false }, async ({ dir, book, rosaHash, call }) => {
    fs.mkdirSync(path.join(dir, 'state'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'gifts.json'),
      JSON.stringify(
        {
          bakery: {
            to: 'Rosa',
            giver: 'Sam',
            linkHash: rosaHash,
            site: 'bakery',
            jobs: BASE_JOBS,
            back: false,
            madeAt: '2026-01-01T00:00:00.000Z',
          },
        },
        null,
        2,
      ),
    );
    fs.writeFileSync(
      path.join(dir, 'state', 'bakery.json'),
      JSON.stringify(
        {
          counts: {},
          startPrices: {},
          log: [
            {
              id: 'old-1',
              action: 'do',
              changes: [{ job: { do: 'notice', value: 'Old' }, was: 'No notice', now: 'Old' }],
              at: '2026-01-02T00:00:00.000Z',
            },
          ],
          active: [],
          doneOrder: [],
          done: {},
          undoneOrder: [],
          undone: {},
          pending: null,
        },
        null,
        2,
      ),
    );

    const noHdr = await call('GET', '/jobs');
    assert.equal(noHdr.status, 200);
    assert.equal(noHdr.json.linkHash, rosaHash);
    assert.equal(noHdr.json.until, null);
    assert.deepEqual(noHdr.json.passed, []);
    assert.equal(noHdr.json.canPass, true);

    const withHdr = await call('GET', '/jobs', { link: rosaHash });
    assert.equal(withHdr.status, 200);
    assert.equal('linkHash' in withHdr.json, false);

    const logRes = await call('GET', '/log', { link: rosaHash });
    assert.equal(logRes.status, 200);
    assert.equal(logRes.json.length, 1);
    assert.equal(logRes.json[0].id, 'old-1');

    const listed = await book.list();
    assert.equal(listed.length, 1);
    assert.deepEqual(listed[0].links, []);
    assert.equal(listed[0].log[0].id, 'old-1');
    assert.equal('linkHash' in listed[0], false);

    const boHash = sha('bo-from-old');
    assert.equal(
      (await call('POST', '/pass', { link: rosaHash, body: { to: 'Bo', linkHash: boHash, jobs: [{ do: 'notice' }] } })).status,
      200,
    );
    assert.equal((await call('GET', '/jobs', { link: boHash })).status, 200);
  });
});

test('5-name chain limit and 20-active-link limit', async () => {
  await withHarness({}, async ({ rosaHash, call }) => {
    const boHash = sha('depth-bo');
    const cyHash = sha('depth-cy');
    const diHash = sha('depth-di');

    assert.equal((await call('POST', '/pass', { link: rosaHash, body: { to: 'Bo', linkHash: boHash, jobs: [{ do: 'notice' }] } })).status, 200);
    assert.equal((await call('POST', '/pass', { link: boHash, body: { to: 'Cy', linkHash: cyHash, jobs: [{ do: 'notice' }] } })).status, 200);
    assert.equal((await call('POST', '/pass', { link: cyHash, body: { to: 'Di', linkHash: diHash, jobs: [{ do: 'notice' }] } })).status, 200);

    const diJobs = await call('GET', '/jobs', { link: diHash });
    assert.equal(diJobs.status, 200);
    assert.deepEqual(diJobs.json.chain, ['Sam', 'Rosa', 'Bo', 'Cy', 'Di']);
    assert.equal(diJobs.json.canPass, false);

    const diPass = await call('POST', '/pass', {
      link: diHash,
      body: { to: 'Ed', linkHash: sha('depth-ed'), jobs: [{ do: 'notice' }] },
    });
    assert.equal(diPass.status, 403);
    assert.equal(diPass.json.why, 'This has been passed on enough times.');
  });

  await withHarness({}, async ({ rosaHash, call }) => {
    let firstId = null;
    for (let i = 1; i <= 20; i += 1) {
      const res = await call('POST', '/pass', {
        link: rosaHash,
        body: { to: `Guest${i}`, linkHash: sha(`guest-${i}`), jobs: [{ do: 'notice' }] },
      });
      assert.equal(res.status, 200);
      if (i === 1) firstId = res.json.id;
    }

    assert.equal((await call('GET', '/jobs', { link: rosaHash })).json.canPass, false);

    const tooMany = await call('POST', '/pass', {
      link: rosaHash,
      body: { to: 'Guest21', linkHash: sha('guest-21'), jobs: [{ do: 'notice' }] },
    });
    assert.equal(tooMany.status, 403);
    assert.equal(tooMany.json.why, 'This has been passed on enough times.');

    // Unpassing one frees a slot.
    assert.equal((await call('POST', '/unpass', { link: rosaHash, body: { id: firstId } })).status, 200);
    assert.equal((await call('GET', '/jobs', { link: rosaHash })).json.canPass, true);

    const replacement = await call('POST', '/pass', {
      link: rosaHash,
      body: { to: 'Guest21', linkHash: sha('guest-21'), jobs: [{ do: 'notice' }] },
    });
    assert.equal(replacement.status, 200);
  });
});

test('two or more CLI processes adding concurrently lose nothing and stale locks are taken over', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'counter-v3-cli-'));
  try {
    const names = ['gift-a', 'gift-b', 'gift-c', 'gift-d'];
    const results = await Promise.all(
      names.map((name) => {
        const payload = encodeURIComponent(
          JSON.stringify({
            to: `Person ${name}`,
            giver: 'Sam',
            linkHash: sha(name),
            site: name,
            jobs: BASE_JOBS,
          }),
        );
        return runCli(dir, ['add', name, payload]);
      }),
    );

    for (const r of results) {
      assert.equal(r.code, 0, `CLI failed: ${r.stderr}`);
      assert.deepEqual(JSON.parse(r.stdout), { ok: true });
    }

    const book = giftBook(dir);
    const saved = book.read();
    assert.deepEqual(Object.keys(saved).sort(), names);
    assert.equal(fs.existsSync(path.join(dir, 'gifts.json.lock')), false);

    // Stale lock directory older than 10 seconds is taken over cleanly.
    const lockDir = path.join(dir, 'gifts.json.lock');
    fs.mkdirSync(lockDir);
    const oldTime = new Date(Date.now() - 15_000);
    fs.utimesSync(lockDir, oldTime, oldTime);

    book.add('gift-stale', {
      to: 'Stale',
      giver: 'Sam',
      linkHash: sha('gift-stale'),
      site: 'gift-stale',
      jobs: BASE_JOBS,
    });
    assert.equal(Object.hasOwn(book.read(), 'gift-stale'), true);
    assert.equal(fs.existsSync(lockDir), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
