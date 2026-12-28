import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, it, it as test } from 'node:test';

import {
  fakeFly,
  flyDriver,
  parseGrants,
  parseInfo,
  parseNetworkPolicy,
  parseRetryAfterMs,
  parseSpendLimit,
  parseSpritesList,
} from './fly.mjs';
import { DEFAULT_POLICY, GIFT_SHARED_LABEL, give, list, takeBack } from './maker.mjs';

function makeWorld() {
  return fakeFly({
    sprites: [
      {
        name: 'sam-template',
        status: 'running',
        files: { 'agent.mjs': 'export default 1;' },
        services: ['counter'],
        automations: [
          { name: 'morning-chore', enabled: true },
          { name: 'paused-job', enabled: false },
        ],
        labels: ['giver'],
        networkPolicy: { rules: [{ domain: '*', action: 'allow' }] },
        checkpoints: ['v1'],
      },
      {
        name: 'sam-vault',
        status: 'running',
        services: ['private-vault'],
        labels: ['vault'],
      },
      {
        name: 'unrelated-sprite',
        status: 'running',
        services: ['other'],
        labels: ['other'],
      },
    ],
    grants: [
      {
        id: 'owner-vault',
        service: 'private-vault',
        sourceLabel: 'giver',
        targetLabel: 'vault',
      },
    ],
  });
}

function makeCliHarness({ initialSprites = [], initialGrants = [] } = {}) {
  const sprites = new Map();
  for (const s of initialSprites) {
    sprites.set(s.name, {
      id: s.id ?? `id-${s.name}`,
      name: s.name,
      organization: 'sam-org',
      status: s.status ?? 'suspended',
      url: s.url ?? `https://${s.name}.sprites.app`,
      labels: [...(s.labels ?? [])],
      policy: structuredClone(s.policy ?? DEFAULT_POLICY),
      amountCents: s.amountCents ?? 50,
    });
  }
  const grants = initialGrants.map((g) => structuredClone(g));
  const seen = [];
  let lastPolicyContent = null;

  async function run(cmd, args) {
    assert.equal(cmd, 'fly');
    assert.ok(Array.isArray(args));
    seen.push(args);

    if (args[1] === 'fork') {
      const name = args[args.indexOf('--name') + 1];
      sprites.set(name, {
        id: `id-${name}`,
        name,
        organization: 'sam-org',
        status: 'suspended',
        url: `https://${name}.sprites.app`,
        labels: ['giver'],
        policy: { rules: [{ domain: '*', action: 'allow' }] },
        amountCents: 0,
      });
      return { code: 0, stdout: '', stderr: '' };
    }

    if (args[1] === 'config' && args[2] === 'update') {
      const sprite = sprites.get(args[3]);
      if (!sprite) return { code: 1, stdout: '', stderr: `Sprite not found: ${args[3]}` };
      const labels = args.includes('--clear-labels') ? [] : [...sprite.labels];
      for (let i = 4; i < args.length; i += 1) {
        if (args[i] === '--label') {
          labels.push(args[i + 1]);
          i += 1;
        }
      }
      sprite.labels = labels;
      return { code: 0, stdout: '', stderr: '' };
    }

    if (args[1] === 'network-policy' && args[2] === 'set') {
      const sprite = sprites.get(args[3]);
      if (!sprite) return { code: 1, stdout: '', stderr: `Sprite not found: ${args[3]}` };
      const fileIdx = args.indexOf('--file');
      lastPolicyContent = JSON.parse(await readFile(args[fileIdx + 1], 'utf8'));
      sprite.policy = structuredClone(lastPolicyContent);
      return { code: 0, stdout: '', stderr: '' };
    }

    if (args[1] === 'network-policy' && args[2] === 'show') {
      const sprite = sprites.get(args[3]);
      if (!sprite) return { code: 1, stdout: '', stderr: `Sprite not found: ${args[3]}` };
      return { code: 0, stdout: JSON.stringify(sprite.policy), stderr: '' };
    }

    if (args[1] === 'spend-limit' && args[2] === 'set') {
      const sprite = sprites.get(args[3]);
      if (!sprite) return { code: 1, stdout: '', stderr: `Sprite not found: ${args[3]}` };
      sprite.amountCents = Math.round(Number(args[4]) * 100);
      return { code: 0, stdout: '', stderr: '' };
    }

    if (args[1] === 'spend-limit' && args[3] === '--json') {
      const sprite = sprites.get(args[2]);
      if (!sprite) return { code: 1, stdout: '', stderr: `Sprite not found: ${args[2]}` };
      return {
        code: 0,
        stdout: JSON.stringify({
          sprite: sprite.name,
          spend_limit: {
            amount_cents: sprite.amountCents,
            month_spend_cents: null,
            spend_estimated_at: null,
            reached: false,
            reached_at: null,
          },
        }),
        stderr: '',
      };
    }

    if (args[1] === 'grants' && args[2] === 'create') {
      grants.push({
        id: args[3],
        scope: 'org',
        type: 'service_grant',
        description: '',
        source: { labels_all: [args[args.indexOf('--source-label') + 1]] },
        target: { labels_all: [args[args.indexOf('--target-label') + 1]] },
        service_name: args[args.indexOf('--service') + 1],
        org_id: 'sam-org',
      });
      return { code: 0, stdout: '', stderr: '' };
    }

    if (args[1] === 'grants' && args[2] === 'delete') {
      const id = args[3];
      const service = args[args.indexOf('--service') + 1];
      const idx = grants.findIndex((g) => g.id === id && g.service_name === service);
      if (idx === -1) return { code: 1, stdout: '', stderr: `Grant not found: ${id}` };
      grants.splice(idx, 1);
      return { code: 0, stdout: '', stderr: '' };
    }

    if (args[1] === 'grants' && args[2] === 'list') {
      return { code: 0, stdout: JSON.stringify({ grants }), stderr: '' };
    }

    if (args[1] === 'list') {
      return {
        code: 0,
        stdout: JSON.stringify({
          sprites: [...sprites.values()].map((s) => ({
            id: s.id,
            name: s.name,
            organization: s.organization,
            status: s.status,
            url: s.url,
            labels: [...s.labels],
          })),
        }),
        stderr: '',
      };
    }

    if (args[1] === 'info') {
      const sprite = sprites.get(args[2]);
      if (!sprite) return { code: 1, stdout: '', stderr: `Sprite not found: ${args[2]}` };
      return {
        code: 0,
        stdout: JSON.stringify({
          id: sprite.id,
          name: sprite.name,
          organization: sprite.organization,
          status: sprite.status,
          url: sprite.url,
          labels: [...sprite.labels],
          connectors: [],
          spend_limit: {
            amount_cents: sprite.amountCents,
            month_spend_cents: null,
            spend_estimated_at: null,
            reached: false,
            reached_at: null,
          },
        }),
        stderr: '',
      };
    }

    if (args[1] === 'destroy') {
      sprites.delete(args[2]);
      return { code: 0, stdout: '', stderr: '' };
    }

    return { code: 0, stdout: '', stderr: '' };
  }

  return {
    run,
    seen,
    sprites,
    grants,
    getLastPolicyContent: () => lastPolicyContent,
  };
}

