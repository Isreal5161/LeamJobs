const LOCK_NAME = 'leamjobs-auth-session';
const REVISION_STORAGE_KEY = 'leamjobs_auth_revision';
const CHANNEL_NAME = 'leamjobs-auth-session';

export type AuthCoordinationEvent = { revision: number };
type AuthCoordinationListener = (event: AuthCoordinationEvent) => void;

const readStoredRevision = () => {
  if (typeof window === 'undefined') return 0;
  const parsed = Number(window.localStorage.getItem(REVISION_STORAGE_KEY) || '0');
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
};

export function createAuthCoordinator() {
  const listeners = new Set<AuthCoordinationListener>();
  let channel: BroadcastChannel | null = null;
  let storageListener: ((event: StorageEvent) => void) | null = null;
  let localLockTail = Promise.resolve();

  const dispatch = (event: AuthCoordinationEvent) => {
    listeners.forEach((listener) => listener(event));
  };

  const startListening = () => {
    if (typeof window === 'undefined' || storageListener) return;
    if (typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel(CHANNEL_NAME);
      channel.addEventListener('message', (message: MessageEvent<AuthCoordinationEvent>) => {
        if (Number.isSafeInteger(message.data?.revision)) {
          dispatch({ revision: readStoredRevision() });
        }
      });
    }
    storageListener = (event) => {
      if (event.key === REVISION_STORAGE_KEY) dispatch({ revision: readStoredRevision() });
    };
    window.addEventListener('storage', storageListener);
  };

  const stopListening = () => {
    if (typeof window !== 'undefined' && storageListener) {
      window.removeEventListener('storage', storageListener);
    }
    storageListener = null;
    channel?.close();
    channel = null;
  };

  const getRevision = () => readStoredRevision();
  const isCurrentRevision = (revision: number) => getRevision() === revision;

  const advanceRevision = () => {
    if (typeof window === 'undefined') return 0;
    const revision = readStoredRevision() + 1;
    window.localStorage.setItem(REVISION_STORAGE_KEY, String(revision));
    channel?.postMessage({ revision });
    return revision;
  };

  const subscribe = (listener: AuthCoordinationListener) => {
    listeners.add(listener);
    startListening();
    return () => {
      listeners.delete(listener);
      if (!listeners.size) stopListening();
    };
  };

  const withExclusiveLock = <T>(operation: () => Promise<T>): Promise<T> => {
    const queued = localLockTail.then(async () => {
      if (typeof navigator !== 'undefined' && navigator.locks?.request) {
        return navigator.locks.request(LOCK_NAME, { mode: 'exclusive' }, operation);
      }
      if (typeof window === 'undefined') return operation();
      throw new Error('We could not safely coordinate authentication across browser tabs. Please update your browser and retry.');
    });
    localLockTail = queued.then(() => undefined, () => undefined);
    return queued;
  };

  return {
    advanceRevision,
    close: stopListening,
    getRevision,
    isCurrentRevision,
    subscribe,
    withExclusiveLock,
  };
}

export const authCoordinator = createAuthCoordinator();
