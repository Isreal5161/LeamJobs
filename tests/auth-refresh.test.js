import assert from 'node:assert/strict';
import { after, afterEach, beforeEach, test } from 'node:test';
import { createServer } from 'vite';
import { fileURLToPath } from 'node:url';

const vite = await createServer({
  configFile: fileURLToPath(new URL('../vite.config.ts', import.meta.url)),
  server: { middlewareMode: true, hmr: false },
  appType: 'custom',
});
const {
  getActiveAuthToken,
  request,
  setActiveAuthToken,
  synchronizeActiveAuthToken,
} = await vite.ssrLoadModule('/src/services/api.ts');
after(async () => vite.close());

const originalFetch = globalThis.fetch;
const originalWindow = globalThis.window;
const originalNavigator = globalThis.navigator;
let testLockTail = Promise.resolve();
const makeToken = (sub, sid, version = '') => {
  const encoded = Buffer.from(JSON.stringify({ sub, sid, version })).toString('base64url');
  return `header.${encoded}.${'x'.repeat(Math.max(1, 200 - encoded.length))}`;
};
const isRefreshUrl = (url) => new URL(String(url)).pathname.includes('/auth/refresh/');
const jsonResponse = (status, data, headers = {}) => new Response(JSON.stringify(data), {
  status,
  headers: { 'Content-Type': 'application/json', ...headers },
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: originalNavigator });
  setActiveAuthToken(null);
});

beforeEach(() => {
  testLockTail = Promise.resolve();
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      locks: {
        request: async (_name, _options, operation) => {
          const previous = testLockTail;
          let release;
          testLockTail = new Promise((resolve) => { release = resolve; });
          await previous;
          try {
            return await operation();
          } finally {
            release();
          }
        },
      },
    },
  });
});

test('concurrent 401 responses share one refresh and retry each request once', async () => {
  const oldToken = makeToken('user-a', 'session-a', 'old');
  const newToken = makeToken('user-a', 'session-a', 'new');
  setActiveAuthToken(oldToken);
  let refreshCalls = 0;
  const refreshAttemptIds = [];
  const seenAuthorization = [];

  globalThis.fetch = async (url, init) => {
    if (isRefreshUrl(url)) {
      refreshCalls += 1;
      assert.equal(init.credentials, 'include');
      assert.equal(new Headers(init.headers).get('X-Refresh-Request'), '1');
      refreshAttemptIds.push(new Headers(init.headers).get('X-Refresh-Attempt'));
      await new Promise((resolve) => setTimeout(resolve, 10));
      return jsonResponse(200, { success: true, token: newToken });
    }

    const authorization = new Headers(init.headers).get('Authorization');
    seenAuthorization.push(authorization);
    if (authorization === `Bearer ${oldToken}`) {
      return jsonResponse(401, { message: 'Invalid authentication token' });
    }
    return jsonResponse(200, { success: true });
  };

  const [first, second] = await Promise.all([
    request({ method: 'GET', endpoint: '/seeker/profile', token: oldToken }),
    request({ method: 'GET', endpoint: '/seeker/dashboard', token: oldToken }),
  ]);

  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(refreshCalls, 1);
  assert.match(refreshAttemptIds[0], /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  assert.equal(seenAuthorization.filter((value) => value === `Bearer ${oldToken}`).length, 2);
  assert.equal(seenAuthorization.filter((value) => value === `Bearer ${newToken}`).length, 2);
  assert.equal(getActiveAuthToken(), newToken);
});

test('403 responses do not refresh or clear authentication state', async () => {
  const token = makeToken('user-a', 'session-a');
  setActiveAuthToken(token);
  let refreshCalls = 0;
  globalThis.fetch = async (url) => {
    if (isRefreshUrl(url)) {
      refreshCalls += 1;
      return jsonResponse(401, { message: 'Invalid authentication token' });
    }
    return jsonResponse(403, { message: 'Forbidden' });
  };

  const result = await request({ method: 'GET', endpoint: '/seeker/profile', token });

  assert.equal(result.ok, false);
  assert.equal(result.status, 403);
  assert.equal(refreshCalls, 0);
  assert.equal(getActiveAuthToken(), token);
});

test('refresh retries reuse the same idempotency key and clear it after success', async () => {
  const token = makeToken('user-a', 'session-a');
  const values = new Map([['leamjobs_access_token', token]]);
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key) => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, String(value)),
        removeItem: (key) => values.delete(key),
      },
      setInterval,
      clearInterval,
    },
  });
  setActiveAuthToken(token);
  const attemptIds = [];
  let refreshCalls = 0;
  let protectedCalls = 0;
  globalThis.fetch = async (url, init) => {
    if (isRefreshUrl(url)) {
      refreshCalls += 1;
      attemptIds.push(new Headers(init.headers).get('X-Refresh-Attempt'));
      return refreshCalls === 1
        ? jsonResponse(503, { message: 'temporarily unavailable' })
        : jsonResponse(200, { token: makeToken('user-a', 'session-a', 'next') });
    }
    protectedCalls += 1;
    return protectedCalls <= 2
      ? jsonResponse(401, { message: 'Expired' })
      : jsonResponse(200, { success: true });
  };

  const first = await request({ method: 'GET', endpoint: '/seeker/profile', token });
  assert.equal(first.status, 503);
  assert.ok(values.has('leamjobs_refresh_attempt_session-a'));

  const second = await request({ method: 'GET', endpoint: '/seeker/profile', token });

  assert.equal(second.ok, true);
  assert.equal(refreshCalls, 2);
  assert.equal(attemptIds[0], attemptIds[1]);
  assert.equal(values.has('leamjobs_refresh_attempt_session-a'), false);
});