describe('give() step ordering and happy path', () => {
  it('runs all steps in the exact required order and returns {name, url, ready: true}', async () => {
    const fly = makeWorld();
    const res = await give({
      fly,
      template: 'sam-template',
      checkpoint: 'v1',
      name: 'alice-copy',
      id: 'alice',
    });

    assert.deepEqual(res, {
      name: 'alice-copy',
      url: 'https://alice-copy.sprites.test',
      ready: true,
    });

    assert.deepEqual(
      fly.calls.map((c) => c.step),
      [
        'fork',
        'relabel',
        'createGrant',
        'networkPolicy',
        'spendLimit',
        'info',
        'getNetworkPolicy',
        'getSpendLimit',
        'listGrants',
      ],
    );

    const snap = fly.snapshot();
    assert.deepEqual(snap.sprites['alice-copy'].labels, [GIFT_SHARED_LABEL, 'gift-alice']);
    assert.equal(snap.sprites['alice-copy'].status, 'stopped');
    assert.deepEqual(snap.sprites['alice-copy'].networkPolicy, DEFAULT_POLICY);
    assert.equal(snap.sprites['alice-copy'].spendLimit, 0.5);
    assert.deepEqual(snap.sprites['alice-copy'].automations, [
      { name: 'morning-chore', enabled: true },
    ]);
  });

  it('flyDriver issues only the exact documented CLI argument arrays in order', async () => {
    const harness = makeCliHarness();
    const fly = flyDriver({ sleep: async () => {}, run: harness.run });

    const out = await give({
      fly,
      template: 'sam-template',
      checkpoint: 'v1',
      name: 'cli-copy',
      id: 'cli1',
    });
    assert.deepEqual(out, {
      name: 'cli-copy',
      url: 'https://cli-copy.sprites.app',
      ready: true,
    });
    assert.deepEqual(harness.getLastPolicyContent(), { rules: [{ domain: '*', action: 'deny' }] });

    assert.deepEqual(harness.seen[0], [
      'sprites',
      'fork',
      'sam-template',
      '--checkpoint',
      'v1',
      '--name',
      'cli-copy',
    ]);
    assert.deepEqual(harness.seen[1], [
      'sprites',
      'config',
      'update',
      'cli-copy',
      '--clear-labels',
      '--label',
      'gift',
      '--label',
      'gift-cli1',
    ]);
    assert.deepEqual(harness.seen[4].slice(0, 5), [
      'sprites',
      'network-policy',
      'set',
      'cli-copy',
      '--yes',
    ]);
    assert.equal(harness.seen[4][5], '--file');
    assert.deepEqual(harness.seen[3], ['sprites', 'spend-limit', 'set', 'cli-copy', '0.50']);
    assert.deepEqual(harness.seen[2], [
      'sprites',
      'grants',
      'create',
      'cli1',
      '--service',
      'counter',
      '--source-label',
      'gift-cli1',
      '--target-label',
      'giver',
    ]);
    assert.deepEqual(harness.seen[5], ['sprites', 'info', 'cli-copy', '--json']);
    assert.deepEqual(harness.seen[6], ['sprites', 'network-policy', 'show', 'cli-copy', '--json']);
    assert.deepEqual(harness.seen[7], ['sprites', 'spend-limit', 'cli-copy', '--json']);
    assert.deepEqual(harness.seen[8], ['sprites', 'grants', 'list', '--json']);

    harness.seen.length = 0;
    const taken = await takeBack({ fly, id: 'cli1' });
    assert.equal(taken.id, 'cli1');
    assert.equal(taken.name, 'cli-copy');
    assert.ok(typeof taken.ms === 'number' && taken.ms >= 0);
    assert.deepEqual(harness.seen, [
      ['sprites', 'grants', 'delete', 'cli1', '--service', 'counter', '--yes'],
      ['sprites', 'config', 'update', 'cli-copy', '--clear-labels'],
      ['sprites', 'grants', 'list', '--json'],
      ['sprites', 'info', 'cli-copy', '--json'],
    ]);
    assert.deepEqual(harness.sprites.get('cli-copy').labels, []);
  });
});

