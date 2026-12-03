import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  getActiveAuthToken,
  clearAuthSessionIfCurrent,
  logoutAuthSession,
  request,
  isSameAuthSession,
  synchronizeActiveAuthToken,
  subscribeToAuthCoordination,
  subscribeToAuthToken,
  withAuthCoordinationLock,
} from '../services/api';

export type AuthRole = 'SEEKER' | 'EMPLOYER' | 'ADMIN';

export type AuthUser = {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  phone?: string;
  role: AuthRole;
  isActive?: boolean;
  isVerified?: boolean;
  createdAt?: string;
};

type AuthContextValue = {
  user: AuthUser | null;
  token: string | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  authBootstrapError: string | null;
  retryAuthBootstrap: () => void;
  login: (email: string, password: string, requestedRole?: AuthRole) => Promise<AuthUser>;
  setAuthenticatedSession: (token: string, user: AuthUser) => Promise<void>;
  logout: () => Promise<void>;
};

export class EmailVerificationRequiredError extends Error {
  readonly code = 'EMAIL_VERIFICATION_REQUIRED';

  constructor() {
    super('Please verify your email address before signing in.');
    this.name = 'EmailVerificationRequiredError';
  }
}

export class AccountRoleMismatchError extends Error {
  readonly code = 'ROLE_MISMATCH';

  constructor(readonly accountRole: 'SEEKER' | 'EMPLOYER') {
    super(`This account is registered as a ${accountRole === 'SEEKER' ? 'Seeker' : 'Employer'}.`);
    this.name = 'AccountRoleMismatchError';
  }
}

const STORAGE_KEY = 'leamjobs_access_token';

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