test('500 and 503 responses do not refresh or clear authentication state', async (context) => {
  for (const status of [500, 503]) {
    await context.test(`preserves the session for HTTP ${status}`, async () => {
      const token = makeToken('user-a', 'session-a');
      setActiveAuthToken(token);
      let refreshCalls = 0;
      globalThis.fetch = async (url) => {
        if (isRefreshUrl(url)) {
          refreshCalls += 1;
          return jsonResponse(401, { message: 'Invalid authentication token' });
        }
        return jsonResponse(status, { message: 'Service unavailable' });
      };

      const result = await request({ method: 'GET', endpoint: '/seeker/profile', token });

      assert.equal(result.ok, false);
      assert.equal(result.status, status);
      assert.equal(refreshCalls, 0);
      assert.equal(getActiveAuthToken(), token);
    });
  }
});

test('429 from /auth/me respects Retry-After without refreshing or clearing the valid session token', async () => {
  const token = makeToken('user-a', 'session-a');
  setActiveAuthToken(token);
  let refreshCalls = 0;
  globalThis.fetch = async (url) => {
    if (isRefreshUrl(url)) {
      refreshCalls += 1;
      return jsonResponse(401, { message: 'Invalid authentication token' });
    }
    return jsonResponse(429, { message: 'Too many requests.' }, { 'Retry-After': '120' });
  };

  const result = await request({ method: 'GET', endpoint: '/auth/me', token });

  assert.equal(result.ok, false);
  assert.equal(result.status, 429);
  assert.equal(result.error.retryAfterSeconds, 120);
  assert.match(result.error.message, /2 minutes/);
  assert.equal(refreshCalls, 0);
  assert.equal(getActiveAuthToken(), token);
});

test('transient refresh failures preserve the access token and do not retry the original request', async () => {
  const token = makeToken('user-a', 'session-a');
  setActiveAuthToken(token);
  let protectedRequests = 0;
  globalThis.fetch = async (url) => {
    if (isRefreshUrl(url)) {
      return jsonResponse(503, { message: 'temporarily unavailable' });
    }
    protectedRequests += 1;
    return jsonResponse(401, { message: 'Invalid authentication token' });
  };

  const result = await request({ method: 'GET', endpoint: '/seeker/profile', token });

  assert.equal(result.ok, false);
  assert.equal(result.status, 503);
  assert.equal(protectedRequests, 1);
  assert.equal(getActiveAuthToken(), token);
});