describe('takeBack() after maker restart with a fresh driver object', () => {
  it('finds the sprite via fly sprites list --json and removes grant and both labels', async () => {
    const harness = makeCliHarness({
      initialSprites: [
        {
          name: 'other-gift',
          labels: ['gift', 'gift-other'],
        },
      ],
    });

    const firstDriver = flyDriver({ sleep: async () => {}, run: harness.run });
    await give({
      fly: firstDriver,
      template: 'sam-template',
      checkpoint: 'v1',
      name: 'restarted-copy',
      id: 'restarted',
    });

    harness.seen.length = 0;
    // Simulate a process restart: brand-new driver object with no in-memory name map
    const freshDriver = flyDriver({ sleep: async () => {}, run: harness.run });
    const res = await takeBack({ fly: freshDriver, id: 'restarted' });

    assert.equal(res.id, 'restarted');
    assert.equal(res.name, 'restarted-copy');
    assert.ok(typeof res.ms === 'number' && res.ms >= 0);

    assert.deepEqual(harness.seen, [
      ['sprites', 'grants', 'delete', 'restarted', '--service', 'counter', '--yes'],
      ['sprites', 'list', '--json'],
      ['sprites', 'config', 'update', 'restarted-copy', '--clear-labels'],
      ['sprites', 'grants', 'list', '--json'],
      ['sprites', 'info', 'restarted-copy', '--json'],
    ]);

    assert.deepEqual(harness.sprites.get('restarted-copy').labels, []);
    assert.deepEqual(harness.sprites.get('other-gift').labels, ['gift', 'gift-other']);
    assert.equal(harness.grants.length, 0);
  });
});

describe('give() failure at each step rolls back cleanly and touches nothing else', () => {
  const steps = [
    { step: 'fork', expectDestroy: false, expectDeleteGrant: false },
    { step: 'relabel', expectDestroy: true, expectDeleteGrant: true },
    { step: 'networkPolicy', expectDestroy: true, expectDeleteGrant: true },
    { step: 'spendLimit', expectDestroy: true, expectDeleteGrant: true },
    // An unclear failure can still have made the grant on Fly, so it is cleaned up too.
    { step: 'createGrant', expectDestroy: true, expectDeleteGrant: true },
    { step: 'info', expectDestroy: true, expectDeleteGrant: true },
    { step: 'getNetworkPolicy', expectDestroy: true, expectDeleteGrant: true },
    { step: 'getSpendLimit', expectDestroy: true, expectDeleteGrant: true },
    { step: 'listGrants', expectDestroy: true, expectDeleteGrant: true },
  ];

  for (const { step, expectDestroy, expectDeleteGrant } of steps) {
    it(`rolls back on failure at ${step}`, async () => {
      const fly = makeWorld();
      const before = fly.snapshot();
      fly.failAt(step);

      await assert.rejects(
        () =>
          give({
            fly,
            template: 'sam-template',
            checkpoint: 'v1',
            name: 'doomed-copy',
            id: 'doomed',
          }),
        new RegExp(`Simulated failure at ${step}`),
      );

      assert.deepEqual(fly.snapshot(), before);

      const destroyed = fly.calls.filter((c) => c.step === 'destroy').map((c) => c.args.name);
      const deletedGrants = fly.calls.filter((c) => c.step === 'deleteGrant').map((c) => c.args.id);
      assert.deepEqual(destroyed, expectDestroy ? ['doomed-copy'] : []);
      assert.deepEqual(deletedGrants, expectDeleteGrant ? ['doomed'] : []);
    });
  }
});