function writeStoredToken(token: string | null) {
  if (typeof window === 'undefined') {
    return;
  }

  if (token) {
    if (window.localStorage.getItem(STORAGE_KEY) !== token) {
      window.localStorage.setItem(STORAGE_KEY, token);
    }
    return;
  }

  if (window.localStorage.getItem(STORAGE_KEY) !== null) {
    window.localStorage.removeItem(STORAGE_KEY);
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [authBootstrapError, setAuthBootstrapError] = useState<string | null>(null);
  const [bootstrapAttempt, setBootstrapAttempt] = useState(0);

  const retryAuthBootstrap = useCallback(() => {
    setAuthBootstrapError(null);
    setIsLoading(true);
    setBootstrapAttempt((attempt) => attempt + 1);
  }, []);

  const login = useCallback(async (email: string, password: string, requestedRole?: AuthRole) => {
    const result = await request<{ token: string; user: AuthUser }>({
      method: 'POST',
      endpoint: '/auth/login',
      credentials: 'include',
      body: {
        email: email.trim(),
        password,
        ...(requestedRole ? { role: requestedRole } : {}),
      },
    });

    if (!result.ok) {
      if (result.error.code === 'EMAIL_VERIFICATION_REQUIRED') {
        throw new EmailVerificationRequiredError();
      }
      if (result.error.code === 'ROLE_MISMATCH'
        && (result.error.accountRole === 'SEEKER' || result.error.accountRole === 'EMPLOYER')) {
        throw new AccountRoleMismatchError(result.error.accountRole);
      }
      throw new Error(result.error.message);
    }

    const nextToken = result.data.token;

    if (!nextToken) {
      throw new Error('Authentication token was not returned by the server.');
    }

    if (!result.data.user?.id || !result.data.user.role) {
      throw new Error('The server returned an incomplete user profile.');
    }

    return withAuthCoordinationLock(async () => {
      const activeToken = synchronizeActiveAuthToken();
      if (!isSameAuthSession(nextToken, activeToken)) {
        throw new Error('Your account changed while signing in. Please retry.');
      }
      setAuthBootstrapError(null);
      setToken(activeToken);
      setUser(result.data.user);
      return result.data.user;
    });
  }, []);

  const setAuthenticatedSession = useCallback(async (nextToken: string, nextUser: AuthUser) => {
    if (!nextToken) {
      throw new Error('Authentication token was not returned by the server.');
    }

    await withAuthCoordinationLock(async () => {
      const activeToken = synchronizeActiveAuthToken();
      if (!isSameAuthSession(nextToken, activeToken)) {
        throw new Error('Your account changed while signing in. Please retry.');
      }
      setAuthBootstrapError(null);
      setToken(activeToken);
      setUser(nextUser);
    });
  }, []);

  const logout = useCallback(async () => {
    if (!token) {
      const activeToken = synchronizeActiveAuthToken();
      if (activeToken) {
        setToken(activeToken);
        return;
      }
      setUser(null);
      setAuthBootstrapError(null);
      return;
    }

    const result = await logoutAuthSession(token);
    if (!result.ok && result.status !== 401) {
      throw new Error(`Could not securely log out. ${result.error.message || 'Please try again.'}`);
    }

    await clearAuthSessionIfCurrent(token);
    const activeToken = synchronizeActiveAuthToken();
    if (activeToken && !isSameAuthSession(token, activeToken)) return;
    setUser(null);
    setToken(null);
    setAuthBootstrapError(null);
  }, [token]);

  useEffect(() => subscribeToAuthToken((nextToken, sessionChanged) => {
    setToken(nextToken);
    writeStoredToken(nextToken);
    if (!nextToken || sessionChanged) setUser(null);
  }), []);

  useEffect(() => {
    let isMounted = true;

    const bootstrap = async () => {
      const storedToken = synchronizeActiveAuthToken();

      if (!storedToken) {
        await withAuthCoordinationLock(async () => {
          if (!isMounted) return;
          const activeToken = synchronizeActiveAuthToken();
          if (activeToken) {
            setUser(null);
            setToken(activeToken);
            setIsLoading(true);
            setBootstrapAttempt((attempt) => attempt + 1);
            return;
          }
          setToken(null);
          setUser(null);
          setIsLoading(false);
        });
        return;
      }

      const result = await request<AuthUser>({
        method: 'GET',
        endpoint: '/auth/me',
        token: storedToken,
      });

      if (!isMounted) {
        return;
      }

      await withAuthCoordinationLock(async () => {
        if (!isMounted) return;
        const activeToken = synchronizeActiveAuthToken();
        if (!isSameAuthSession(storedToken, activeToken)) {
          setUser(null);
          setToken(activeToken);
          setAuthBootstrapError(null);
          if (activeToken) {
            setIsLoading(true);
            setBootstrapAttempt((attempt) => attempt + 1);
          } else {
            setIsLoading(false);
          }
          return;
        }

        if (result.ok) {
          setAuthBootstrapError(null);
          setToken(activeToken);
          setUser(result.data);
        } else if (result.status === 401) {
          setUser(null);
          setToken(null);
          setAuthBootstrapError(null);
        } else {
          setAuthBootstrapError(result.error.message || 'Your session could not be checked. Check your connection and retry.');
        }

        setIsLoading(false);
      });
    };

    void bootstrap();

    return () => {
      isMounted = false;
    };
  }, [bootstrapAttempt]);

  useEffect(() => {
    const synchronizeSharedSession = () => {
      const currentToken = getActiveAuthToken();
      const sharedToken = synchronizeActiveAuthToken();
      if (sharedToken === currentToken) return;
      setUser(null);
      setIsLoading(true);
      setAuthBootstrapError(null);
      setBootstrapAttempt((attempt) => attempt + 1);
    };

    const handleStorageChange = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY) synchronizeSharedSession();
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') synchronizeSharedSession();
    };

    const unsubscribe = subscribeToAuthCoordination(synchronizeSharedSession);
    window.addEventListener('storage', handleStorageChange);
    window.addEventListener('pageshow', synchronizeSharedSession);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      unsubscribe();
      window.removeEventListener('storage', handleStorageChange);
      window.removeEventListener('pageshow', synchronizeSharedSession);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

  const value = useMemo<AuthContextValue>(() => ({
    user,
    token,
    isAuthenticated: Boolean(token && user),
    isLoading,
    authBootstrapError,
    retryAuthBootstrap,
    login,
    setAuthenticatedSession,
    logout,
  }), [login, logout, setAuthenticatedSession, token, user, isLoading, authBootstrapError, retryAuthBootstrap]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);

  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }

  return context;
}
