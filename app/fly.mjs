import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/;
const CHECKPOINT_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$/;

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function isStringArray(v, { nonEmpty = false } = {}) {
  return (
    Array.isArray(v) &&
    v.every((item) => typeof item === 'string' && (!nonEmpty || item.length > 0))
  );
}

export function assertSafeName(value, field = 'name', maxLen = 63) {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > maxLen ||
    !NAME_RE.test(value)
  ) {
    throw new TypeError(
      `Invalid ${field}: must start with alphanumeric and contain only letters, digits, '-' or '_'`,
    );
  }
  return value;
}

export function assertSafeCheckpoint(value) {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 63 ||
    value.includes('..') ||
    !CHECKPOINT_RE.test(value)
  ) {
    throw new TypeError(
      `Invalid checkpoint: must start with alphanumeric and contain only letters, digits, '.', '-' or '_'`,
    );
  }
  return value;
}

export function assertSafeSpendLimit(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new TypeError('Invalid spendLimit: must be a positive finite number');
  }
  return value;
}

export function parseRetryAfterMs(text) {
  const s = String(text ?? '');
  const minSec = s.match(/(\d+)\s*m(?:in(?:ute)?s?)?\s*(\d+)\s*s/i);
  if (minSec) return (Number(minSec[1]) * 60 + Number(minSec[2])) * 1000;
  const ms = s.match(/(\d+(?:\.\d+)?)\s*(?:ms|milliseconds?)\b/i);
  if (ms) return Math.ceil(Number(ms[1]));
  const sec = s.match(/(\d+(?:\.\d+)?)\s*(?:s|secs?|seconds?)\b/i);
  if (sec) return Math.ceil(Number(sec[1]) * 1000);
  const min = s.match(/(\d+(?:\.\d+)?)\s*(?:m|mins?|minutes?)\b/i);
  if (min) return Math.ceil(Number(min[1]) * 60_000);
  return 1000;
}

function parseSpriteRecord(obj, context) {
  // Fly leaves "labels" out completely when a Sprite has none.
  if (isPlainObject(obj) && obj.labels === undefined) obj = { ...obj, labels: [] };
  if (
    !isPlainObject(obj) ||
    typeof obj.name !== 'string' ||
    obj.name.length === 0 ||
    !isStringArray(obj.labels) ||
    typeof obj.status !== 'string' ||
    obj.status.length === 0 ||
    (obj.url !== null && typeof obj.url !== 'string')
  ) {
    throw new Error(`Unexpected ${context} JSON`);
  }
  return {
    name: obj.name,
    labels: [...obj.labels],
    status: obj.status,
    url: obj.url,
    raw: obj,
  };
}

export function parseInfo(raw) {
  const text = String(raw ?? '').trim();
  if (!text) throw new Error('Empty info output');
  const parsed = JSON.parse(text);
  return parseSpriteRecord(parsed, 'info');
}

export function parseSpritesList(raw) {
  const text = String(raw ?? '').trim();
  if (!text) throw new Error('Empty sprites list output');
  const parsed = JSON.parse(text);
  if (!isPlainObject(parsed) || !Array.isArray(parsed.sprites)) {
    throw new Error('Unexpected sprites list JSON');
  }
  return parsed.sprites.map((entry) => parseSpriteRecord(entry, 'sprites list entry'));
}