describe('give() read-back disagreements roll back', () => {
  const cases = [
    {
      label: 'extra inherited label in info',
      step: 'info',
      tamper: (res) => ({ ...res, labels: ['gift', 'gift-bad', 'giver'] }),
      err: /label mismatch/i,
    },
    {
      label: 'missing shared gift label in info',
      step: 'info',
      tamper: (res) => ({ ...res, labels: ['gift-bad'] }),
      err: /label mismatch/i,
    },
    {
      label: 'missing per-gift label in info',
      step: 'info',
      tamper: (res) => ({ ...res, labels: ['gift'] }),
      err: /label mismatch/i,
    },
    {
      label: 'missing all labels in info',
      step: 'info',
      tamper: (res) => ({ ...res, labels: [] }),
      err: /label mismatch/i,
    },
    {
      label: 'wrong network policy',
      step: 'getNetworkPolicy',
      tamper: () => ({ rules: [{ domain: '*', action: 'allow' }] }),
      err: /network policy mismatch/i,
    },
    {
      label: 'wrong spend limit',
      step: 'getSpendLimit',
      tamper: () => ({ limit: 5.0 }),
      err: /spend limit mismatch/i,
    },
    {
      label: 'missing grant in listGrants',
      step: 'listGrants',
      tamper: (grants) => grants.filter((g) => g.id !== 'bad'),
      err: /grant mismatch/i,
    },
    {
      label: 'unexpected extra grant for gift label',
      step: 'listGrants',
      tamper: (grants) => [
        ...grants,
        {
          id: 'sneaky',
          service: 'private-vault',
          sourceLabels: ['gift-bad'],
          targetLabels: ['vault'],
        },
      ],
      err: /grant mismatch/i,
    },
    {
      label: 'grant with extra source label in labels_all',
      step: 'listGrants',
      tamper: (grants) =>
        grants.map((g) =>
          g.id === 'bad' ? { ...g, sourceLabels: ['gift-bad', 'extra'] } : g,
        ),
      err: /grant mismatch/i,
    },
  ];

  for (const tc of cases) {
    it(`destroys copy and removes grant on ${tc.label}`, async () => {
      const fly = makeWorld();
      const before = fly.snapshot();
      fly.tamper(tc.step, tc.tamper);

      await assert.rejects(
        () =>
          give({
            fly,
            template: 'sam-template',
            checkpoint: 'v1',
            name: 'bad-copy',
            id: 'bad',
          }),
        tc.err,
      );

      assert.deepEqual(fly.snapshot(), before);
      assert.ok(fly.calls.some((c) => c.step === 'deleteGrant' && c.args.id === 'bad'));
      assert.ok(fly.calls.some((c) => c.step === 'destroy' && c.args.name === 'bad-copy'));
    });
  }

  it('fails and rolls back when policy read-back drops methods', async () => {
    const fly = makeWorld();
    const before = fly.snapshot();
    const policy = {
      rules: [
        { action: 'allow', domain: 'api.github.com', methods: ['GET'] },
        { action: 'deny', domain: '*' },
      ],
    };
    fly.tamper('getNetworkPolicy', () => ({
      rules: [
        { action: 'allow', domain: 'api.github.com' },
        { action: 'deny', domain: '*' },
      ],
    }));

    await assert.rejects(
      () =>
        give({
          fly,
          template: 'sam-template',
          checkpoint: 'v1',
          name: 'dropped-methods-copy',
          id: 'nomethods',
          policy,
        }),
      /network policy mismatch/i,
    );

    assert.deepEqual(fly.snapshot(), before);
    assert.ok(fly.calls.some((c) => c.step === 'deleteGrant' && c.args.id === 'nomethods'));
    assert.ok(fly.calls.some((c) => c.step === 'destroy' && c.args.name === 'dropped-methods-copy'));
  });

  it('fails and rolls back when policy read-back drops or alters paths, include, or address', async () => {
    const ruleVariants = [
      {
        name: 'dropped paths',
        policy: {
          rules: [
            { action: 'allow', domain: 'api.github.com', methods: ['GET'], paths: ['/repos/*'] },
            { action: 'deny', domain: '*' },
          ],
        },
        readBack: {
          rules: [
            { action: 'allow', domain: 'api.github.com', methods: ['GET'] },
            { action: 'deny', domain: '*' },
          ],
        },
      },
      {
        name: 'altered include',
        policy: {
          rules: [{ include: 'defaults' }, { action: 'deny', domain: '*' }],
        },
        readBack: {
          rules: [{ include: 'other' }, { action: 'deny', domain: '*' }],
        },
      },
      {
        name: 'altered address',
        policy: {
          rules: [
            { action: 'allow', address: '10.0.0.1/32' },
            { action: 'deny', domain: '*' },
          ],
        },
        readBack: {
          rules: [
            { action: 'allow', address: '10.0.0.0/8' },
            { action: 'deny', domain: '*' },
          ],
        },
      },
    ];

    for (const variant of ruleVariants) {
      const fly = makeWorld();
      const before = fly.snapshot();
      fly.tamper('getNetworkPolicy', () => variant.readBack);

      await assert.rejects(
        () =>
          give({
            fly,
            template: 'sam-template',
            checkpoint: 'v1',
            name: 'policy-check-copy',
            id: 'polchk',
            policy: variant.policy,
          }),
        /network policy mismatch/i,
        variant.name,
      );

      assert.deepEqual(fly.snapshot(), before, variant.name);
    }
  });
});

