import {
  assertSafeCheckpoint,
  assertSafeName,
  assertSafeSpendLimit,
} from './fly.mjs';

export const DEFAULT_POLICY = Object.freeze({
  rules: Object.freeze([Object.freeze({ domain: '*', action: 'deny' })]),
});
export const DEFAULT_SPEND_LIMIT = 0.5;
export const DEFAULT_SERVICE = 'counter';
export const DEFAULT_TARGET_LABEL = 'giver';
export const GIFT_SHARED_LABEL = 'gift';

const MAX_ID_LEN = 58; // 'gift-' (5) + 58 = 63
const knownSprites = new WeakMap(); // fly -> Map<id, spriteName>

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function rememberSprite(fly, id, name) {
  let map = knownSprites.get(fly);
  if (!map) {
    map = new Map();
    knownSprites.set(fly, map);
  }
  map.set(id, name);
}

function forgetSprite(fly, id) {
  knownSprites.get(fly)?.delete(id);
}

function getKnownSprite(fly, id) {
  return knownSprites.get(fly)?.get(id) ?? null;
}

function assertFly(fly) {
  if (!fly || typeof fly !== 'object') {
    throw new TypeError('fly driver is required');
  }
}

export function giftLabel(id) {
  assertSafeName(id, 'id', MAX_ID_LEN);
  return `gift-${id}`;
}

function labelsMatchExact(actual, expected) {
  if (!Array.isArray(actual) || actual.length !== expected.length) return false;
  const actualSet = new Set(actual);
  if (actualSet.size !== expected.length) return false;
  return expected.every((label) => actualSet.has(label));
}

function deepEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a).filter((k) => a[k] !== undefined);
    const keysB = Object.keys(b).filter((k) => b[k] !== undefined);
    if (keysA.length !== keysB.length) return false;
    for (const k of keysA) {
      if (!Object.prototype.hasOwnProperty.call(b, k) || b[k] === undefined) return false;
      if (!deepEqual(a[k], b[k])) return false;
    }
    return true;
  }
  return false;
}

function policiesMatch(actual, expected) {
  if (!Array.isArray(actual) || !Array.isArray(expected)) return false;
  if (actual.length !== expected.length) return false;
  for (let i = 0; i < expected.length; i += 1) {
    if (!isPlainObject(actual[i]) || !isPlainObject(expected[i])) return false;
    if (!deepEqual(actual[i], expected[i])) return false;
  }
  return true;
}

function isValidGrantsArray(grants) {
  return (
    Array.isArray(grants) &&
    grants.every(
      (g) =>
        isPlainObject(g) &&
        Array.isArray(g.sourceLabels) &&
        Array.isArray(g.targetLabels),
    )
  );
}

// Runs steps side by side, and waits for all of them before failing, so the clean-up never races a step still on its way.
async function together(steps) {
  const done = await Promise.allSettled(steps);
  const failed = done.find((d) => d.status === 'rejected');
  if (failed) throw failed.reason;
  return done.map((d) => d.value);
}

export async function give({
  fly,
  template,
  checkpoint,
  name,
  id,
  targetLabel = DEFAULT_TARGET_LABEL,
  spendLimit = DEFAULT_SPEND_LIMIT,
  service = DEFAULT_SERVICE,
  policy = DEFAULT_POLICY,
  open = false,
  check = null,
  onStep = () => {},
} = {}) {
  assertFly(fly);
  assertSafeName(template, 'template');
  assertSafeCheckpoint(checkpoint);
  assertSafeName(name, 'name');
  const label = giftLabel(id);
  const expectedLabels = [GIFT_SHARED_LABEL, label];
  assertSafeName(targetLabel, 'targetLabel');
  assertSafeName(service, 'service');
  assertSafeSpendLimit(spendLimit);
  if (
    !Array.isArray(policy?.rules) ||
    policy.rules.length === 0 ||
    !policy.rules.every((r) => isPlainObject(r) && Object.keys(r).length > 0)
  ) {
    throw new TypeError('Invalid policy: rules must be a non-empty array of rule objects');
  }

  let createdSprite = false;
  let createdGrant = false;

  try {
    // 1. Fork (starts stopped, inherits template labels)
    try {
      await fly.fork({ src: template, checkpoint, name });
    } catch (forkErr) {
      if (forkErr?.code === 'ALREADY_EXISTS') throw forkErr;
      const wrapped = new Error(
        `Fork failed (${forkErr?.message ?? String(forkErr)}); a copy named ${name} may exist`,
        { cause: forkErr },
      );
      if (forkErr?.code !== undefined) wrapped.code = forkErr.code;
      if (forkErr?.exitCode !== undefined) wrapped.exitCode = forkErr.exitCode;
      if (forkErr?.stderr !== undefined) wrapped.stderr = forkErr.stderr;
      throw wrapped;
    }
    createdSprite = true;
    onStep(1);

    // 2. Its own labels come before anything that could wake it. The grant (source label gift-<id>, service counter)
    // only names a label, so it can be made at the same time.
    await together([
      fly.setOnlyLabels(name, expectedLabels),
      fly.createGrant({ id, service, sourceLabel: label, targetLabel }).then(
        () => {
          createdGrant = true;
        },
        (grantErr) => {
          // An unclear failure may still have made the grant, so clean it up. "Already exists" is someone else's.
          createdGrant = grantErr?.code !== 'ALREADY_EXISTS';
          throw grantErr;
        },
      ),
    ]);
    onStep(2);

    // 3. Close the internet and cap the spending
    await together([fly.setNetworkPolicy(name, policy), fly.setSpendLimit(name, spendLimit)]);
    onStep(3);

    // 4. Read back labels, policy, spend limit and grants, and prove it really works before anyone gets the link
    const [info, readPolicy, readLimit, grants] = await together([
      fly.info(name),
      fly.getNetworkPolicy(name),
      fly.getSpendLimit(name),
      fly.listGrants(),
      check ? check(name) : null,
    ]);

    if (!labelsMatchExact(info?.labels, expectedLabels)) {
      throw new Error(
        `Read-back label mismatch for ${name}: expected [${expectedLabels.join(', ')}], got [${Array.isArray(info?.labels) ? info.labels.join(', ') : ''}]`,
      );
    }

    if (!policiesMatch(readPolicy?.rules, policy.rules)) {
      throw new Error(`Read-back network policy mismatch for ${name}`);
    }

    if (
      typeof readLimit?.limit !== 'number' ||
      !Number.isFinite(readLimit.limit) ||
      Math.abs(readLimit.limit - spendLimit) >= 1e-6
    ) {
      throw new Error(
        `Read-back spend limit mismatch for ${name}: expected ${spendLimit}, got ${readLimit?.limit}`,
      );
    }

    if (!isValidGrantsArray(grants)) {
      throw new Error(`Read-back grants invalid for ${id}`);
    }
    const matching = grants.filter(
      (g) =>
        g.id === id &&
        g.service === service &&
        labelsMatchExact(g.sourceLabels, [label]) &&
        labelsMatchExact(g.targetLabels, [targetLabel]),
    );
    const forLabel = grants.filter((g) => g.sourceLabels.includes(label));
    if (matching.length !== 1 || forLabel.length !== 1) {
      throw new Error(`Read-back grant mismatch for ${id}`);
    }

    // Last of all, and only once everything above has been read back.
    if (open) await fly.openToAnyone(name);

    rememberSprite(fly, id, name);
    return { name, url: info.url ?? null, ready: true };
  } catch (err) {
    const cleanupErrors = [];
    if (createdGrant) {
      try {
        await fly.deleteGrant(id, { service });
      } catch (e) {
        if (e?.code !== 'NOT_FOUND') cleanupErrors.push(e);
      }
    }
    if (createdSprite) {
      try {
        await fly.destroy(name);
      } catch (e) {
        if (e?.code !== 'NOT_FOUND') cleanupErrors.push(e);
      }
    }
    if (cleanupErrors.length > 0) err.cleanupErrors = cleanupErrors;
    throw err;
  }
}

