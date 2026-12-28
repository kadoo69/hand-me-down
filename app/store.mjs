import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function makeQueue() {
  let chain = Promise.resolve();
  return (fn) => {
    const next = chain.then(fn, fn);
    chain = next.then(() => {}, () => {});
    return next;
  };
}

async function atomicWrite(filePath, content) {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const name = `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const tmp = path.join(dir, name);
  const fh = await fs.open(tmp, 'wx', 0o600);
  try {
    await fh.chmod(0o600);
    await fh.writeFile(content, 'utf8');
    await fh.sync();
  } catch (err) {
    await fh.close().catch(() => {});
    await fs.unlink(tmp).catch(() => {});
    throw err;
  }
  await fh.close();
  try {
    await fs.rename(tmp, filePath);
  } catch (err) {
    await fs.unlink(tmp).catch(() => {});
    throw err;
  }
}

export function fileState(file) {
  if (typeof file !== 'string' || !file) {
    throw new Error('fileState requires a file path.');
  }
  const stateQueue = makeQueue();

  return {
    async readState() {
      try {
        return JSON.parse(await fs.readFile(file, 'utf8'));
      } catch (err) {
        if (err?.code === 'ENOENT') return null;
        throw err;
      }
    },

    async writeState(state) {
      return stateQueue(() => atomicWrite(file, JSON.stringify(state, null, 2) + '\n'));
    },
  };
}

export function fileStore(dir, initialSite) {
  if (typeof dir !== 'string' || !dir) {
    throw new Error('fileStore requires a directory path.');
  }
  const sitePath = path.join(dir, 'site.json');
  const state = fileState(path.join(dir, 'counter-state.json'));
  const siteQueue = makeQueue();

  async function readSiteRaw() {
    try {
      return await fs.readFile(sitePath, 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT' && initialSite !== undefined) {
        return siteQueue(async () => {
          try {
            return await fs.readFile(sitePath, 'utf8');
          } catch (inner) {
            if (inner?.code !== 'ENOENT') throw inner;
            const seeded = JSON.stringify(initialSite, null, 2) + '\n';
            await atomicWrite(sitePath, seeded);
            return seeded;
          }
        });
      }
      throw err;
    }
  }

  return {
    async read() {
      const raw = await readSiteRaw();
      return { site: JSON.parse(raw), version: sha256(raw) };
    },

    async write(site, version) {
      return siteQueue(async () => {
        let raw;
        try {
          raw = await fs.readFile(sitePath, 'utf8');
        } catch (err) {
          if (err?.code === 'ENOENT' && initialSite !== undefined) {
            raw = JSON.stringify(initialSite, null, 2) + '\n';
          } else {
            throw err;
          }
        }
        if (sha256(raw) !== version) {
          const err = new Error('The site changed before it could be saved.');
          err.code = 'CONFLICT';
          throw err;
        }
        await atomicWrite(sitePath, JSON.stringify(site, null, 2) + '\n');
      });
    },

    readState: state.readState,
    writeState: state.writeState,
  };
}

function githubError(status) {
  const byStatus = {
    401: ['AUTH_ERROR', 'GitHub login failed.'],
    403: ['FORBIDDEN', 'GitHub refused access.'],
    404: ['NOT_FOUND', 'Site file was not found on GitHub.'],
    409: ['CONFLICT', 'The site changed elsewhere.'],
    422: ['INVALID_UPSTREAM', 'GitHub rejected the update.'],
  };
  const [code, message] = byStatus[status] || ['UPSTREAM_ERROR', 'GitHub is temporarily unavailable.'];
  const err = new Error(message);
  err.code = code;
  err.status = status;
  return err;
}

function requestWithTimeout(fetchFn, url, init, timeoutMs) {
  const ac = new AbortController();
  let timer;
  let timedOut = false;

  return new Promise((resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      ac.abort();
      const err = new Error('GitHub request timed out.');
      err.code = 'TIMEOUT';
      reject(err);
    }, timeoutMs);
    if (timer.unref) timer.unref();

    Promise.resolve()
      .then(async () => {
        const res = await fetchFn(url, { ...init, signal: ac.signal });
        const text =
          typeof res.text === 'function'
            ? await res.text()
            : typeof res.json === 'function'
              ? JSON.stringify(await res.json())
              : '';
        const ok = typeof res.ok === 'boolean' ? res.ok : res.status >= 200 && res.status < 300;
        return { ok, status: res.status, text };
      })
      .then(
        (result) => {
          clearTimeout(timer);
          if (!timedOut) resolve(result);
        },
        (err) => {
          clearTimeout(timer);
          if (timedOut) return;
          if (err?.name === 'AbortError' || err?.code === 'TIMEOUT') {
            const e = new Error('GitHub request timed out.');
            e.code = 'TIMEOUT';
            reject(e);
            return;
          }
          const e = new Error('Could not reach GitHub.');
          e.code = 'UPSTREAM_ERROR';
          reject(e);
        },
      );
  });
}

// Asks this Sprite's own gateway for the GitHub connector the giver has connected. The login stays with Fly: only an address comes back.
export async function githubConnector({ fetch: fetchFn = globalThis.fetch, list = 'http://sprite.internal/v1/gateway/list?provider=github' } = {}) {
  const res = await fetchFn(list, { signal: AbortSignal.timeout(10_000) });
  const data = res.ok ? await res.json() : null;
  const found = (Array.isArray(data?.connections) ? data.connections : []).find(
    (c) => c?.provider === 'github' && typeof c.gateway_base_url === 'string' && c.gateway_base_url,
  );
  if (found) return found.gateway_base_url;
  const err = new Error('GitHub is not connected to this Sprite yet.');
  err.code = 'NOT_CONNECTED';
  throw err;
}

// Which GitHub repo holds the website: REPO=owner/name, or that text in the file "repo" beside the data. Neither means plain local files.
export async function repoSettings(dir, env = process.env) {
  const repo = env.REPO || (await fs.readFile(path.join(dir, 'repo'), 'utf8').catch(() => '')).trim();
  return repo ? { repo, base: env.GATEWAY || githubConnector } : undefined;
}

export function githubStore({
  base,
  repo,
  path: filePath,
  fetch: fetchFn = globalThis.fetch,
  timeoutMs = 10_000,
}) {
  if (typeof base !== 'function' && (typeof base !== 'string' || !base)) throw new Error('githubStore requires base.');
  if (typeof repo !== 'string' || !repo) throw new Error('githubStore requires repo.');
  if (typeof filePath !== 'string' || !filePath) throw new Error('githubStore requires path.');
  if (typeof fetchFn !== 'function') throw new Error('githubStore requires fetch.');

  const repoParts = repo.split('/');
  if (
    repoParts.length !== 2 ||
    !repoParts[0] ||
    !repoParts[1] ||
    repoParts.some((p) => p === '.' || p === '..')
  ) {
    throw new Error('Invalid repo; expected "owner/name".');
  }

  const pathParts = filePath.replace(/^\/+/, '').split('/').filter(Boolean);
  if (pathParts.length === 0 || pathParts.some((p) => p === '.' || p === '..')) {
    throw new Error('Invalid file path.');
  }

  const encodedRepo = repoParts.map(encodeURIComponent).join('/');
  const encodedPath = pathParts.map(encodeURIComponent).join('/');
  // The base can be a function, so a counter that starts before GitHub is connected finds it on the first request after.
  let known = null;
  const address = async () => {
    known ??= String(typeof base === 'function' ? await base() : base).replace(/\/+$/, '');
    return `${known}/repos/${encodedRepo}/contents/${encodedPath}`;
  };

  return {
    async read() {
      const res = await requestWithTimeout(
        fetchFn,
        await address(),
        {
          method: 'GET',
          headers: {
            accept: 'application/vnd.github+json',
            'user-agent': 'lend-a-power-counter',
          },
        },
        timeoutMs,
      );
      if (!res.ok) throw githubError(res.status);

      let data;
      try {
        data = JSON.parse(res.text);
      } catch {
        const err = new Error('GitHub returned an unreadable response.');
        err.code = 'UPSTREAM_ERROR';
        throw err;
      }

      if (typeof data?.sha !== 'string' || !data.sha || typeof data?.content !== 'string') {
        const err = new Error('GitHub returned an incomplete site record.');
        err.code = 'UPSTREAM_ERROR';
        throw err;
      }

      let site;
      try {
        const decoded = Buffer.from(data.content.replace(/\s+/g, ''), 'base64').toString('utf8');
        site = JSON.parse(decoded);
      } catch {
        const err = new Error('GitHub returned an unreadable site file.');
        err.code = 'UPSTREAM_ERROR';
        throw err;
      }

      if (!site || typeof site !== 'object' || Array.isArray(site)) {
        const err = new Error('GitHub returned an invalid site object.');
        err.code = 'UPSTREAM_ERROR';
        throw err;
      }

      return { site, version: data.sha };
    },

    async write(site, version) {
      const content = Buffer.from(JSON.stringify(site, null, 2) + '\n', 'utf8').toString('base64');
      const res = await requestWithTimeout(
        fetchFn,
        await address(),
        {
          method: 'PUT',
          headers: {
            accept: 'application/vnd.github+json',
            'content-type': 'application/json',
            'user-agent': 'lend-a-power-counter',
          },
          body: JSON.stringify({
            message: 'Update site',
            content,
            sha: version,
          }),
        },
        timeoutMs,
      );
      if (!res.ok) throw githubError(res.status);
      try {
        const sha = JSON.parse(res.text)?.commit?.sha;
        return typeof sha === 'string' && /^[0-9a-f]{7,64}$/.test(sha) ? sha.slice(0, 7) : undefined;
      } catch {
        return undefined;
      }
    },
  };
}