describe('name already taken and unclear fork failure', () => {
  it('fails without destroying or modifying the existing sprite on ALREADY_EXISTS', async () => {
    const fly = makeWorld();
    const before = fly.snapshot();

    await assert.rejects(
      () =>
        give({
          fly,
          template: 'sam-template',
          checkpoint: 'v1',
          name: 'unrelated-sprite',
          id: 'collide',
        }),
      (err) => err.code === 'ALREADY_EXISTS' && !/may exist/i.test(err.message),
    );

    assert.deepEqual(fly.snapshot(), before);
    assert.equal(fly.calls.some((c) => c.step === 'destroy'), false);
    assert.equal(fly.calls.some((c) => c.step === 'deleteGrant'), false);
  });

  it('warns that a copy named X may exist and does not destroy it on a fork timeout', async () => {
    const fly = makeWorld();
    const before = fly.snapshot();
    fly.failAt('fork', new Error('request timed out'));

    await assert.rejects(
      () =>
        give({
          fly,
          template: 'sam-template',
          checkpoint: 'v1',
          name: 'maybe-copy',
          id: 'maybe1',
        }),
      (err) =>
        /a copy named maybe-copy may exist/i.test(err.message) &&
        /request timed out/i.test(err.message),
    );

    assert.deepEqual(fly.snapshot(), before);
    assert.equal(fly.calls.some((c) => c.step === 'destroy'), false);
    assert.equal(fly.calls.some((c) => c.step === 'deleteGrant'), false);
  });

  it('warns via flyDriver when fork times out and never invokes destroy', async () => {
    const seen = [];
    const fly = flyDriver({
      sleep: async () => {},
      run: async (_cmd, args) => {
        seen.push(args);
        return { code: 1, stdout: '', stderr: 'Error: Post https://api.sprites.dev: context deadline exceeded' };
      },
    });

    await assert.rejects(
      () =>
        give({
          fly,
          template: 'sam-template',
          checkpoint: 'v1',
          name: 'ghost-copy',
          id: 'ghost1',
        }),
      (err) =>
        err.code === 'TIMEOUT' && /a copy named ghost-copy may exist/i.test(err.message),
    );

    assert.deepEqual(seen, [
      ['sprites', 'fork', 'sam-template', '--checkpoint', 'v1', '--name', 'ghost-copy'],
    ]);
  });
});