test('responses from a previous account are discarded after account switching', async () => {
  const tokenA = makeToken('user-a', 'session-a');
  const tokenB = makeToken('user-b', 'session-b');
  setActiveAuthToken(tokenA);
  let resolveFetch;
  let refreshCalls = 0;
  globalThis.fetch = async (url) => {
    if (isRefreshUrl(url)) {
      refreshCalls += 1;
      return jsonResponse(200, { token: tokenB });
    }
    return new Promise((resolve) => {
      resolveFetch = resolve;
    });
  };

  const pendingRequest = request({ method: 'GET', endpoint: '/seeker/profile', token: tokenA });
  await new Promise((resolve) => setImmediate(resolve));
  setActiveAuthToken(tokenB);
  resolveFetch(jsonResponse(200, { profile: 'account-a-data' }));

  const result = await pendingRequest;

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'AUTH_CONTEXT_CHANGED');
  assert.equal(refreshCalls, 0);
  assert.equal(getActiveAuthToken(), tokenB);
});

test('a late refresh response cannot restore Account A over Account B shared state', async () => {
  const tokenA = makeToken('user-a', 'session-a');
  const refreshedTokenA = makeToken('user-a', 'session-a', 'refreshed');
  const tokenB = makeToken('user-b', 'session-b');
  const values = new Map([['leamjobs_access_token', tokenA]]);
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key) => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, String(value)),
        removeItem: (key) => values.delete(key),
      },
      setInterval,
      clearInterval,
    },
  });
  setActiveAuthToken(tokenA);

  let resolveRefresh;
  let refreshStarted;
  const started = new Promise((resolve) => { refreshStarted = resolve; });
  globalThis.fetch = async (url) => {
    if (isRefreshUrl(url)) {
      refreshStarted();
      return new Promise((resolve) => { resolveRefresh = resolve; });
    }
    return jsonResponse(401, { message: 'Expired' });
  };

  const pendingRequest = request({ method: 'GET', endpoint: '/seeker/profile', token: tokenA });
  await started;
  values.set('leamjobs_access_token', tokenB);
  setActiveAuthToken(tokenB);
  resolveRefresh(jsonResponse(200, { token: refreshedTokenA }));

  const result = await pendingRequest;
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'AUTH_CONTEXT_CHANGED');
  assert.equal(getActiveAuthToken(), tokenB);
  assert.equal(values.get('leamjobs_access_token'), tokenB);
});

test('an inactive tab can synchronize to the latest shared account token on resume', () => {
  const tokenA = makeToken('user-a', 'session-a');
  const tokenB = makeToken('user-b', 'session-b');
  const values = new Map([['leamjobs_access_token', tokenB]]);
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key) => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, String(value)),
        removeItem: (key) => values.delete(key),
      },
      setInterval,
      clearInterval,
    },
  });
  setActiveAuthToken(tokenA);

  const synchronizedToken = synchronizeActiveAuthToken();

  assert.equal(synchronizedToken, tokenB);
  assert.equal(getActiveAuthToken(), tokenB);
});

test('a stale-account 401 cannot refresh after a new account login starts', async () => {
  const tokenA = makeToken('user-a', 'session-a');
  const tokenB = makeToken('user-b', 'session-b');
  setActiveAuthToken(tokenA);
  let resolveLogin;
  let refreshCalls = 0;

  globalThis.fetch = async (url) => {
    if (String(url).endsWith('/auth/login')) {
      return new Promise((resolve) => {
        resolveLogin = resolve;
      });
    }
    if (isRefreshUrl(url)) {
      refreshCalls += 1;
      return jsonResponse(200, { token: tokenA });
    }
    return jsonResponse(401, { message: 'Invalid authentication token' });
  };

  const loginRequest = request({
    method: 'POST',
    endpoint: '/auth/login',
    credentials: 'include',
    body: { email: 'user-b@example.com', password: 'password' },
  });
  await new Promise((resolve) => setImmediate(resolve));

  const oldAccountRequest = request({
    method: 'GET',
    endpoint: '/seeker/profile',
    token: tokenA,
  });
  await new Promise((resolve) => setImmediate(resolve));
  resolveLogin(jsonResponse(200, { token: tokenB, user: { id: 'user-b' } }));

  const [loginResult, oldRequestResult] = await Promise.all([loginRequest, oldAccountRequest]);

  assert.equal(loginResult.ok, true);
  assert.equal(oldRequestResult.ok, false);
  assert.equal(oldRequestResult.error.code, 'AUTH_CONTEXT_CHANGED');
  assert.equal(refreshCalls, 0);
  assert.equal(getActiveAuthToken(), tokenB);
});