export async function takeBack({
  fly,
  id,
  name,
  service = DEFAULT_SERVICE,
} = {}) {
  assertFly(fly);
  const label = giftLabel(id);
  const labelsToRemove = [label, GIFT_SHARED_LABEL];
  if (name != null) assertSafeName(name, 'name');
  assertSafeName(service, 'service');

  const start = performance.now();

  // 1. Remove the grant and every label side by side. Either one alone ends access, so one failing never stops the other.
  const gone = (err) => {
    if (err?.code !== 'NOT_FOUND') throw err;
  };
  const removeLabels = async () => {
    const known = name ?? getKnownSprite(fly, id);
    const found = known
      ? [known]
      : typeof fly.findByLabel === 'function'
        ? await fly.findByLabel(label)
        : [];
    await together(found.map((n) => fly.clearLabels(n).catch(gone)));
    return found;
  };
  const [, targets] = await together([fly.deleteGrant(id, { service }).catch(gone), removeLabels()]);

  // 2. Read back grants and labels
  const reading = fly.listGrants();
  const infos = targets.map((n) => fly.info(n));
  for (const p of infos) p.catch(() => {});
  const grants = await reading;
  if (!isValidGrantsArray(grants)) {
    throw new Error(`Read-back failed: invalid grants list for ${id}`);
  }
  const stillGranted = grants.find(
    (g) => (g.id === id && g.service === service) || g.sourceLabels.includes(label),
  );
  if (stillGranted) {
    throw new Error(`Read-back failed: grant for ${id} is still present`);
  }

  for (const [i, spriteName] of targets.entries()) {
    try {
      const info = await infos[i];
      if (!Array.isArray(info?.labels)) {
        throw new Error(`Read-back failed: invalid labels on ${spriteName}`);
      }
      for (const lbl of labelsToRemove) {
        if (info.labels.includes(lbl)) {
          throw new Error(`Read-back failed: label ${lbl} is still on ${spriteName}`);
        }
      }
    } catch (err) {
      if (err?.code !== 'NOT_FOUND') throw err;
    }
  }

  forgetSprite(fly, id);
  const ms = Math.max(0, Math.round(performance.now() - start));
  return { id, name: targets[0] ?? null, ms };
}

export async function list({ fly, service = DEFAULT_SERVICE } = {}) {
  assertFly(fly);
  assertSafeName(service, 'service');
  const grants = await fly.listGrants();
  if (!isValidGrantsArray(grants)) {
    throw new Error('Invalid grants list');
  }
  const out = [];
  for (const g of grants) {
    const label = g.sourceLabels.find((l) => l.startsWith('gift-'));
    if (!label) continue;
    if (g.service !== service) continue;
    const id = g.id || label.slice('gift-'.length);
    let name = getKnownSprite(fly, id);
    if (!name && typeof fly.findByLabel === 'function') {
      const found = await fly.findByLabel(label);
      name = found[0] ?? null;
    }
    out.push({
      id,
      name,
      label,
      service: g.service,
      targetLabel: g.targetLabels[0] ?? null,
    });
  }
  return out;
}