describe('rate limit reply with one wait and retry', () => {
  it('waits once for the reported duration and succeeds on retry', async () => {
    const waits = [];
    let attempts = 0;

    const fly = flyDriver({
      sleep: async (ms) => {
        waits.push(ms);
      },
      run: async (_cmd, args) => {
        attempts += 1;
        if (attempts === 1) {
          return {
            code: 1,
            stdout: '',
            stderr: 'Error: Rate limited. Please retry after 2s.',
          };
        }
        assert.deepEqual(args, ['sprites', 'info', 'demo', '--json']);
        return {
          code: 0,
          stdout: JSON.stringify({
            id: 'da2a51d9-b817-4e67-ab23-a887bd14e5e9',
            name: 'demo',
            organization: 'sam-org',
            status: 'suspended',
            url: 'https://demo.sprites.app',
            labels: ['hmd-copy'],
          }),
          stderr: '',
        };
      },
    });

    const info = await fly.info('demo');
    assert.equal(attempts, 2);
    assert.deepEqual(waits, [2000]);
    assert.deepEqual(info.labels, ['hmd-copy']);
    assert.equal(info.status, 'suspended');
    assert.equal(info.url, 'https://demo.sprites.app');
  });

  it('retries only once and throws if the retry is also rate limited', async () => {
    const waits = [];
    let attempts = 0;

    const fly = flyDriver({
      sleep: async (ms) => {
        waits.push(ms);
      },
      run: async () => {
        attempts += 1;
        return {
          code: 1,
          stdout: '',
          stderr: 'Rate limited: wait 500ms before retrying',
        };
      },
    });

    await assert.rejects(
      () => fly.listGrants(),
      (err) => err.code === 'RATE_LIMITED',
    );
    assert.equal(attempts, 2);
    assert.deepEqual(waits, [500]);
  });

  it('parses real Fly JSON shapes and rejects unknown or guessed shapes', () => {
    assert.equal(parseRetryAfterMs('Rate limited, retry in 1.5 seconds'), 1500);
    assert.equal(parseRetryAfterMs('Rate limited (wait 1m30s)'), 90_000);
    assert.equal(parseRetryAfterMs('Rate limited: 250ms'), 250);

    // Real shapes succeed
    const info = parseInfo(
      JSON.stringify({
        id: 'da2a51d9-b817-4e67-ab23-a887bd14e5e9',
        name: 'hmd-copy',
        status: 'suspended',
        url: 'https://hmd-copy-ab12c.sprites.app',
        labels: ['gift', 'gift-a'],
      }),
    );
    assert.deepEqual(info.labels, ['gift', 'gift-a']);
    assert.equal(info.status, 'suspended');

    const listed = parseSpritesList(
      JSON.stringify({
        sprites: [
          {
            id: 'da2a51d9-b817-4e67-ab23-a887bd14e5e9',
            name: 'hmd-copy',
            status: 'suspended',
            url: 'https://hmd-copy-ab12c.sprites.app',
            labels: ['hmd-copy'],
          },
        ],
      }),
    );
    assert.equal(listed.length, 1);
    assert.equal(listed[0].name, 'hmd-copy');
    assert.deepEqual(listed[0].labels, ['hmd-copy']);

    const policy = parseNetworkPolicy(
      JSON.stringify({
        rules: [
          { action: 'allow', domain: 'api.github.com', methods: ['GET'] },
          { action: 'deny', domain: '*' },
        ],
      }),
    );
    assert.deepEqual(policy.rules, [
      { action: 'allow', domain: 'api.github.com', methods: ['GET'] },
      { action: 'deny', domain: '*' },
    ]);

    const limit = parseSpendLimit(
      JSON.stringify({
        sprite: 'hmd-copy',
        spend_limit: {
          amount_cents: 50,
          month_spend_cents: null,
          spend_estimated_at: null,
          reached: false,
          reached_at: null,
        },
      }),
    );
    assert.equal(limit.limit, 0.5);
    assert.equal(limit.amountCents, 50);

    const grants = parseGrants(
      JSON.stringify({
        grants: [
          {
            id: 'hmd-lend',
            scope: 'org',
            type: 'service_grant',
            source: { labels_all: ['hmd-copy'] },
            target: { labels_all: ['hmd-giver'] },
            service_name: 'counter',
          },
        ],
      }),
    );
    assert.deepEqual(
      grants.map(({ id, service, sourceLabels, targetLabels }) => ({
        id,
        service,
        sourceLabels,
        targetLabels,
      })),
      [
        {
          id: 'hmd-lend',
          service: 'counter',
          sourceLabels: ['hmd-copy'],
          targetLabels: ['hmd-giver'],
        },
      ],
    );
    assert.deepEqual(parseGrants('{"grants":[]}'), []);

    // Unknown or guessed shapes MUST throw
    assert.throws(() => parseInfo('Labels: hmd-copy\nStatus: suspended\n'));
    assert.throws(() =>
      parseInfo(
        JSON.stringify({ sprite: { name: 'a', status: 'suspended', url: null, labels: [] } }),
      ),
    );
    assert.throws(() =>
      parseInfo(JSON.stringify({ name: 'a', status: 'suspended', url: null, labels: 'a,b' })),
    );

    assert.throws(() => parseSpritesList('[]'));
    assert.throws(() => parseSpritesList('{"sprites":null}'));

    assert.throws(() =>
      parseNetworkPolicy('{"policy":{"Rules":[{"Domain":"*","Action":"DENY"}]}}'),
    );
    assert.throws(() => parseNetworkPolicy('[{"domain":"*","action":"deny"}]'));
    assert.throws(() =>
      parseNetworkPolicy('{"rules":[{"action":"allow","domain":"x","methods":"GET"}]}'),
    );

    assert.throws(() => parseSpendLimit('{"limit":0.5}'));
    assert.throws(() => parseSpendLimit('{"limit_cents":50}'));
    assert.throws(() => parseSpendLimit('{"data":{"amount":"$0.50"}}'));
    assert.throws(() => parseSpendLimit('{"spend_limit":null}'));
    assert.throws(() => parseSpendLimit('{"spend_limit":{"amount_cents":null}}'));
    assert.throws(() => parseSpendLimit('0.50'));

    assert.throws(() => parseGrants('null'));
    assert.throws(() => parseGrants('[]'));
    assert.throws(() => parseGrants('{"grants":null}'));
    assert.throws(() =>
      parseGrants(
        JSON.stringify({
          grants: [
            { id: 'x', service: 'counter', source_label: 'a', target_label: 'b' },
          ],
        }),
      ),
    );
    assert.throws(() =>
      parseGrants(
        JSON.stringify({
          grants: [
            {
              id: 'x',
              service_name: 'counter',
              source: { labels: ['a'] },
              target: { labels_all: ['b'] },
            },
          ],
        }),
      ),
    );
  });
});