test('an expired or revoked session clears the active access token after one failed refresh', async () => {
  const token = makeToken('user-a', 'session-a');
  setActiveAuthToken(token);
  let refreshCalls = 0;
  let protectedCalls = 0;
  globalThis.fetch = async (url) => {
    if (isRefreshUrl(url)) {
      refreshCalls += 1;
      return jsonResponse(401, { message: 'Invalid authentication token' });
    }
    protectedCalls += 1;
    return jsonResponse(401, { message: 'Invalid authentication token' });
  };

  const result = await request({ method: 'GET', endpoint: '/seeker/profile', token });

  assert.equal(result.ok, false);
  assert.equal(result.status, 401);
  assert.equal(refreshCalls, 1);
  assert.equal(protectedCalls, 1);
  assert.equal(getActiveAuthToken(), null);
});

test('an account switch while a response body is being read discards the old account data', async () => {
  const tokenA = makeToken('user-a', 'session-a');
  const tokenB = makeToken('user-b', 'session-b');
  setActiveAuthToken(tokenA);
  let resolveBody;
  let bodyStarted;
  const started = new Promise((resolve) => { bodyStarted = resolve; });
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: new Headers(),
    json: () => {
      bodyStarted();
      return new Promise((resolve) => { resolveBody = resolve; });
    },
  });

  const pendingRequest = request({ method: 'GET', endpoint: '/seeker/profile', token: tokenA });
  await started;
  setActiveAuthToken(tokenB);
  resolveBody({ profile: 'account-a-data' });

  const result = await pendingRequest;

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'AUTH_CONTEXT_CHANGED');
  assert.equal(getActiveAuthToken(), tokenB);
});

test('a late login response cannot replace a different account selected while the response is pending', async () => {
  const tokenA = makeToken('user-a', 'session-a');
  const tokenB = makeToken('user-b', 'session-b');
  const values = new Map([['leamjobs_access_token', tokenA]]);
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key) => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, String(value)),
        removeItem: (key) => values.delete(key),
      },
      setInterval,
      clearInterval,
    },
  });
  setActiveAuthToken(tokenA);
  let resolveLogin;
  let loginStarted;
  const started = new Promise((resolve) => { loginStarted = resolve; });
  globalThis.fetch = async () => {
    loginStarted();
    return new Promise((resolve) => { resolveLogin = resolve; });
  };

  const pendingLogin = request({
    method: 'POST',
    endpoint: '/auth/login',
    credentials: 'include',
    body: { email: 'account-a@example.com', password: 'password' },
  });
  await started;
  values.set('leamjobs_access_token', tokenB);
  setActiveAuthToken(tokenB);
  resolveLogin(jsonResponse(200, {
    token: tokenA,
    user: { id: 'user-a', role: 'SEEKER' },
  }));

  const result = await pendingLogin;

  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'AUTH_CONTEXT_CHANGED');
  assert.equal(getActiveAuthToken(), tokenB);
  assert.equal(values.get('leamjobs_access_token'), tokenB);
});

test('a successful login commits its access token to shared storage before returning', async () => {
  const token = makeToken('user-a', 'session-a');
  const values = new Map();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key) => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, String(value)),
        removeItem: (key) => values.delete(key),
      },
      setInterval,
      clearInterval,
    },
  });
  setActiveAuthToken(null);
  globalThis.fetch = async () => jsonResponse(200, {
    token,
    user: { id: 'user-a', role: 'SEEKER' },
  });

  const result = await request({
    method: 'POST',
    endpoint: '/auth/login',
    credentials: 'include',
    body: { email: 'account-a@example.com', password: 'password' },
  });

  assert.equal(result.ok, true);
  assert.equal(values.get('leamjobs_access_token'), token);
  assert.equal(getActiveAuthToken(), token);
});
