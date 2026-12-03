import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createAuthCoordinator } from '../src/services/authCoordination.ts';

const originalWindow = globalThis.window;
const originalNavigator = globalThis.navigator;
const originalBroadcastChannel = globalThis.BroadcastChannel;
const storageValues = new Map();
const channels = new Set();
let lockTail = Promise.resolve();

const localStorage = {
  getItem(key) {
    return storageValues.has(key) ? storageValues.get(key) : null;
  },
  setItem(key, value) {
    storageValues.set(key, String(value));
  },
  removeItem(key) {
    storageValues.delete(key);
  },
};

class SharedBroadcastChannel {
  constructor(name) {
    this.name = name;
    this.listeners = new Set();
    channels.add(this);
  }

  addEventListener(type, listener) {
    if (type === 'message') this.listeners.add(listener);
  }

  postMessage(data) {
    for (const channel of channels) {
      if (channel !== this && channel.name === this.name) {
        queueMicrotask(() => channel.listeners.forEach((listener) => listener({ data })));
      }
    }
  }

  close() {
    channels.delete(this);
    this.listeners.clear();
  }
}

const installBrowser = () => {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage,
      addEventListener() {},
      removeEventListener() {},
      setInterval,
      clearInterval,
    },
  });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      locks: {
        request: async (_name, _options, operation) => {
          const previous = lockTail;
          let release;
          lockTail = new Promise((resolve) => { release = resolve; });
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
  Object.defineProperty(globalThis, 'BroadcastChannel', {
    configurable: true,
    value: SharedBroadcastChannel,
  });
};

const resetBrowser = () => {
  storageValues.clear();
  channels.forEach((channel) => channel.close());
  lockTail = Promise.resolve();
};

afterEach(() => {
  resetBrowser();
  Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: originalNavigator });
  Object.defineProperty(globalThis, 'BroadcastChannel', { configurable: true, value: originalBroadcastChannel });
});

test('Tab B login waits for Tab A refresh and remains the final selected account', async () => {
  installBrowser();
  const tabA = createAuthCoordinator();
  const tabB = createAuthCoordinator();
  localStorage.setItem('leamjobs_access_token', 'account-a-token');
  const cookies = new Map();
  let releaseRefresh;
  let refreshStarted;
  const started = new Promise((resolve) => { refreshStarted = resolve; });
  const refreshGate = new Promise((resolve) => { releaseRefresh = resolve; });

  const refresh = tabA.withExclusiveLock(async () => {
    refreshStarted();
    await refreshGate;
    cookies.set('/api/auth/refresh/session-a', 'account-a-refresh-next');
    if (tabA.isCurrentRevision(tabA.getRevision())) {
      localStorage.setItem('leamjobs_access_token', 'account-a-token-next');
      tabA.advanceRevision();
    }
  });
  await started;

  let loginEntered = false;
  const login = tabB.withExclusiveLock(async () => {
    loginEntered = true;
    cookies.set('/api/auth/refresh/session-b', 'account-b-refresh');
    localStorage.setItem('leamjobs_access_token', 'account-b-token');
    tabB.advanceRevision();
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(loginEntered, false);

  releaseRefresh();
  await Promise.all([refresh, login]);

  assert.equal(loginEntered, true);
  assert.equal(localStorage.getItem('leamjobs_access_token'), 'account-b-token');
  assert.equal(cookies.get('/api/auth/refresh/session-a'), 'account-a-refresh-next');
  assert.equal(cookies.get('/api/auth/refresh/session-b'), 'account-b-refresh');
});

test('two tabs refreshing the same session serialize and only the first sends refresh', async () => {
  installBrowser();
  const tabA = createAuthCoordinator();
  const tabB = createAuthCoordinator();
  localStorage.setItem('leamjobs_access_token', 'session-a-old');
  let refreshRequests = 0;

  const refreshInTab = (tab) => tab.withExclusiveLock(async () => {
    if (localStorage.getItem('leamjobs_access_token') !== 'session-a-old') return;
    refreshRequests += 1;
    await new Promise((resolve) => setTimeout(resolve, 5));
    localStorage.setItem('leamjobs_access_token', 'session-a-next');
    tab.advanceRevision();
  });

  await Promise.all([refreshInTab(tabA), refreshInTab(tabB)]);

  assert.equal(refreshRequests, 1);
  assert.equal(localStorage.getItem('leamjobs_access_token'), 'session-a-next');
});

test('fails closed when Web Locks are unavailable instead of relying on a racy storage lock', async () => {
  installBrowser();
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {},
  });
  const coordinator = createAuthCoordinator();
  let operationEntered = false;

  await assert.rejects(
    coordinator.withExclusiveLock(async () => { operationEntered = true; }),
    /could not safely coordinate authentication across browser tabs/i,
  );
  assert.equal(operationEntered, false);
});

test('a late refresh response cannot restore Account A after Account B changes the shared revision', async () => {
  installBrowser();
  const tabA = createAuthCoordinator();
  const tabB = createAuthCoordinator();
  localStorage.setItem('leamjobs_access_token', 'account-a-token');
  const responseRevision = tabA.getRevision();
  const cookies = new Map();

  localStorage.setItem('leamjobs_access_token', 'account-b-token');
  tabB.advanceRevision();
  cookies.set('/api/auth/refresh/session-a', 'account-a-rotated-cookie');

  if (tabA.isCurrentRevision(responseRevision)) {
    localStorage.setItem('leamjobs_access_token', 'account-a-refreshed-token');
    tabA.advanceRevision();
  }

  assert.equal(localStorage.getItem('leamjobs_access_token'), 'account-b-token');
  assert.equal(cookies.get('/api/auth/refresh/session-a'), 'account-a-rotated-cookie');
});

test('tabs receive shared-session updates and can resynchronize after becoming inactive', async () => {
  installBrowser();
  const inactiveTab = createAuthCoordinator();
  const activeTab = createAuthCoordinator();
  const observedTokens = [];
  const unsubscribeActive = activeTab.subscribe(() => {});
  const unsubscribe = inactiveTab.subscribe(() => {
    observedTokens.push(localStorage.getItem('leamjobs_access_token'));
  });

  localStorage.setItem('leamjobs_access_token', 'account-b-token');
  activeTab.advanceRevision();
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(observedTokens, ['account-b-token']);
  assert.equal(localStorage.getItem('leamjobs_access_token'), 'account-b-token');
  unsubscribe();
  unsubscribeActive();
});

test('logout notification clears the same browser session without touching another device session', async () => {
  installBrowser();
  const tabA = createAuthCoordinator();
  const tabB = createAuthCoordinator();
  const deviceCookies = new Map([
    ['/api/auth/refresh/session-a', 'account-a-cookie'],
    ['/api/auth/refresh/session-b-device', 'independent-device-cookie'],
  ]);
  localStorage.setItem('leamjobs_access_token', 'account-a-token');
  let tabBToken = localStorage.getItem('leamjobs_access_token');
  const unsubscribeA = tabA.subscribe(() => {});
  const unsubscribe = tabB.subscribe(() => {
    tabBToken = localStorage.getItem('leamjobs_access_token');
  });

  deviceCookies.delete('/api/auth/refresh/session-a');
  localStorage.removeItem('leamjobs_access_token');
  tabA.advanceRevision();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(tabBToken, null);
  assert.equal(deviceCookies.has('/api/auth/refresh/session-a'), false);
  assert.equal(deviceCookies.get('/api/auth/refresh/session-b-device'), 'independent-device-cookie');
  unsubscribe();
  unsubscribeA();
});