describe('bad names and ids', () => {
  const badValues = [
    '-leading-dash',
    '--yes',
    'has space',
    ' leading',
    'trailing ',
    'a;rm -rf /',
    'a|cat',
    'a&b',
    '$(whoami)',
    '`id`',
    'a>out',
    'a<in',
    "a'b",
    'a"b',
    'a\\b',
    'a*b',
    'a/b',
    'a\nb',
    '',
  ];

  it('rejects bad names before calling fly', async () => {
    for (const bad of badValues) {
      const fly = makeWorld();
      await assert.rejects(
        () =>
          give({
            fly,
            template: 'sam-template',
            checkpoint: 'v1',
            name: bad,
            id: 'ok1',
          }),
        TypeError,
      );
      assert.equal(fly.calls.length, 0);
    }
  });

  it('rejects bad ids in give and takeBack before calling fly', async () => {
    for (const bad of badValues) {
      const fly = makeWorld();
      await assert.rejects(
        () =>
          give({
            fly,
            template: 'sam-template',
            checkpoint: 'v1',
            name: 'ok-copy',
            id: bad,
          }),
        TypeError,
      );
      await assert.rejects(() => takeBack({ fly, id: bad }), TypeError);
      assert.equal(fly.calls.length, 0);
    }
  });

  it('rejects bad templates and checkpoints', async () => {
    const fly = makeWorld();
    await assert.rejects(
      () => give({ fly, template: '-tpl', checkpoint: 'v1', name: 'ok1', id: 'ok1' }),
      TypeError,
    );
    await assert.rejects(
      () => give({ fly, template: 'sam-template', checkpoint: '--v1', name: 'ok1', id: 'ok1' }),
      TypeError,
    );
    await assert.rejects(
      () => give({ fly, template: 'sam-template', checkpoint: 'v1;id', name: 'ok1', id: 'ok1' }),
      TypeError,
    );
    assert.equal(fly.calls.length, 0);
  });
});

describe('two gifts at once staying separate', () => {
  it('keeps concurrent gifts isolated and revoking one leaves the other working', async () => {
    const fly = makeWorld();
    const [g1, g2] = await Promise.all([
      give({ fly, template: 'sam-template', checkpoint: 'v1', name: 'copy-a', id: 'a' }),
      give({ fly, template: 'sam-template', checkpoint: 'v1', name: 'copy-b', id: 'b' }),
    ]);

    assert.equal(g1.ready, true);
    assert.equal(g2.ready, true);

    fly.wake('copy-a');
    fly.wake('copy-b');
    assert.equal(fly.canReach('copy-a', 'counter'), true);
    assert.equal(fly.canReach('copy-b', 'counter'), true);
    assert.equal(fly.canReach('copy-a', 'private-vault'), false);
    assert.equal(fly.canReach('copy-b', 'private-vault'), false);

    const active = await list({ fly });
    assert.deepEqual(
      active.map((g) => ({ id: g.id, name: g.name, label: g.label })),
      [
        { id: 'a', name: 'copy-a', label: 'gift-a' },
        { id: 'b', name: 'copy-b', label: 'gift-b' },
      ],
    );

    await takeBack({ fly, id: 'a' });

    assert.equal(fly.canReach('copy-a', 'counter'), false);
    assert.equal(fly.canReach('copy-b', 'counter'), true);
    assert.deepEqual((await fly.info('copy-a')).labels, []);
    assert.deepEqual((await fly.info('copy-b')).labels, ['gift', 'gift-b']);

    const remaining = await list({ fly });
    assert.deepEqual(
      remaining.map((g) => g.id),
      ['b'],
    );
  });
});