export function parseNetworkPolicy(raw) {
  const text = String(raw ?? '').trim();
  if (!text) throw new Error('Empty network policy output');
  const parsed = JSON.parse(text);
  if (!isPlainObject(parsed) || !Array.isArray(parsed.rules)) {
    throw new Error('Unexpected network policy JSON');
  }
  const rules = parsed.rules.map((r) => {
    if (!isPlainObject(r) || Object.keys(r).length === 0) {
      throw new Error('Unexpected rule in network policy JSON');
    }
    const hasCoreField =
      'action' in r || 'domain' in r || 'address' in r || 'include' in r;
    if (!hasCoreField) {
      throw new Error('Unexpected rule in network policy JSON');
    }
    if ('action' in r && (typeof r.action !== 'string' || r.action.length === 0)) {
      throw new Error('Unexpected rule action in network policy JSON');
    }
    if ('domain' in r && (typeof r.domain !== 'string' || r.domain.length === 0)) {
      throw new Error('Unexpected rule domain in network policy JSON');
    }
    if ('address' in r && (typeof r.address !== 'string' || r.address.length === 0)) {
      throw new Error('Unexpected rule address in network policy JSON');
    }
    if ('include' in r && (typeof r.include !== 'string' || r.include.length === 0)) {
      throw new Error('Unexpected rule include in network policy JSON');
    }
    if ('methods' in r && !isStringArray(r.methods, { nonEmpty: true })) {
      throw new Error('Unexpected rule methods in network policy JSON');
    }
    if ('paths' in r && !isStringArray(r.paths, { nonEmpty: true })) {
      throw new Error('Unexpected rule paths in network policy JSON');
    }
    return structuredClone(r);
  });
  return { rules, raw: parsed };
}

export function parseSpendLimit(raw) {
  const text = String(raw ?? '').trim();
  if (!text) throw new Error('Empty spend limit output');
  const parsed = JSON.parse(text);
  if (!isPlainObject(parsed) || !isPlainObject(parsed.spend_limit)) {
    throw new Error('Unexpected spend limit JSON');
  }
  const cents = parsed.spend_limit.amount_cents;
  if (typeof cents !== 'number' || !Number.isFinite(cents) || cents < 0) {
    throw new Error(
      'Unexpected spend limit JSON: spend_limit.amount_cents must be a non-negative number',
    );
  }
  return {
    limit: cents / 100,
    amountCents: cents,
    raw: parsed,
  };
}

export function parseGrants(raw) {
  const text = String(raw ?? '').trim();
  if (!text) throw new Error('Empty grants list output');
  const parsed = JSON.parse(text);
  if (!isPlainObject(parsed) || !Array.isArray(parsed.grants)) {
    throw new Error('Unexpected grants list JSON');
  }
  return parsed.grants.map((g) => {
    // Fly lists "this page is public" as a grant too. It opens a page, not a counter, so it only needs to be kept in the list.
    if (isPlainObject(g) && typeof g.id === 'string' && g.id.startsWith('url-public-')) {
      return { id: g.id, service: String(g.service_name ?? ''), sourceLabels: [], targetLabels: [], raw: g };
    }
    if (
      !isPlainObject(g) ||
      typeof g.id !== 'string' ||
      g.id.length === 0 ||
      typeof g.service_name !== 'string' ||
      g.service_name.length === 0 ||
      !isPlainObject(g.source) ||
      !isStringArray(g.source.labels_all, { nonEmpty: true }) ||
      !isPlainObject(g.target) ||
      !isStringArray(g.target.labels_all, { nonEmpty: true })
    ) {
      throw new Error('Unexpected grant entry in grants list JSON');
    }
    return {
      id: g.id,
      service: g.service_name,
      sourceLabels: [...g.source.labels_all],
      targetLabels: [...g.target.labels_all],
      raw: g,
    };
  });
}

function makeCliError(args, code, stderr) {
  // Never the whole command: it can carry things that are not for a page or a log.
  const msg = String(stderr || `fly ${args.slice(0, 2).join(' ')} failed with exit code ${code}`).trim();
  const err = new Error(msg);
  err.exitCode = code;
  err.stderr = String(stderr ?? '');
  if (/rate limited/i.test(msg)) err.code = 'RATE_LIMITED';
  else if (/already exists|already taken|conflict|409/i.test(msg)) err.code = 'ALREADY_EXISTS';
  else if (/not found|does not exist|no such|404/i.test(msg)) err.code = 'NOT_FOUND';
  else if (/timed?\s*out|deadline exceeded|etimedout/i.test(msg)) err.code = 'TIMEOUT';
  else err.code = 'FLY_ERROR';
  return err;
}