describe('takeBack() order and idempotency', () => {
  it('removes grant, then both labels, then reads back, reports ms, and is safe to call twice', async () => {
    const fly = makeWorld();
    await give({
      fly,
      template: 'sam-template',
      checkpoint: 'v1',
      name: 'bob-copy',
      id: 'bob',
    });
    fly.wake('bob-copy');
    assert.equal(fly.canReach('bob-copy', 'counter'), true);

    fly.calls.length = 0;
    const first = await takeBack({ fly, id: 'bob' });
    assert.equal(first.id, 'bob');
    assert.equal(first.name, 'bob-copy');
    assert.ok(typeof first.ms === 'number' && Number.isFinite(first.ms) && first.ms >= 0);
    assert.deepEqual(
      fly.calls.map((c) => c.step),
      ['deleteGrant', 'clearLabels', 'listGrants', 'info'],
    );
    assert.equal(fly.canReach('bob-copy', 'counter'), false);
    assert.deepEqual((await fly.info('bob-copy')).labels, []);

    const second = await takeBack({ fly, id: 'bob' });
    assert.equal(second.id, 'bob');
    assert.ok(typeof second.ms === 'number' && Number.isFinite(second.ms) && second.ms >= 0);
    assert.equal(fly.canReach('bob-copy', 'counter'), false);
  });

  it('fails read-back if the shared gift label remains on the sprite', async () => {
    const fly = makeWorld();
    await give({
      fly,
      template: 'sam-template',
      checkpoint: 'v1',
      name: 'sticky-copy',
      id: 'sticky',
    });
    fly.tamper('info', (res) => ({ ...res, labels: ['gift'] }));

    await assert.rejects(
      () => takeBack({ fly, id: 'sticky' }),
      /label gift is still on sticky-copy/i,
    );
  });
});

describe('relabel security control in fakeFly', () => {
  it('skipping relabel lets the forked copy reach the giver private service once woken', async () => {
    const fly = makeWorld();

    await fly.fork({ src: 'sam-template', checkpoint: 'v1', name: 'unrelabeled-copy' });
    const forkedInfo = await fly.info('unrelabeled-copy');
    assert.equal(forkedInfo.status, 'stopped');
    assert.deepEqual(forkedInfo.labels, ['giver']);
    assert.equal(fly.canReach('unrelabeled-copy', 'private-vault'), false);

    fly.wake('unrelabeled-copy');
    assert.equal(fly.canReach('unrelabeled-copy', 'private-vault'), true);

    await give({
      fly,
      template: 'sam-template',
      checkpoint: 'v1',
      name: 'safe-copy',
      id: 'safe1',
    });
    fly.wake('safe-copy');
    assert.equal(fly.canReach('safe-copy', 'private-vault'), false);
    assert.equal(fly.canReach('safe-copy', 'counter'), true);
  });
});

test('take-back removes the labels even when deleting the grant fails', async () => {
  const fly = fakeFly({ sprites: [{ name: 'tpl', services: [] }, { name: 'home', labels: ['giver'], services: ['counter'] }] });
  await give({ fly, template: 'tpl', checkpoint: 'v1', name: 'g1', id: 'one' });
  fly.wake('g1');
  assert.equal(fly.canReach('g1', 'counter'), true);
  fly.failAt('deleteGrant', new Error('network'));
  await assert.rejects(takeBack({ fly, id: 'one' }), /network/);
  assert.equal(fly.canReach('g1', 'counter'), false);
});
test('an unclear grant failure leaves no copy behind and tries to remove the grant', async () => {
  const fly = fakeFly({ sprites: [{ name: 'tpl', services: [] }] });
  fly.failAt('createGrant', new Error('timed out'));
  await assert.rejects(give({ fly, template: 'tpl', checkpoint: 'v1', name: 'g1', id: 'one' }), /timed out/);
  assert.ok(fly.calls.some((c) => c.step === 'deleteGrant'));
  assert.equal(fly.snapshot().sprites.g1, undefined);
});

test('a Sprite with no labels, which Fly prints without the field, reads back as having none', () => {
  assert.deepEqual(parseInfo('{"name":"g","status":"running","url":null}').labels, []);
  assert.throws(() => parseInfo('{"name":"g","status":"running","url":null,"labels":"gift"}'));
});

describe('a public page in the grant list', () => {
  it('is kept but never mistaken for access to the counter', () => {
    const [g] = parseGrants('{"grants":[{"id":"url-public-abc","source":{"any":true}}]}');
    assert.deepEqual([g.id, g.sourceLabels, g.targetLabels], ['url-public-abc', [], []]);
    assert.throws(() => parseGrants('{"grants":[{"id":"other","source":{"any":true}}]}'));
  });
});