// Node's own message repeats the whole command, so it is never passed on.
export function runCommand(cmd, args, { input } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(cmd, args, { encoding: 'utf8', shell: false }, (err, stdout, stderr) => {
      if (!err) {
        resolve({ code: 0, stdout: stdout ?? '', stderr: stderr ?? '' });
        return;
      }
      if (typeof err.code === 'number') {
        resolve({ code: err.code, stdout: stdout ?? '', stderr: stderr ?? '' });
        return;
      }
      reject(new Error(err.code === 'ENOENT' ? `${cmd} was not found on this computer` : `${cmd} stopped before it answered`));
    });
    if (input !== undefined) {
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    }
  });
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function flyDriver({ run = runCommand, sleep = defaultSleep } = {}) {
  async function invoke(args, input) {
    let res;
    try {
      res = await (input === undefined ? run('fly', args) : run('fly', args, { input }));
    } catch (err) {
      const stderr = err?.stderr ?? err?.message ?? String(err);
      const code = typeof err?.code === 'number' ? err.code : 1;
      return { code, stdout: String(err?.stdout ?? ''), stderr: String(stderr) };
    }
    if (typeof res === 'string') return { code: 0, stdout: res, stderr: '' };
    const code = res?.code ?? res?.status ?? 0;
    return { code, stdout: String(res?.stdout ?? ''), stderr: String(res?.stderr ?? '') };
  }

  async function exec(args, input) {
    let result = await invoke(args, input);
    if (result.code !== 0 && /rate limited/i.test(result.stderr)) {
      const waitMs = parseRetryAfterMs(result.stderr);
      await sleep(waitMs);
      result = await invoke(args, input);
    }
    if (result.code !== 0) {
      throw makeCliError(args, result.code, result.stderr);
    }
    return result.stdout;
  }

  return {
    async fork({ src, checkpoint, name }) {
      assertSafeName(src, 'template');
      assertSafeCheckpoint(checkpoint);
      assertSafeName(name, 'name');
      await exec(['sprites', 'fork', src, '--checkpoint', checkpoint, '--name', name]);
    },

    async setOnlyLabels(name, labels) {
      assertSafeName(name, 'name');
      if (!Array.isArray(labels) || labels.length === 0) {
        throw new TypeError('setOnlyLabels requires a non-empty array of labels');
      }
      const labelArgs = [];
      for (const label of labels) {
        assertSafeName(label, 'label');
        labelArgs.push('--label', label);
      }
      await exec(['sprites', 'config', 'update', name, '--clear-labels', ...labelArgs]);
    },

    async clearLabels(name) {
      assertSafeName(name, 'name');
      await exec(['sprites', 'config', 'update', name, '--clear-labels']);
    },

    // Anyone with the address can open the page after this. The page itself still needs the key in the link.
    async openToAnyone(name) {
      assertSafeName(name, 'name');
      await exec(['sprites', 'config', 'update', name, '--url-auth', 'public']);
    },

    // Waits until the copy's own page has spoken to the giver's counter. A new connection can take about 15 seconds.
    async answers(name) {
      assertSafeName(name, 'name');
      const tryIt = 'i=0; while [ $i -lt 40 ]; do curl -s -m 5 -X POST -d {} http://127.0.0.1:8080/api/start | grep -q locked && exit 0; i=$((i+1)); sleep 0.5; done; exit 1';
      try {
        await exec(['sprites', 'exec', '-s', name, '--timeout', '60s', '--', 'sh', '-c', tryIt]);
      } catch (cause) {
        throw new Error('The copy was made but never reached your website, so it was thrown away. Try again.', { cause });
      }
    },

    // Asks the counter that is running now, through the new copy and with the real link, whether it wants a code.
    // The key goes in on standard input. No code is sent: the first question carries no link.
    async asksForCode(name, key, folder = false) {
      assertSafeName(name, 'name');
      const look = folder ? '$b/folder' : '-X POST -d {} $b/start';
      const tryIt = `h=$(cat); b=http://127.0.0.1:8080/api; i=0; while [ $i -lt 8 ]; do [ "$(curl -s -m 5 -o /dev/null -w '%{http_code}' -X POST -d {} $b/door)" = 404 ] && exit 4; printf '%s' "$h" | curl -s -m 5 -H @- ${look} | grep -q '^{"door":true' && exit 0; i=$((i+1)); sleep 0.5; done; exit 3`;
      try {
        await exec(['sprites', 'exec', '-s', name, '--timeout', '60s', '--stdin', '--', 'sh', '-c', tryIt], `x-gift-key: ${key}`);
      } catch (cause) {
        const why = { 3: 'The counter on Fly did not ask for a code. Restart it, then try again.', 4: 'The copy is from before codes by email. Make a new checkpoint of it, then try again.' }[cause.exitCode];
        throw Object.assign(new Error(why ?? 'The code step could not be checked. Try again.', { cause }), { code: 'NO_DOOR' });
      }
    },

    // Runs one command of the giver's gift book on the giver's own Sprite.
    async giftBook(giver, args, input) {
      assertSafeName(giver, 'giver');
      const out = await exec(['sprites', 'exec', '-s', giver, '--timeout', '30s', ...(input === undefined ? [] : ['--stdin']), '--', 'node', '/home/sprite/app/gifts.mjs', ...args], input);
      return JSON.parse(out.trim().split('\n').pop());
    },

    async setNetworkPolicy(name, policy) {
      assertSafeName(name, 'name');
      const dir = await mkdtemp(join(tmpdir(), 'hmd-policy-'));
      const filePath = join(dir, 'policy.json');
      try {
        await writeFile(filePath, JSON.stringify(policy), 'utf8');
        await exec(['sprites', 'network-policy', 'set', name, '--yes', '--file', filePath]);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },

    async getNetworkPolicy(name) {
      assertSafeName(name, 'name');
      const out = await exec(['sprites', 'network-policy', 'show', name, '--json']);
      return parseNetworkPolicy(out);
    },

    async setSpendLimit(name, limit) {
      assertSafeName(name, 'name');
      assertSafeSpendLimit(limit);
      await exec(['sprites', 'spend-limit', 'set', name, limit.toFixed(2)]);
    },

    async getSpendLimit(name) {
      assertSafeName(name, 'name');
      const out = await exec(['sprites', 'spend-limit', name, '--json']);
      return parseSpendLimit(out);
    },

    async createGrant({ id, service = 'counter', sourceLabel, targetLabel }) {
      assertSafeName(id, 'id');
      assertSafeName(service, 'service');
      assertSafeName(sourceLabel, 'sourceLabel');
      assertSafeName(targetLabel, 'targetLabel');
      await exec([
        'sprites',
        'grants',
        'create',
        id,
        '--service',
        service,
        '--source-label',
        sourceLabel,
        '--target-label',
        targetLabel,
      ]);
    },

    async deleteGrant(id, { service = 'counter' } = {}) {
      assertSafeName(id, 'id');
      assertSafeName(service, 'service');
      await exec(['sprites', 'grants', 'delete', id, '--service', service, '--yes']);
    },

    async listGrants() {
      const out = await exec(['sprites', 'grants', 'list', '--json']);
      return parseGrants(out);
    },

    async listSprites() {
      const out = await exec(['sprites', 'list', '--json']);
      return parseSpritesList(out);
    },

    async findByLabel(label) {
      assertSafeName(label, 'label');
      const out = await exec(['sprites', 'list', '--json']);
      const sprites = parseSpritesList(out);
      return sprites.filter((s) => s.labels.includes(label)).map((s) => s.name);
    },

    async info(name) {
      assertSafeName(name, 'name');
      const out = await exec(['sprites', 'info', name, '--json']);
      return parseInfo(out);
    },

    async destroy(name) {
      assertSafeName(name, 'name');
      await exec(['sprites', 'destroy', name, '--yes']);
    },
  };
}

function makeFakeError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

export function fakeFly({ sprites = [], grants = [] } = {}) {
  const spriteMap = new Map();
  for (const s of sprites) {
    const name = assertSafeName(s.name, 'name');
    spriteMap.set(name, {
      name,
      status: s.status ?? 'running',
      files: structuredClone(s.files ?? {}),
      services: [...(s.services ?? [])],
      automations: structuredClone(s.automations ?? []),
      labels: [...(s.labels ?? [])],
      networkPolicy: structuredClone(s.networkPolicy ?? { rules: [] }),
      spendLimit: s.spendLimit ?? null,
      url: s.url ?? `https://${name}.sprites.test`,
      checkpoints: s.checkpoints ? [...s.checkpoints] : ['v1'],
    });
  }

  const grantList = grants.map((g) => {
    const sourceLabels = Array.isArray(g.sourceLabels)
      ? g.sourceLabels.map((l) => assertSafeName(l, 'sourceLabel'))
      : [assertSafeName(g.sourceLabel, 'sourceLabel')];
    const targetLabels = Array.isArray(g.targetLabels)
      ? g.targetLabels.map((l) => assertSafeName(l, 'targetLabel'))
      : [assertSafeName(g.targetLabel, 'targetLabel')];
    return {
      id: assertSafeName(g.id, 'id'),
      service: assertSafeName(g.service ?? 'counter', 'service'),
      sourceLabels,
      targetLabels,
    };
  });

  const calls = [];
  const failures = new Map();
  const tampers = new Map();

  function recordAndCheck(step, args) {
    calls.push({ step, args: structuredClone(args) });
    if (failures.has(step)) {
      const hook = failures.get(step);
      failures.delete(step);
      if (typeof hook === 'function') throw hook(args);
      if (hook instanceof Error) throw hook;
      if (typeof hook === 'string') throw new Error(hook);
      throw new Error(`Simulated failure at ${step}`);
    }
  }

  function applyTamper(step, value) {
    if (!tampers.has(step)) return value;
    const fn = tampers.get(step);
    tampers.delete(step);
    return fn(value);
  }

  function getSprite(name) {
    const sprite = spriteMap.get(name);
    if (!sprite) throw makeFakeError('NOT_FOUND', `Sprite not found: ${name}`);
    return sprite;
  }

  return {
    calls,

    failAt(step, err) {
      if (step === null) {
        failures.clear();
        return;
      }
      failures.set(step, err ?? true);
    },

    tamper(step, fn) {
      if (step === null) {
        tampers.clear();
        return;
      }
      tampers.set(step, fn);
    },

    wake(name) {
      const sprite = getSprite(name);
      sprite.status = 'running';
    },

    canReach(fromName, service, targetName) {
      const from = spriteMap.get(fromName);
      if (!from || from.status !== 'running') return false;
      const targets = targetName
        ? [spriteMap.get(targetName)].filter(Boolean)
        : [...spriteMap.values()];
      for (const target of targets) {
        if (target.name === from.name) continue;
        if (!target.services.includes(service)) continue;
        const allowed = grantList.some(
          (g) =>
            g.service === service &&
            g.sourceLabels.length > 0 &&
            g.sourceLabels.every((l) => from.labels.includes(l)) &&
            g.targetLabels.length > 0 &&
            g.targetLabels.every((l) => target.labels.includes(l)),
        );
        if (allowed) return true;
      }
      return false;
    },

    async findByLabel(label) {
      assertSafeName(label, 'label');
      recordAndCheck('findByLabel', { label });
      return [...spriteMap.values()]
        .filter((s) => s.labels.includes(label))
        .map((s) => s.name);
    },

    snapshot() {
      const spritesObj = {};
      for (const [k, v] of spriteMap.entries()) {
        spritesObj[k] = structuredClone(v);
      }
      return {
        sprites: spritesObj,
        grants: structuredClone(grantList),
      };
    },

    async fork({ src, checkpoint, name }) {
      assertSafeName(src, 'template');
      assertSafeCheckpoint(checkpoint);
      assertSafeName(name, 'name');
      recordAndCheck('fork', { src, checkpoint, name });
      const source = getSprite(src);
      if (!source.checkpoints.includes(checkpoint)) {
        throw makeFakeError('NOT_FOUND', `Checkpoint not found: ${checkpoint}`);
      }
      if (spriteMap.has(name)) {
        throw makeFakeError('ALREADY_EXISTS', `Sprite already exists: ${name}`);
      }
      spriteMap.set(name, {
        name,
        status: 'stopped',
        files: structuredClone(source.files),
        services: [...source.services],
        automations: structuredClone(source.automations.filter((a) => a.enabled !== false)),
        labels: [...source.labels],
        networkPolicy: structuredClone(source.networkPolicy),
        spendLimit: null,
        url: `https://${name}.sprites.test`,
        checkpoints: ['v1'],
      });
    },

    async setOnlyLabels(name, labels) {
      assertSafeName(name, 'name');
      if (!Array.isArray(labels) || labels.length === 0) {
        throw new TypeError('setOnlyLabels requires a non-empty array of labels');
      }
      for (const label of labels) assertSafeName(label, 'label');
      recordAndCheck('relabel', { name, labels: [...labels] });
      const sprite = getSprite(name);
      sprite.labels = [...labels];
    },

    async clearLabels(name) {
      assertSafeName(name, 'name');
      recordAndCheck('clearLabels', { name });
      getSprite(name).labels = [];
    },

    async setNetworkPolicy(name, policy) {
      assertSafeName(name, 'name');
      recordAndCheck('networkPolicy', { name, policy });
      const sprite = getSprite(name);
      sprite.networkPolicy = structuredClone(policy);
    },

    async getNetworkPolicy(name) {
      assertSafeName(name, 'name');
      recordAndCheck('getNetworkPolicy', { name });
      const sprite = getSprite(name);
      return applyTamper('getNetworkPolicy', structuredClone(sprite.networkPolicy));
    },

    async setSpendLimit(name, limit) {
      assertSafeName(name, 'name');
      assertSafeSpendLimit(limit);
      recordAndCheck('spendLimit', { name, limit });
      const sprite = getSprite(name);
      sprite.spendLimit = Number(limit.toFixed(2));
    },

    async getSpendLimit(name) {
      assertSafeName(name, 'name');
      recordAndCheck('getSpendLimit', { name });
      const sprite = getSprite(name);
      return applyTamper('getSpendLimit', {
        limit: sprite.spendLimit,
        amountCents: sprite.spendLimit === null ? null : Math.round(sprite.spendLimit * 100),
      });
    },

    async createGrant({ id, service = 'counter', sourceLabel, targetLabel }) {
      assertSafeName(id, 'id');
      assertSafeName(service, 'service');
      assertSafeName(sourceLabel, 'sourceLabel');
      assertSafeName(targetLabel, 'targetLabel');
      recordAndCheck('createGrant', { id, service, sourceLabel, targetLabel });
      if (grantList.some((g) => g.id === id && g.service === service)) {
        throw makeFakeError('ALREADY_EXISTS', `Grant already exists: ${id}`);
      }
      grantList.push({
        id,
        service,
        sourceLabels: [sourceLabel],
        targetLabels: [targetLabel],
      });
    },

    async deleteGrant(id, { service = 'counter' } = {}) {
      assertSafeName(id, 'id');
      assertSafeName(service, 'service');
      recordAndCheck('deleteGrant', { id, service });
      const idx = grantList.findIndex((g) => g.id === id && g.service === service);
      if (idx === -1) {
        throw makeFakeError('NOT_FOUND', `Grant not found: ${id}`);
      }
      grantList.splice(idx, 1);
    },

    async listGrants() {
      recordAndCheck('listGrants', {});
      return applyTamper('listGrants', structuredClone(grantList));
    },

    async info(name) {
      assertSafeName(name, 'name');
      recordAndCheck('info', { name });
      const sprite = getSprite(name);
      return applyTamper('info', {
        name: sprite.name,
        labels: [...sprite.labels],
        status: sprite.status,
        url: sprite.url,
      });
    },

    async answers(name) {
      recordAndCheck('answers', { name });
    },

    // There is no counter here to ask, so the answer is no. Practice puts in the real question.
    async asksForCode(name) {
      recordAndCheck('asksForCode', { name });
      throw makeFakeError('NO_DOOR', 'The code step could not be checked. Try again.');
    },

    async openToAnyone(name) {
      recordAndCheck('openToAnyone', { name });
      getSprite(name).open = true;
    },

    async destroy(name) {
      assertSafeName(name, 'name');
      recordAndCheck('destroy', { name });
      if (!spriteMap.has(name)) {
        throw makeFakeError('NOT_FOUND', `Sprite not found: ${name}`);
      }
      spriteMap.delete(name);
    },
  };
}
