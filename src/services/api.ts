import type { CVData, CVTemplateId } from '../components/cv-templates/CVTemplateRenderer';
import { errorContextForEndpoint, getPublicAccountRole, getUserFacingError, normalizeApiError, type UserFacingErrorContext } from '../utils/userFacingError';
import { parseCurrentAdminPermissionsResponse, type CurrentAdminPermissions } from '../utils/adminNavigation.js';
import { authCoordinator, type AuthCoordinationEvent } from './authCoordination';

export const API_BASE_URL = (import.meta.env?.VITE_API_BASE_URL || 'https://leamjobs.com/api').replace(/\/$/, '');
export const PROFILE_IMAGE_UPDATED_EVENT = 'leamjobs-profile-image-updated';

type AuthTokenListener = (token: string | null, sessionChanged: boolean) => void;
type AuthRefreshResult = { token: string } | { failure: ApiFailure };

let activeAccessToken: string | null = null;
let activeSessionIdentity: string | null = null;
const authTokenListeners = new Set<AuthTokenListener>();
const AUTH_ACCESS_TOKEN_STORAGE_KEY = 'leamjobs_access_token';
const refreshAttemptIds = new Map<string, string>();
const refreshAttemptStorageKey = (sessionId: string) => `leamjobs_refresh_attempt_${sessionId}`;

const createRefreshAttemptId = () => {
  const cryptoApi = globalThis.crypto;
  if (typeof cryptoApi?.randomUUID === 'function') return cryptoApi.randomUUID();
  const bytes = new Uint8Array(16);
  if (typeof cryptoApi?.getRandomValues === 'function') {
    cryptoApi.getRandomValues(bytes);
  } else {
    bytes.forEach((_, index) => { bytes[index] = Math.floor(Math.random() * 256); });
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((value) => value.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

const getRefreshAttemptId = (sessionId: string) => {
  const storageKey = refreshAttemptStorageKey(sessionId);
  if (typeof window !== 'undefined') {
    try {
      const stored = window.localStorage.getItem(storageKey);
      if (stored && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(stored)) {
        return stored;
      }
      const attemptId = createRefreshAttemptId();
      window.localStorage.setItem(storageKey, attemptId);
      refreshAttemptIds.set(sessionId, attemptId);
      return attemptId;
    } catch {
      const existing = refreshAttemptIds.get(sessionId);
      if (existing) return existing;
    }
  }
  const attemptId = refreshAttemptIds.get(sessionId) ?? createRefreshAttemptId();
  refreshAttemptIds.set(sessionId, attemptId);
  return attemptId;
};

const clearRefreshAttemptId = (sessionId: string) => {
  refreshAttemptIds.delete(sessionId);
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(refreshAttemptStorageKey(sessionId));
  } catch {
    return;
  }
};

const readSharedAccessToken = () => {
  if (typeof window === 'undefined') return activeAccessToken;
  return window.localStorage.getItem(AUTH_ACCESS_TOKEN_STORAGE_KEY);
};

const sessionIdentityForToken = (token: string | null) => {
  if (!token) return null;
  try {
    const encodedPayload = token.split('.')[1];
    if (!encodedPayload) return null;
    const base64Payload = encodedPayload.replace(/-/g, '+').replace(/_/g, '/');
    const paddedPayload = base64Payload.padEnd(Math.ceil(base64Payload.length / 4) * 4, '=');
    const payload = JSON.parse(atob(paddedPayload)) as { sub?: unknown; sid?: unknown };
    return typeof payload.sub === 'string' && typeof payload.sid === 'string'
      ? `${payload.sub}:${payload.sid}`
      : null;
  } catch {
    return null;
  }
};

export function setActiveAuthToken(token: string | null, options: { broadcast?: boolean } = {}) {
  if (token === activeAccessToken) return;
  const nextIdentity = sessionIdentityForToken(token);
  const sessionChanged = nextIdentity !== activeSessionIdentity;
  activeAccessToken = token;
  activeSessionIdentity = nextIdentity;
  authTokenListeners.forEach((listener) => listener(token, sessionChanged));
  if (options.broadcast !== false) authCoordinator.advanceRevision();
}

export function subscribeToAuthToken(listener: AuthTokenListener) {
  authTokenListeners.add(listener);
  return () => {
    authTokenListeners.delete(listener);
  };
}

export function subscribeToAuthCoordination(listener: (event: AuthCoordinationEvent) => void) {
  return authCoordinator.subscribe(listener);
}

export async function clearAuthSessionIfCurrent(token: string, lockAlreadyHeld = false) {
  const clearUnderLock = async () => {
    synchronizeActiveAuthToken();
    const identity = sessionIdentityForToken(token);
    if (!identity || identity !== activeSessionIdentity) return false;
    if (typeof window !== 'undefined'
      && window.localStorage.getItem(AUTH_ACCESS_TOKEN_STORAGE_KEY) !== null) {
      window.localStorage.removeItem(AUTH_ACCESS_TOKEN_STORAGE_KEY);
    }
    setActiveAuthToken(null);
    return true;
  };

  if (lockAlreadyHeld) return clearUnderLock();
  return authCoordinator.withExclusiveLock(clearUnderLock);
}

export const synchronizeActiveAuthToken = () => {
  const sharedToken = readSharedAccessToken();
  if (sharedToken !== activeAccessToken) setActiveAuthToken(sharedToken, { broadcast: false });
  return sharedToken;
};

export function getActiveAuthToken() {
  return activeAccessToken;
}

export function isSameAuthSession(firstToken: string | null, secondToken: string | null) {
  const firstIdentity = sessionIdentityForToken(firstToken);
  return firstIdentity !== null && firstIdentity === sessionIdentityForToken(secondToken);
}

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export type ApiRequestOptions = {
  method: HttpMethod;
  endpoint: string;
  body?: unknown;
  token?: string;
  signal?: AbortSignal;
  credentials?: RequestCredentials;
  headers?: HeadersInit;
  errorContext?: UserFacingErrorContext;
};

export type ApiSuccess<T> = {
  ok: true;
  status: number;
  data: T;
};

export type ApiFailure = {
  ok: false;
  status: number;
  error: {
    message: string;
    code?: string;
    accountRole?: 'SEEKER' | 'EMPLOYER';
    details?: unknown;
    fieldErrors?: Record<string, string>;
    retryAfterSeconds?: number | null;
    retryAfterHeader?: string | null;
  };
};

export const parseRetryAfterHeader = (retryAfterHeader?: string | null): number | null => {
  if (!retryAfterHeader) return null;

  const trimmed = retryAfterHeader.trim();
  if (!trimmed) return null;

  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds);
  }

  const parsedDate = Date.parse(trimmed);
  if (Number.isNaN(parsedDate)) {
    return null;
  }

  const remainingSeconds = Math.max(0, Math.round((parsedDate - Date.now()) / 1000));
  return remainingSeconds;
};

const normalizeResponseFailure = async (
  response: Response,
  endpoint: string,
  errorContext?: UserFacingErrorContext,
  parsedBody?: unknown,
  fallbackMessage?: string,
): Promise<ApiFailure> => {
  const data = parsedBody === undefined ? await response.json().catch(() => undefined) : parsedBody;
  const errorData = typeof data === 'object' && data !== null
    ? data as { message?: string; errors?: unknown; error?: { message?: string; code?: string; details?: unknown } }
    : undefined;
  const retryAfterHeader = response.headers.get('Retry-After');
  const retryAfterSeconds = parseRetryAfterHeader(retryAfterHeader);
  const normalizedError = normalizeApiError({
    status: response.status,
    message: errorData?.message ?? errorData?.error?.message ?? fallbackMessage,
    code: response.status === 429 ? 'RATE_LIMITED' : errorData?.error?.code,
    details: errorData?.errors,
    context: errorContext ?? errorContextForEndpoint(endpoint),
  });
  const safeDetails = normalizedError.fieldErrors
    ? Object.entries(normalizedError.fieldErrors).map(([field, message]) => ({ field, message }))
    : undefined;
  const rateLimitMessage = response.status !== 429 || retryAfterSeconds === null
    ? normalizedError.message
    : retryAfterSeconds < 60
      ? `Too many requests. Please try again in about ${Math.max(1, retryAfterSeconds)} second${retryAfterSeconds === 1 ? '' : 's'}.`
      : `Too many requests. Please try again in about ${Math.ceil(retryAfterSeconds / 60)} minute${retryAfterSeconds >= 120 ? 's' : ''}.`;

  return {
    ok: false,
    status: response.status,
    error: {
      ...normalizedError,
      message: rateLimitMessage,
      details: safeDetails,
      retryAfterSeconds,
      retryAfterHeader,
    },
  };
};

const authContextChangedFailure: ApiFailure = {
  ok: false,
  status: 0,
  error: {
    code: 'AUTH_CONTEXT_CHANGED',
    message: 'Your account changed while this request was in progress. Please retry it.',
  },
};

const refreshableEndpoint = (endpoint: string) => {
  const path = endpoint.split('?')[0];
  return ![
    '/auth/login',
    '/auth/register',
    '/auth/refresh',
    '/auth/forgot-password',
    '/auth/reset-password',
    '/auth/verify-email',
    '/auth/verify-email/resend',
    '/auth/google',
    '/auth/admin-invitations/accept',
  ].some((blockedPath) => path === blockedPath || path.startsWith(`${blockedPath}/`));
};

const sessionIssuingEndpoint = (endpoint: string) => {
  const path = endpoint.split('?')[0];
  return path === '/auth/login'
    || path === '/auth/verify-email'
    || path === '/auth/google/complete'
    || path === '/auth/google/complete/verify-email';
};

const sessionMutatingEndpoint = (endpoint: string) => endpoint.split('?')[0] === '/auth/logout';

const sessionIdForIdentity = (identity: string | null) => identity?.slice(identity.lastIndexOf(':') + 1) || null;

const withAuthOperationLock = <T>(operation: () => Promise<T>) => authCoordinator.withExclusiveLock(operation);

export function withAuthCoordinationLock<T>(operation: () => Promise<T>) {
  return withAuthOperationLock(operation);
}

const isCurrentAuthResponse = (token: string, status: number) => {
  synchronizeActiveAuthToken();
  return isSameAuthSession(token, activeAccessToken)
    || (status === 401 && activeAccessToken === null);
};

const performRefresh = async (
  expectedIdentity: string | null,
  expectedRevision: number,
): Promise<AuthRefreshResult> => {
  const sessionId = sessionIdForIdentity(expectedIdentity);
  if (!sessionId) return { failure: authContextChangedFailure };
  const rotationId = getRefreshAttemptId(sessionId);

  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}/auth/refresh/${encodeURIComponent(sessionId)}`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'X-Refresh-Request': '1',
        'X-Refresh-Attempt': rotationId,
        'Content-Type': 'application/json',
      },
      body: '{}',
    });
  } catch (error) {
    return {
      failure: {
        ok: false,
        status: 0,
        error: getUserFacingError(error, 'auth'),
      },
    };
  }

  if (!response.ok) {
    const failure = await normalizeResponseFailure(response, '/auth/refresh', 'auth');
    if (response.status === 401 || response.status === 409) clearRefreshAttemptId(sessionId);
    return { failure };
  }

  const data = await response.json().catch(() => undefined) as { token?: unknown } | undefined;
  if (typeof data?.token !== 'string' || !data.token) {
    return {
      failure: {
        ok: false,
        status: 502,
        error: { code: 'INVALID_REFRESH_RESPONSE', message: 'Your session could not be refreshed. Please retry.' },
      },
    };
  }

  clearRefreshAttemptId(sessionId);
  const nextIdentity = sessionIdentityForToken(data.token);
  const sharedToken = synchronizeActiveAuthToken();
  const currentIdentity = sessionIdentityForToken(sharedToken);
  if (!nextIdentity || (expectedIdentity && nextIdentity !== expectedIdentity)) {
    return { failure: authContextChangedFailure };
  }
  if (expectedIdentity && currentIdentity !== expectedIdentity) {
    return { failure: authContextChangedFailure };
  }

  if (!authCoordinator.isCurrentRevision(expectedRevision)) {
    if (sharedToken && currentIdentity === expectedIdentity) return { token: sharedToken };
    return { failure: authContextChangedFailure };
  }

  if (typeof window !== 'undefined' && window.localStorage.getItem(AUTH_ACCESS_TOKEN_STORAGE_KEY) !== data.token) {
    window.localStorage.setItem(AUTH_ACCESS_TOKEN_STORAGE_KEY, data.token);
  }
  setActiveAuthToken(data.token);
  return { token: data.token };
};

const refreshAccessToken = async (
  expectedIdentity: string | null,
  failedToken: string,
  lockAlreadyHeld = false,
): Promise<AuthRefreshResult> => {
  const refreshUnderLock = async (): Promise<AuthRefreshResult> => {
    const sharedToken = synchronizeActiveAuthToken();
    const sharedIdentity = sessionIdentityForToken(sharedToken);
    if (expectedIdentity && sharedIdentity !== expectedIdentity) {
      return { failure: authContextChangedFailure };
    }

    if (sharedToken && sharedToken !== failedToken && sharedIdentity === expectedIdentity) {
      return { token: sharedToken };
    }

    return performRefresh(expectedIdentity, authCoordinator.getRevision());
  };

  if (lockAlreadyHeld) return refreshUnderLock();
  return withAuthOperationLock(refreshUnderLock);
};

type AuthenticatedFetchResult = {
  response?: Response;
  failure?: ApiFailure;
};

const fetchWithSessionRefresh = async (
  endpoint: string,
  init: RequestInit,
  token?: string,
  authOperationLockHeld = false,
): Promise<AuthenticatedFetchResult> => {
  synchronizeActiveAuthToken();
  const requestIdentity = sessionIdentityForToken(token ?? null);
  if (token && (!requestIdentity || requestIdentity !== activeSessionIdentity)) {
    return { failure: authContextChangedFailure };
  }

  const send = async (accessToken?: string) => {
    const headers = new Headers(init.headers);
    if (accessToken) headers.set('Authorization', `Bearer ${accessToken}`);
    return fetch(`${API_BASE_URL}${endpoint}`, { ...init, headers });
  };

  try {
    let response = await send(
      token && requestIdentity && requestIdentity === activeSessionIdentity && activeAccessToken
        ? activeAccessToken
        : token,
    );

    if (response.status === 401 && token && requestIdentity && refreshableEndpoint(endpoint)) {
      synchronizeActiveAuthToken();
      const refreshResult = await refreshAccessToken(requestIdentity, token, authOperationLockHeld);
      if ('token' in refreshResult) {
        synchronizeActiveAuthToken();
        if (activeSessionIdentity !== requestIdentity) {
          return { failure: authContextChangedFailure };
        }
        response = await send(refreshResult.token);
      } else if (refreshResult.failure.status !== 401) {
        return { failure: refreshResult.failure };
      }
    }

    synchronizeActiveAuthToken();
    if (token && requestIdentity !== activeSessionIdentity) {
      return { failure: authContextChangedFailure };
    }

    if (response.status === 401 && token && requestIdentity) {
      await clearAuthSessionIfCurrent(token, authOperationLockHeld);
    }

    return { response };
  } catch (error) {
    return {
      failure: {
        ok: false,
        status: 0,
        error: getUserFacingError(error, errorContextForEndpoint(endpoint)),
      },
    };
  }
};

export const getAiRateLimitCopy = (retryAfterSeconds?: number | null) => {
  const normalized = typeof retryAfterSeconds === 'number' && Number.isFinite(retryAfterSeconds) && retryAfterSeconds >= 0
    ? retryAfterSeconds
    : 900;

  const seconds = Math.max(1, Math.ceil(normalized));
  const minutes = Math.max(1, Math.ceil(seconds / 60));

  return {
    title: 'AI assistance temporarily unavailable',
    description: 'You\'ve reached the maximum number of AI assistance requests for this 15-minute period.',
    detail: retryAfterSeconds !== null && retryAfterSeconds !== undefined && retryAfterSeconds >= 0
      ? `Please try again in about ${minutes} minute${minutes === 1 ? '' : 's'}.`
      : 'Please try again in about 15 minutes.',
  };
};

export const isAiRateLimitError = (status: number, error?: { code?: string; message?: string; retryAfterSeconds?: number | null }) => {
  if (status !== 429) return false;
  const code = String(error?.code ?? '').toUpperCase();
  const message = String(error?.message ?? '').toLowerCase();
  return code === 'RATE_LIMITED' || code === 'AI_RATE_LIMITED' || /rate limit|too many requests/i.test(message);
};

export type ApiResponse<T> = ApiSuccess<T> | ApiFailure;

export type FreelancePaymentCapabilities = {
  enabled: boolean;
  contractFundingEnabled: boolean;
  escrowReleaseEnabled: boolean;
  withdrawalsEnabled: boolean;
  usdWithdrawalsEnabled: boolean;
  usdWalletProvisioningEnabled: boolean;
  usdCollectionEnabled: boolean;
  usdCollectionUnavailableReason: string;
  usdWithdrawalRoutes: { country: string; currency: 'USD'; provider: string }[];
  usdWithdrawalUnavailableReason: string;
  crossCurrencySettlementRoutes: { sourceCurrency: 'NGN' | 'USD'; destinationCurrency: 'NGN' | 'USD' }[];
  crossCurrencySettlementUnavailableReason: string;
};

export function getFreelancePaymentCapabilities() {
  return request<{ success: true; data: FreelancePaymentCapabilities }>({
    method: 'GET',
    endpoint: '/public/capabilities/freelance-payments',
  });
}

export type PagePagination = {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
};

export type NotificationActor = {
  id: string;
  firstName: string | null;
  lastName: string | null;
};

export type AppNotification = {
  id: string;
  recipientUserId: string;
  actorUserId: string | null;
  actor: NotificationActor | null;
  type: 'INFO' | 'SUCCESS' | 'WARNING' | 'ALERT';
  category: 'GENERAL' | 'JOB' | 'APPLICATION' | 'MESSAGE' | 'INVITATION' | 'SUBSCRIPTION' | 'CONTRACT' | 'PAYMENT' | 'ADMIN';
  eventKey: string;
  title: string;
  message: string;
  link: string | null;
  metadata: Record<string, unknown> | null;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type NotificationListResponse = {
  success: true;
  data: {
    notifications: AppNotification[];
    unreadCount: number;
    nextCursor: string | null;
  };
};

export type NotificationReadResponse = {
  success: true;
  data: { notification: AppNotification };
};

export type EmailPreferences = {
  marketingEmailsEnabled: boolean;
  transactionalEmailsEnabled: true;
};

export type LegalAcceptanceStatus = {
  terms: { version: string; acceptedAt: string | null };
  privacy: { version: string; acceptedAt: string | null };
};

export type SeekerDashboardProfile = {
  id: string;
  firstName: string;
  lastName: string;
  fullName: string;
  phone?: string | null;
  professionalTitle?: string | null;
  location?: string | null;
  bio?: string | null;
  skills: string[];
  resume: { url: string } | null;
  profileCompletion: number;
};

export type SeekerDashboardApplication = {
  id: string;
  jobTitle: string;
  companyName: string | null;
  status: string;
  appliedAt: string;
};

export type SeekerDashboardJob = {
  id: string;
  employerId: string;
  title: string;
  description: string;
  location: string;
  department?: string | null;
  workArrangement?: string | null;
  engagementType?: 'MONTHLY' | 'CONTRACT' | 'FREELANCE';
  jobType: string;
  skills: string[];
  requirements: string[] | Record<string, unknown> | null;
  responsibilities: string[];
  benefits: string[];
  applicationDeadline?: string | null;
  company: {
    name: string;
    description: string | null;
    website: string | null;
    industry: string | null;
    size: string | null;
    location: string | null;
    logoUrl: string | null;
  } | null;
  compensation: {
    type: 'EMPLOYMENT';
    engagementType: 'MONTHLY';
    salaryMin: string | null;
    salaryMax: string | null;
    currency: string;
    salaryPeriod: string;
  } | {
    type: 'CONTRACT';
    engagementType: 'CONTRACT';
    amount: string;
    salaryMin: string;
    salaryMax: string | null;
    salaryPeriod: string;
    currency: string;
    duration: string | null;
    startMode: 'IMMEDIATE' | 'SCHEDULED';
    scheduledStartDate: string | null;
    expectedCompletionDate: string | null;
  } | {
    type: 'FREELANCE';
    engagementType: 'FREELANCE';
    projectAmount: string;
    currency: string;
  } | null;
  createdAt: string;
};

export type SeekerDashboardData = {
  profile: SeekerDashboardProfile | null;
  stats: {
    appliedJobs: number;
    interviews: number;
  };
  recentApplications: SeekerDashboardApplication[];
  approvedJobs: SeekerDashboardJob[];
};

export type SeekerDashboardResponse = {
  success: true;
  data: SeekerDashboardData;
};

export type EmployerDashboardJob = {
  id: string;
  title: string;
  location: string;
  jobType: string;
  status: string;
  applicantCount: number;
  createdAt: string;
};

export type EmployerDashboardApplication = {
  id: string;
  seekerName: string;
  jobTitle: string;
  status: string;
  appliedAt: string;
};

export type EmployerDashboardData = {
  stats: {
    openRoles: number;
    newApplicants: number;
    interviews: number;
    totalApplicants: number;
  };
  pipeline: {
    applied: number;
    reviewing: number;
    shortlisted: number;
    interview: number;
    accepted: number;
  };
  recentJobs: EmployerDashboardJob[];
  recentApplications: EmployerDashboardApplication[];
};

export type EmployerDashboardResponse = {
  success: true;
  data: EmployerDashboardData;
};

export type EmployerProfile = {
  id: string;
  companyName: string;
  companyDescription: string | null;
  website: string | null;
  industry: string | null;
  companySize: string | null;
  location: string | null;
  address: string | null;
  state: string | null;
  country: string | null;
  linkedinUrl: string | null;
  twitterUrl: string | null;
  facebookUrl: string | null;
  companyLogoUrl: string | null;
};

export type EmployerProfileData = {
  profile: EmployerProfile | null;
  account: { email: string; phone?: string | null };
};

export type EmployerProfileResponse = {
  success: true;
  data: EmployerProfileData;
};

export type EmployerLogoResponse = {
  success: true;
  data: { profile: EmployerProfile };
};

export type EmployerLogoDeleteResponse = {
  success: true;
  data: { companyLogoUrl: null };
};

export type EmployerProfilePayload = {
  companyName?: string;
  companyDescription?: string | null;
  website?: string | null;
  industry?: string | null;
  companySize?: string | null;
  location?: string | null;
  address?: string | null;
  state?: string | null;
  country?: string | null;
  linkedinUrl?: string | null;
  twitterUrl?: string | null;
  facebookUrl?: string | null;
  phone?: string | null;
};

export type EmployerProfileCompletionPayload = {
  companyName: string;
  phone: string;
};

export type EmployerJob = {
  id: string;
  employerId: string;
  title: string;
  description: string;
  location: string;
  department: string | null;
  workArrangement: 'REMOTE' | 'HYBRID' | 'ONSITE' | null;
  engagementType: 'MONTHLY' | 'CONTRACT' | 'FREELANCE';
  jobType: 'NORMAL_EMPLOYMENT' | 'FREELANCE_PROJECT';
  skills: string[];
  requirements: string[] | Record<string, unknown> | null;
  responsibilities: string[];
  benefits: string[];
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CLOSED';
  applicationDeadline: string | null;
  rejectionReason: string | null;
  reviewedAt: string | null;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
  company: {
    name: string;
    description: string | null;
    website: string | null;
    industry: string | null;
    location: string | null;
    logoUrl: string | null;
  } | null;
  compensation: {
    type: 'MONTHLY';
    salaryMin: string | null;
    salaryMax: string | null;
    currency: string;
    salaryPeriod: string;
  } | {
    type: 'CONTRACT';
    amount: string;
    salaryMin: string;
    salaryMax: string | null;
    salaryPeriod: string;
    currency: string;
    duration: string | null;
    startMode: 'IMMEDIATE' | 'SCHEDULED';
    scheduledStartDate: string | null;
    expectedCompletionDate: string | null;
  } | {
    type: 'FREELANCE';
    projectAmount: string;
    currency: string;
  } | null;
  applicantCount: number;
};

export type EmployerJobsResponse = {
  success: true;
  data: { jobs: EmployerJob[]; pagination: PagePagination };
};

export type EmployerJobResponse = {
  success: true;
  data: { job: EmployerJob };
};

export type EmployerCandidate = {
  id: string;
  firstName: string;
  lastName: string;
  profile: {
    professionalTitle: string | null;
    bio: string | null;
    location: string | null;
    skills: string[];
    profilePictureUrl: string | null;
  };
  subscriptionTier: 'BASIC' | 'PROFESSIONAL' | 'PREMIUM';
  availability: SeekerAvailability;
  visibilityBoosted: boolean;
  featured: boolean;
};

export type EmployerCandidateDetails = {
  id: string;
  firstName: string;
  lastName: string;
  profile: {
    professionalTitle: string | null;
    bio: string | null;
    location: string | null;
    country: string | null;
    state: string | null;
    city: string | null;
    skills: string[];
    education: EducationItem[];
    experience: ExperienceItem[];
    certifications: CertificationItem[];
    languages: LanguageItem[];
    projects: ProjectItem[];
    linkedinUrl: string | null;
    website: string | null;
    profilePictureUrl: string | null;
    availability: SeekerAvailability;
    cvTemplate: CVTemplateId | null;
  };
  applications: {
    id: string;
    jobId: string;
    jobTitle: string;
    status: EmployerApplicationStatus;
    createdAt: string;
  }[];
};

export type EmployerCandidatesResponse = {
  success: true;
  data: {
    candidates: EmployerCandidate[];
    pagination: { limit: number; hasMore: boolean; nextCursor: string | null };
  };
};

export type EmployerCandidatesQuery = {
  limit?: number;
  cursor?: string;
  search?: string;
  location?: string;
  skill?: string;
};

export type AdminJob = {
  id: string;
  employerId: string;
  title: string;
  description: string;
  location: string;
  department: string | null;
  workArrangement: 'REMOTE' | 'HYBRID' | 'ONSITE' | null;
  engagementType: 'MONTHLY' | 'CONTRACT' | 'FREELANCE';
  jobType: 'NORMAL_EMPLOYMENT' | 'FREELANCE_PROJECT';
  skills: string[];
  requirements: string[] | Record<string, unknown> | null;
  responsibilities: string[];
  benefits: string[];
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CLOSED';
  applicationDeadline: string | null;
  rejectionReason: string | null;
  reviewedById: string | null;
  reviewedAt: string | null;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
  company: {
    name: string;
    description: string | null;
    website: string | null;
    industry: string | null;
    location: string | null;
    logoUrl: string | null;
  } | null;
  compensation: {
    type: 'MONTHLY';
    salaryMin: string | null;
    salaryMax: string | null;
    currency: string;
    salaryPeriod: string;
  } | {
    type: 'CONTRACT';
    amount: string;
    currency: string;
    duration: string | null;
    startMode: 'IMMEDIATE' | 'SCHEDULED';
    scheduledStartDate: string | null;
    expectedCompletionDate: string | null;
  } | {
    type: 'FREELANCE';
    projectAmount: string;
    currency: string;
  } | null;
  applicantCount: number;
};

export type AdminJobsResponse = {
  success: true;
  data: { jobs: AdminJob[]; pagination: PagePagination };
};

export type AdminJobResponse = {
  success: true;
  data: { job: AdminJob };
};

export type AdminUser = {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  role: 'SEEKER' | 'EMPLOYER' | 'ADMIN';
  isActive: boolean;
  isVerified: boolean;
  isAnonymized: boolean;
  lastLogin: string | null;
  createdAt: string;
  profile: {
    location: string | null;
    professionalTitle: string | null;
    companyName: string | null;
  } | null;
};

export type AdminUsersQuery = {
  page?: number;
  limit?: number;
  search?: string;
  role?: AdminUser['role'];
  status?: 'ACTIVE' | 'INACTIVE' | 'VERIFIED' | 'UNVERIFIED' | 'ALL';
  sortBy?: 'createdAt' | 'lastLogin' | 'name';
  sortOrder?: 'asc' | 'desc';
};

export type AdminUsersResponse = {
  success: true;
  data: {
    users: AdminUser[];
    pagination: { page: number; limit: number; total: number; pages: number };
  };
};

export type EmployerApplicationStatus = 'APPLIED' | 'REVIEWING' | 'SHORTLISTED' | 'INTERVIEW' | 'REJECTED' | 'ACCEPTED' | 'PAYMENT_PENDING' | 'WITHDRAWN';

export type InterviewMethod = 'LEAMJOBS' | 'WHATSAPP' | 'VIDEO' | 'PHONE' | 'IN_PERSON' | 'OTHER';
export type InterviewStatus = 'SCHEDULED' | 'CANCELLED';

export type InterviewApplicationContext = {
  id: string;
  jobId: string;
  jobTitle: string;
  companyName?: string | null;
  applicant?: { id?: string; firstName: string; lastName: string; fullName?: string };
  seeker?: { firstName: string; lastName: string; fullName?: string };
  employer?: { firstName?: string; lastName?: string; companyName?: string | null };
};

export type InterviewRecord = {
  id: string;
  applicationId: string;
  jobId?: string;
  method: InterviewMethod;
  scheduledAt: string;
  timezone: string;
  durationMinutes: number | null;
  whatsappNumber?: string | null;
  phoneNumber?: string | null;
  otherContactNumber?: string | null;
  meetingUrl: string | null;
  location: string | null;
  message: string | null;
  status: InterviewStatus;
  cancelledAt: string | null;
  cancellationReason: string | null;
  createdAt: string;
  updatedAt: string;
  job?: { id: string; title: string; location?: string; jobType?: string } | null;
  companyName?: string | null;
  applicant?: { id?: string; firstName: string; lastName: string; fullName?: string; professionalTitle?: string | null } | null;
  seeker?: { firstName: string; lastName: string; fullName?: string } | null;
  employer?: { id?: string; firstName?: string; lastName?: string; companyName?: string | null } | null;
  application?: InterviewApplicationContext;
  messageUrl?: string | null;
  whatsappUrl?: string | null;
  events?: Array<{ eventType: string; createdAt: string; previousScheduledAt?: string | null; scheduledAt?: string | null; reason?: string }>;
};

export type InterviewSchedulePayload = {
  localDate: string;
  localTime: string;
  timezone: string;
  method: InterviewMethod;
  durationMinutes?: number;
  phoneNumber?: string;
  meetingUrl?: string;
  location?: string;
  message?: string;
};

export type InterviewListResponse = {
  success: true;
  data: {
    interviews: InterviewRecord[];
    pagination?: PagePagination;
  };
};

export type InterviewResponse = {
  success: true;
  data: { interview: InterviewRecord };
};

export type EmployerApplicant = {
  id?: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  fullName: string;
  professionalTitle: string | null;
  profilePictureUrl: string | null;
  location: string | null;
  country: string | null;
  state: string | null;
  city: string | null;
  bio: string | null;
  skills: string[];
  availability: SeekerAvailability;
  subscriptionTier?: 'BASIC' | 'PROFESSIONAL' | 'PREMIUM';
  featured?: boolean;
  visibilityBoosted?: boolean;
  jobFitScore?: number | null;
  education: EducationItem[] | null;
  experience: ExperienceItem[] | null;
  certifications: CertificationItem[] | null;
  languages: LanguageItem[] | null;
  projects: ProjectItem[] | null;
  linkedinUrl: string | null;
  website?: string | null;
  cvTemplate: CVTemplateId | null;
};

export type SeekerAvailability = 'AVAILABLE_NOW' | 'AVAILABLE_SOON' | 'NOT_AVAILABLE';

export type EmployerApplicationListItem = {
  id: string;
  jobId: string;
  jobTitle: string;
  applicant: EmployerApplicant;
  status: EmployerApplicationStatus;
  createdAt: string;
  updatedAt: string;
  contractId: string | null;
  contractStatus: EmployerContractStatus | null;
  escrowStatus: string | null;
  paymentStatuses: string[];
  availableActions: { cancel: boolean };
  blocksSelection: boolean;
};

export type EmployerApplicationDetail = {
  id: string;
  jobId: string;
  status: EmployerApplicationStatus;
  coverLetter: string | null;
  createdAt: string;
  updatedAt: string;
  contractId: string | null;
  resume: { available: boolean; source: 'application' | 'profile' | 'template' | null; isHistorical: boolean; unavailableReason?: 'storage_reference_missing' | null; submittedAt: string | null; version: string | null };
  cvSnapshot: {
    id: string;
    source: 'LEAMJOBS_TEMPLATE';
    templateId: string | null;
    templateName: string | null;
    templateVersion: string | null;
    snapshotCapturedAt: string;
    snapshot: CVData;
  } | null;
  job: { id: string; title: string };
  applicant: EmployerApplicant;
};

export type AdminApplicationListItem = {
  id: string;
  jobId: string;
  jobTitle: string;
  applicant: EmployerApplicant;
  status: EmployerApplicationStatus;
  createdAt: string;
  updatedAt: string;
  contractId: string | null;
};

export type AdminApplicationDetail = {
  id: string;
  jobId: string;
  status: EmployerApplicationStatus;
  coverLetter: string | null;
  createdAt: string;
  updatedAt: string;
  contractId: string | null;
  resume: { available: boolean; source: 'application' | 'profile' | 'template' | null; isHistorical: boolean; unavailableReason?: 'storage_reference_missing' | null; submittedAt: string | null; version: string | null };
  cvSnapshot: {
    id: string;
    source: 'LEAMJOBS_TEMPLATE';
    templateId: string | null;
    templateName: string | null;
    templateVersion: string | null;
    snapshotCapturedAt: string;
    snapshot: CVData;
  } | null;
  job: { id: string; title: string };
  applicant: EmployerApplicant;
};

export type EmployerApplicationsResponse = {
  success: true;
  data: { applications: EmployerApplicationListItem[]; pagination: PagePagination };
};

export type EmployerApplicationResponse = {
  success: true;
  data: { application: EmployerApplicationDetail };
};

export type AdminApplicationsResponse = {
  success: true;
  data: { applications: AdminApplicationListItem[]; adminCanManageApplicants: boolean; pagination: PagePagination };
};

export type AdminApplicationResponse = {
  success: true;
  data: { application: AdminApplicationDetail; adminCanManageApplicants: boolean };
};

export type EmployerConversation = {
  id: string;
  seeker: {
    id: string;
    firstName: string;
    lastName: string;
    professionalTitle: string | null;
    profilePictureUrl: string | null;
    location: string | null;
  };
  job: { id: string; title: string; location: string; jobType: string } | null;
  application: { id: string; status: string; jobId: string } | null;
  lastMessage: EmployerMessage | null;
  lastMessageAt: string | null;
  unreadCount: number;
  invitation: EmployerInvitation | null;
};

export type EmployerInvitation = {
  id: string;
  status: 'PENDING' | 'ACCEPTED' | 'DECLINED' | 'EXPIRED' | 'CANCELLED';
  message: string;
  createdAt: string;
  respondedAt: string | null;
  expiresAt: string | null;
  applicationId: string | null;
  job: { id: string; title: string; location: string; status: string; applicationDeadline: string | null };
  employer: { id: string; firstName: string; lastName: string; companyName: string | null; companyLogoUrl: string | null } | null;
};

export type SeekerInvitation = EmployerInvitation;

export type EmployerMessage = {
  id: string;
  conversationId: string;
  senderId: string;
  body: string;
  clientMessageId: string | null;
  createdAt: string;
  readAt: string | null;
};

export type EmployerConversationsResponse = {
  success: true;
  data: { conversations: EmployerConversation[]; pagination: PagePagination };
};

export type EmployerConversationResponse = {
  success: true;
  data: { conversation: EmployerConversation };
};

export type EmployerMessagesResponse = {
  success: true;
  data: { messages: EmployerMessage[]; nextCursor: string | null };
};

export type EmployerMessageResponse = {
  success: true;
  data: { message: EmployerMessage };
};

export type EmployerReadResponse = {
  success: true;
  data: { conversationId: string; unreadCount: number };
};

export function createEmployerInvitation(payload: { seekerId: string; jobId: string; message: string }, token: string) {
  return request<{ success: true; data: { invitation: EmployerInvitation } }>({ method: 'POST', endpoint: '/employer/invitations', body: payload, token });
}

export function respondToSeekerInvitation(invitationId: string, response: 'ACCEPTED' | 'DECLINED', token: string) {
  return request<{ success: true; data: { invitation: SeekerInvitation } }>({ method: 'PATCH', endpoint: `/seeker/invitations/${encodeURIComponent(invitationId)}`, body: { response }, token });
}

export type EmployerJobPayload = {
  title: string;
  description: string;
  location: string;
  department?: string | null;
  workArrangement: 'REMOTE' | 'HYBRID' | 'ONSITE' | null;
  engagementType: 'MONTHLY' | 'CONTRACT' | 'FREELANCE';
  jobType: 'NORMAL_EMPLOYMENT' | 'FREELANCE_PROJECT';
  requirements: string[];
  responsibilities: string[];
  skills: string[];
  benefits: string[];
  applicationDeadline?: string | null;
  monthlyCompensation?: {
    salaryMin?: number | null;
    salaryMax?: number | null;
    currency: string;
  } | null;
  contractCompensation?: {
    amount: number;
    currency: string;
    duration: string;
    startMode: 'IMMEDIATE' | 'SCHEDULED';
    scheduledStartDate?: string | null;
    expectedCompletionDate?: string | null;
  } | null;
  freelanceCompensation?: {
    projectAmount: number;
    currency: string;
  } | null;
};

export type SeekerJobResponse = {
  success: true;
  data: {
    job: SeekerDashboardJob;
    alreadyApplied: boolean;
  };
};

export type SeekerJobListItem = SeekerDashboardJob & {
};

export type SeekerJobsResponse = {
  success: true;
  data: {
    jobs: SeekerJobListItem[];
    nextCursor: string | null;
  };
};

export type PublicCompany = {
  id: string;
  name: string;
  logoUrl: string | null;
  verified: boolean;
  description: string | null;
  industry: string | null;
  companySize: string | null;
  website: string | null;
  location: string | null;
  address: string | null;
  state: string | null;
  country: string | null;
  linkedinUrl: string | null;
  twitterUrl: string | null;
  facebookUrl: string | null;
};

export type PublicCompanyResponse = {
  success: true;
  data: {
    company: PublicCompany;
    statistics: {
      jobsPosted: number;
      applicants: number;
      candidatesSelected: number;
    };
    jobs: SeekerDashboardJob[];
    pagination: {
      page: number;
      limit: number;
      total: number;
      totalPages: number;
      hasNextPage: boolean;
      hasPreviousPage: boolean;
    };
  };
};

export type SeekerJobsQuery = {
  search?: string;
  location?: string;
  jobType?: 'NORMAL_EMPLOYMENT' | 'FREELANCE_PROJECT';
  skills?: string[];
  workArrangement?: 'REMOTE' | 'HYBRID' | 'ONSITE';
  salaryMin?: number;
  salaryMax?: number;
  limit?: number;
  cursor?: string;
};

export type SeekerApplication = {
  id: string;
  jobId: string;
  jobTitle: string;
  companyName: string | null;
  jobType: string;
  location: string;
  status: string;
  appliedAt: string;
  updatedAt: string;
  contractId: string | null;
  contractStatus: string | null;
};

export type SeekerApplicationsResponse = {
  success: true;
  data: {
    applications: SeekerApplication[];
    summary: {
      total: number;
      interviews: number;
    };
    pagination: PagePagination;
  };
};

export type CreateSeekerApplicationPayload = {
  jobId: string;
  coverLetter?: string;
  cvSource?: 'template' | 'upload';
  resumeUrl?: string | null;
};

export type CreateSeekerApplicationResponse = {
  success: true;
  data: {
    application: SeekerApplication;
  };
};

export type GetSeekerProfileResponse = {
  success: true;
  data: {
    user: {
      id: string;
      firstName: string;
      lastName: string;
      email: string;
      phone: string | null;
    };
    profile: {
      id: string | null;
      country: string | null;
      state: string | null;
      city: string | null;
      professionalTitle: string | null;
      location: string | null;
      skills: string[];
      bio: string | null;
      education: EducationItem[] | null;
      experience: ExperienceItem[] | null;
      certifications: CertificationItem[] | null;
      languages: LanguageItem[] | null;
      projects: ProjectItem[] | null;
      cvTemplate: CVTemplateId | null;
      linkedinUrl: string | null;
      website: string | null;
      resumeUrl: string | null;
      profilePictureUrl: string | null;
      availability: SeekerAvailability;
      availabilityIntroStartedAt: string | null;
      availabilityIntroExpiresAt: string | null;
    };
    onboardingComplete: boolean;
  };
};

export type UpdateSeekerProfilePayload = {
  fullName?: string;
  phone?: string | null;
  country?: string;
  state?: string;
  city?: string;
  professionalTitle?: string;
  skills?: string[];
  availability?: SeekerAvailability;
};

export type UpdateSeekerProfileResponse = {
  success: true;
  data: {
    id: string;
    country: string | null;
    state: string | null;
    city: string | null;
    professionalTitle: string | null;
    location: string | null;
    skills: string[];
    availability: SeekerAvailability;
    availabilityIntroStartedAt: string | null;
    availabilityIntroExpiresAt: string | null;
  };
};

export type EducationItem = {
  id: string;
  degree: string;
  school: string;
  year: string;
  details?: string;
};

export type ExperienceItem = {
  id: string;
  jobTitle: string;
  company: string;
  startDate: string;
  endDate: string;
  currentlyWorking: boolean;
  description: string;
};

export type CertificationItem = {
  id: string;
  name: string;
  issuer: string;
};
export type LanguageItem = {
  id: string;
  name: string;
  proficiency: 'Basic' | 'Conversational' | 'Professional' | 'Fluent' | 'Native';
};
export type ProjectItem = {
  id: string;
  name: string;
  description: string;
  technologies: string[];
  projectUrl: string;
  githubUrl: string;
  startDate: string;
  endDate: string;
};

export type UpdateSeekerCVPayload = {
  bio?: string | null;
  education?: EducationItem[];
  experience?: ExperienceItem[];
  certifications?: CertificationItem[];
  linkedinUrl?: string | null;
  website?: string | null;
  cvTemplate?: CVTemplateId | null;
  languages?: LanguageItem[] | null;
  projects?: ProjectItem[] | null;
};

export type UpdateSeekerCVResponse = {
  success: true;
  data: {
    id: string;
    bio: string | null;
    education: EducationItem[] | null;
    experience: ExperienceItem[] | null;
    certifications: CertificationItem[] | null;
    languages: LanguageItem[] | null;
    projects: ProjectItem[] | null;
    linkedinUrl: string | null;
    website: string | null;
    cvTemplate: CVTemplateId | null;
  };
};

export async function request<T>({
  method,
  endpoint,
  body,
  token,
  signal,
  credentials,
  headers: customHeaders,
  errorContext,
}: ApiRequestOptions): Promise<ApiResponse<T>> {
  const headers = new Headers(customHeaders);

  if (body !== undefined && !(body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }

  const executeRequest = async (
    authOperationLockHeld = false,
    sessionOperationRevision?: number,
  ): Promise<ApiResponse<T>> => {
    try {
      const result = await fetchWithSessionRefresh(endpoint, {
        method,
        headers,
        body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
        signal,
        credentials,
      }, token, authOperationLockHeld);
      if (result.failure) return result.failure;
      const response = result.response;
      if (!response) {
        return {
          ok: false,
          status: 0,
          error: { code: 'NETWORK_ERROR', message: "We couldn't connect to LeamJobs. Please check your internet connection and try again." },
        };
      }

      const data = await response.json().catch(() => undefined);
      if (token && !isCurrentAuthResponse(token, response.status)) return authContextChangedFailure;

      if (!response.ok) {
        const failure = await normalizeResponseFailure(
          response,
          endpoint,
          errorContext,
          data,
        );
        const errorData = typeof data === 'object' && data !== null
          ? data as { error?: { details?: unknown } }
          : undefined;
        return {
          ...failure,
          error: {
            ...failure.error,
            accountRole: getPublicAccountRole(errorData?.error?.details),
          },
        };
      }

      if (token && sessionMutatingEndpoint(endpoint)) {
        const sessionId = sessionIdForIdentity(sessionIdentityForToken(token));
        if (sessionId) clearRefreshAttemptId(sessionId);
        if (response.ok) await clearAuthSessionIfCurrent(token, authOperationLockHeld);
      }

      if (!token && sessionIssuingEndpoint(endpoint) && typeof data === 'object' && data !== null) {
        const sessionResponse = data as { token?: unknown; user?: { id?: unknown } };
        const issuedToken = typeof sessionResponse.token === 'string' ? sessionResponse.token : null;
        const identity = sessionIdentityForToken(issuedToken);
        if (issuedToken
          && identity
          && typeof sessionResponse.user?.id === 'string'
          && identity.startsWith(`${sessionResponse.user.id}:`)) {
          synchronizeActiveAuthToken();
          if (sessionOperationRevision !== undefined
            && !authCoordinator.isCurrentRevision(sessionOperationRevision)
            && sessionIdentityForToken(activeAccessToken) !== identity) {
            return authContextChangedFailure;
          }
          if (typeof window !== 'undefined'
            && window.localStorage.getItem(AUTH_ACCESS_TOKEN_STORAGE_KEY) !== issuedToken) {
            window.localStorage.setItem(AUTH_ACCESS_TOKEN_STORAGE_KEY, issuedToken);
          }
          setActiveAuthToken(issuedToken);
        }
      }

      return {
        ok: true,
        status: response.status,
        data: data as T,
      };
    } catch (error) {
      return {
        ok: false,
        status: 0,
        error: { ...getUserFacingError(error, errorContext ?? errorContextForEndpoint(endpoint)) },
      };
    }
  };

  if ((!token && sessionIssuingEndpoint(endpoint)) || sessionMutatingEndpoint(endpoint)) {
    try {
      return await withAuthOperationLock(async () => {
        synchronizeActiveAuthToken();
        return executeRequest(true, sessionIssuingEndpoint(endpoint) ? authCoordinator.getRevision() : undefined);
      });
    } catch (error) {
      return {
        ok: false,
        status: 0,
        error: getUserFacingError(error, errorContext ?? errorContextForEndpoint(endpoint)),
      };
    }
  }
  return executeRequest();
}

export function getSeekerJob(jobId: string, token: string) {
  return request<SeekerJobResponse>({
    method: 'GET',
    endpoint: `/seeker/jobs/${encodeURIComponent(jobId)}`,
    token,
  });
}

export function getPublicJobs(query: Partial<SeekerJobsQuery> = {}) {
  const params = new URLSearchParams();

  if (query.search?.trim()) params.set('search', query.search.trim());
  if (query.location?.trim()) params.set('location', query.location.trim());
  if (query.jobType) params.set('jobType', query.jobType);
  if (query.skills?.length) params.set('skills', query.skills.join(','));
  if (query.workArrangement) params.set('workArrangement', query.workArrangement);
  if (query.salaryMin !== undefined) params.set('salaryMin', String(query.salaryMin));
  if (query.salaryMax !== undefined) params.set('salaryMax', String(query.salaryMax));
  params.set('limit', String(query.limit ?? 25));
  if (query.cursor) params.set('cursor', query.cursor);

  return request<SeekerJobsResponse>({
    method: 'GET',
    endpoint: `/jobs?${params.toString()}`,
  });
}

export function getPublicCompany(employerId: string, page = 1, limit = 12) {
  const params = new URLSearchParams({ page: String(page), limit: String(limit) });
  return request<PublicCompanyResponse>({
    method: 'GET',
    endpoint: `/public/companies/${encodeURIComponent(employerId)}?${params.toString()}`,
  });
}

export function getPublicJob(jobId: string) {
  return request<SeekerJobResponse>({ method: 'GET', endpoint: `/jobs/${encodeURIComponent(jobId)}` });
}

export function getEmployerDashboard(token: string) {
  return request<EmployerDashboardResponse>({
    method: 'GET',
    endpoint: '/employer/dashboard',
    token,
  });
}

export function getEmployerProfile(token: string) {
  return request<EmployerProfileResponse>({ method: 'GET', endpoint: '/employer/profile', token });
}

export async function getProtectedBlob(endpoint: string, token: string, fallbackMessage: string): Promise<ApiResponse<Blob>> {
  try {
    const fetchResult = await fetchWithSessionRefresh(endpoint, {
      method: 'GET',
      cache: 'no-store',
      headers: { Authorization: `Bearer ${token}` },
    }, token);
    if (fetchResult.failure) return fetchResult.failure;
    const response = fetchResult.response;
    if (!response) {
      return { ok: false, status: 0, error: getUserFacingError(new Error('Failed to fetch'), errorContextForEndpoint(endpoint)) };
    }
    if (!response.ok) {
      const data = await response.json().catch(() => undefined) as { message?: string; error?: { message?: string; code?: string }; errors?: unknown } | undefined;
      if (!isCurrentAuthResponse(token, response.status)) return authContextChangedFailure;
      const normalizedError = normalizeApiError({
        status: response.status,
        message: data?.message ?? data?.error?.message ?? fallbackMessage,
        code: data?.error?.code,
        details: data?.errors,
        context: errorContextForEndpoint(endpoint),
      });
      const safeDetails = normalizedError.fieldErrors
        ? Object.entries(normalizedError.fieldErrors).map(([field, message]) => ({ field, message }))
        : undefined;
      return { ok: false, status: response.status, error: { ...normalizedError, details: safeDetails } };
    }
    const data = await response.blob();
    if (!isCurrentAuthResponse(token, response.status)) return authContextChangedFailure;
    return { ok: true, status: response.status, data };
  } catch (error) {
    return { ok: false, status: 0, error: getUserFacingError(error, errorContextForEndpoint(endpoint)) };
  }
}

export function getEmployerProfileLogo(token: string) {
  return getProtectedBlob('/employer/profile/logo', token, 'Company logo could not be loaded.');
}

export function getAdminCompanyLogo(userId: string, token: string) {
  return getProtectedBlob(`/admin/companies/${encodeURIComponent(userId)}/logo`, token, 'Company logo could not be loaded.');
}

export function uploadEmployerProfileLogo(file: File, token: string) {
  const body = new FormData();
  body.append('file', file);
  return request<EmployerLogoResponse>({ method: 'POST', endpoint: '/employer/profile/logo', body, token });
}

export function deleteEmployerProfileLogo(token: string) {
  return request<EmployerLogoDeleteResponse>({ method: 'DELETE', endpoint: '/employer/profile/logo', token });
}

export function updateEmployerProfile(payload: EmployerProfilePayload, token: string) {
  return request<EmployerProfileResponse>({ method: 'PATCH', endpoint: '/employer/profile', body: payload, token });
}

export function completeEmployerProfile(payload: EmployerProfileCompletionPayload, token: string) {
  return request<EmployerProfileResponse>({ method: 'PUT', endpoint: '/employer/profile/complete', body: payload, token });
}

export function getEmployerJobs(token: string, page = 1, limit = 20) {
  return request<EmployerJobsResponse>({ method: 'GET', endpoint: `/employer/jobs?page=${page}&limit=${limit}`, token });
}

export type EmployerVerificationDocumentKind = 'CAC' | 'TRADE_LICENSE' | 'TAX_CERTIFICATE' | 'UTILITY_BILL' | 'IDENTITY_SUPPORTING' | 'OTHER';
export type EmployerVerificationStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export type EmployerVerificationDocument = {
  id: string;
  kind: EmployerVerificationDocumentKind;
  fileName: string;
  contentType: string;
  fileSize: number | null;
  uploadedAt: string;
};

export type EmployerVerificationSummary = {
  id: string;
  userId: string;
  status: EmployerVerificationStatus;
  submittedAt: string | null;
  reviewedAt: string | null;
  reviewedById: string | null;
  declineReason: string | null;
  registrationNumber: string | null;
  registrationType: string | null;
  submittedCompany: {
    companyName: string | null;
    companyDescription: string | null;
    website: string | null;
    industry: string | null;
    companySize: string | null;
    phoneNumber: string | null;
    location: string | null;
    address: string | null;
    state: string | null;
    country: string | null;
    linkedinUrl: string | null;
    twitterUrl: string | null;
    facebookUrl: string | null;
  } | null;
  submittedCompanySource: 'SUBMITTED' | 'LEGACY_PROFILE_FALLBACK' | 'NONE';
  employer: {
    id: string;
    email: string;
    phone?: string | null;
    firstName: string | null;
    lastName: string | null;
    company: {
      companyName: string | null;
      companyDescription: string | null;
      website: string | null;
      industry: string | null;
      companySize: string | null;
      phoneNumber: string | null;
      location: string | null;
      address: string | null;
      state: string | null;
      country: string | null;
      linkedinUrl: string | null;
      twitterUrl: string | null;
      facebookUrl: string | null;
      companyLogoUrl: string | null;
    } | null;
  } | null;
  documents: EmployerVerificationDocument[];
  createdAt: string;
  updatedAt: string;
};

export type EmployerVerificationResponse = {
  success: true;
  data: { verification: EmployerVerificationSummary };
};

export type EmployerVerificationSubmission = {
  id: string;
  status: EmployerVerificationStatus;
  submittedAt: string | null;
  reviewedAt: string | null;
  declineReason: string | null;
  submittedCompany: EmployerVerificationSummary['submittedCompany'];
  submittedCompanySource: EmployerVerificationSummary['submittedCompanySource'];
  employer: {
    id: string;
    email: string;
    firstName: string | null;
    lastName: string | null;
    companyName: string | null;
    company: Record<string, string | null> | null;
  } | null;
  documentCount: number;
};

export type EmployerVerificationSubmissionsResponse = {
  success: true;
  data: { verificationSubmissions: EmployerVerificationSubmission[]; pagination: PagePagination };
};

export function getEmployerVerification(token: string) {
  return request<EmployerVerificationResponse>({ method: 'GET', endpoint: '/employer/verification', token });
}

export function submitEmployerVerification(payload: { registrationNumber: string; registrationType: string; company: EmployerVerificationSummary['submittedCompany'] }, token: string) {
  return request<EmployerVerificationResponse>({ method: 'POST', endpoint: '/employer/verification', body: payload, token });
}

export function uploadEmployerVerificationDocument(file: File, kind: string, token: string) {
  const body = new FormData();
  body.append('file', file);
  body.append('kind', kind);
  return request<{ success: true; data: { document: EmployerVerificationDocument } }>({
    method: 'POST',
    endpoint: '/employer/verification/documents',
    body,
    token,
  });
}

export async function getEmployerVerificationDocument(documentId: string, token: string): Promise<ApiResponse<Blob>> {
  return getProtectedBlob(`/employer/verification/documents/${encodeURIComponent(documentId)}`, token, 'Verification document could not be loaded.');
}

export function deleteEmployerVerificationDocument(documentId: string, token: string) {
  return request<{ success: true; data: { success: true } }>({
    method: 'DELETE',
    endpoint: `/employer/verification/documents/${encodeURIComponent(documentId)}`,
    token,
  });
}

export function getAdminVerificationSubmissions(token: string, page = 1, limit = 20) {
  return request<EmployerVerificationSubmissionsResponse>({
    method: 'GET',
    endpoint: `/admin/verification-submissions?page=${page}&limit=${limit}`,
    token,
  });
}

export function getAdminVerificationSubmission(verificationId: string, token: string) {
  return request<EmployerVerificationResponse>({
    method: 'GET',
    endpoint: `/admin/verification-submissions/${encodeURIComponent(verificationId)}`,
    token,
  });
}

export function approveAdminVerification(verificationId: string, token: string) {
  return request<EmployerVerificationResponse>({
    method: 'PATCH',
    endpoint: `/admin/verification-submissions/${encodeURIComponent(verificationId)}/approve`,
    token,
  });
}

export function rejectAdminVerification(verificationId: string, reason: string, token: string) {
  return request<EmployerVerificationResponse>({
    method: 'PATCH',
    endpoint: `/admin/verification-submissions/${encodeURIComponent(verificationId)}/reject`,
    body: { reason },
    token,
  });
}

export async function getAdminVerificationDocument(documentId: string, token: string): Promise<ApiResponse<Blob>> {
  return getProtectedBlob(`/admin/verification-documents/${encodeURIComponent(documentId)}`, token, 'Verification document could not be loaded.');
}

export function getEmployerCandidates(query: EmployerCandidatesQuery, token: string) {
  const params = new URLSearchParams();
  params.set('limit', String(query.limit ?? 25));
  if (query.cursor) params.set('cursor', query.cursor);
  if (query.search?.trim()) params.set('search', query.search.trim());
  if (query.location?.trim()) params.set('location', query.location.trim());
  if (query.skill?.trim()) params.set('skill', query.skill.trim());

  return request<EmployerCandidatesResponse>({
    method: 'GET',
    endpoint: `/employer/candidates?${params.toString()}`,
    token,
  });
}

export function getEmployerCandidateDetails(candidateId: string, token: string) {
  return request<{ success: true; data: { candidate: EmployerCandidateDetails } }>({
    method: 'GET',
    endpoint: `/employer/candidates/${encodeURIComponent(candidateId)}`,
    token,
  });
}

export function getNotifications(token: string, role: 'SEEKER' | 'EMPLOYER' | 'ADMIN', limit = 20, cursor?: string, signal?: AbortSignal) {
  const params = new URLSearchParams();
  params.set('limit', String(limit));
  if (cursor) params.set('cursor', cursor);

  return request<NotificationListResponse>({
    method: 'GET',
    endpoint: `/${role.toLowerCase()}/notifications?${params.toString()}`,
    token,
    signal,
  });
}

export function markNotificationRead(token: string, role: 'SEEKER' | 'EMPLOYER' | 'ADMIN', notificationId: string) {
  return request<NotificationReadResponse>({
    method: 'PATCH',
    endpoint: `/${role.toLowerCase()}/notifications/${encodeURIComponent(notificationId)}/read`,
    token,
  });
}

export function markAllNotificationsRead(token: string, role: 'SEEKER' | 'EMPLOYER' | 'ADMIN') {
  return request<{ success: true; data: { count: number } }>({
    method: 'PATCH',
    endpoint: `/${role.toLowerCase()}/notifications/read-all`,
    token,
  });
}

export type AdminEmailTemplate = { id: string; key: 'WELCOME_SEEKER' | 'WELCOME_EMPLOYER'; name: string; kind: string; subject: string; heading: string; body: string; ctaLabel: string | null; ctaUrl: string | null; isActive: boolean; updatedAt: string };
export type AdminCommunicationPurpose = 'ESSENTIAL_ANNOUNCEMENT' | 'PROMOTIONAL_MARKETING';
export type AdminEmailCampaign = { id: string; eventKey: string; subject: string; heading: string; body: string; ctaLabel: string | null; ctaUrl: string | null; segment: string; purpose: AdminCommunicationPurpose; operationalContentConfirmed: boolean; status: 'DRAFT' | 'SENDING' | 'SENT'; recipientCount: number | null; createdAt: string; sentAt: string | null; updatedAt: string };
export type AdminCampaignDeliveryCounts = { recipientCount: number; total: number; sent: number; pending: number; processing: number; failed: number; suppressed: number; reportingStatus: 'DRAFT' | 'IN_PROGRESS' | 'SENT' | 'PARTIALLY_FAILED' | 'FAILED' | 'SUPPRESSED' };
export type AdminCampaignRecord = { campaign: AdminEmailCampaign; delivery: AdminCampaignDeliveryCounts };
export type AdminCampaignDelivery = { id: string; recipientEmail: string; status: 'PENDING' | 'PROCESSING' | 'SENT' | 'FAILED' | 'SUPPRESSED'; attempts: number; createdAt: string; sentAt: string | null; lastError: string | null; suppressionReason: string | null };
export type AdminCommunicationFields = { subject: string; heading: string; body: string; ctaLabel?: string | null; ctaUrl?: string | null; isActive?: boolean; segment?: string; purpose?: AdminCommunicationPurpose; operationalContentConfirmed?: boolean };

export function getAdminEmailTemplates(token: string) { return request<{ success: true; data: { templates: AdminEmailTemplate[] } }>({ method: 'GET', endpoint: '/admin/communications/templates', token }); }
const getAdminTemplateFields = (body: Partial<AdminCommunicationFields>): AdminCommunicationFields => ({
  subject: body.subject ?? '',
  heading: body.heading ?? '',
  body: body.body ?? '',
  ctaLabel: body.ctaLabel,
  ctaUrl: body.ctaUrl,
  isActive: body.isActive,
});
export function updateAdminEmailTemplate(token: string, key: string, body: AdminCommunicationFields) { return request<{ success: true; data: { template: AdminEmailTemplate } }>({ method: 'PATCH', endpoint: `/admin/communications/templates/${key}`, body: getAdminTemplateFields(body), token }); }
export function previewAdminEmailTemplate(token: string, key: string, body: Partial<AdminCommunicationFields>) { return request<{ success: true; data: { subject: string; html: string; text: string } }>({ method: 'POST', endpoint: `/admin/communications/templates/${key}/preview`, body: getAdminTemplateFields(body), token }); }
export function createAdminCampaign(token: string, body: AdminCommunicationFields) { return request<{ success: true; data: { campaign: AdminEmailCampaign } }>({ method: 'POST', endpoint: '/admin/communications/campaigns', body, token }); }
export function updateAdminCampaign(token: string, id: string, body: Partial<AdminCommunicationFields>) { return request<{ success: true; data: { campaign: AdminEmailCampaign } }>({ method: 'PATCH', endpoint: `/admin/communications/campaigns/${id}`, body, token }); }
export function getAdminCampaignPreview(token: string, id: string) { return request<{ success: true; data: { campaign: AdminEmailCampaign; recipientCount: number; subject: string; html: string; text: string } }>({ method: 'GET', endpoint: `/admin/communications/campaigns/${id}/preview`, token }); }
export function getAdminRecipientCount(token: string, purpose: AdminCommunicationPurpose, segment: string) { return request<{ success: true; data: { recipientCount: number } }>({ method: 'GET', endpoint: `/admin/communications/recipients/count?purpose=${encodeURIComponent(purpose)}&segment=${encodeURIComponent(segment)}`, token }); }
export function sendAdminCampaign(token: string, id: string) { return request<{ success: true; data: { campaign: AdminEmailCampaign } }>({ method: 'POST', endpoint: `/admin/communications/campaigns/${id}/send`, token }); }
export function getAdminCampaignRecords(token: string, page = 1, limit = 20) { return request<{ success: true; data: { records: AdminCampaignRecord[]; pagination: { page: number; limit: number; total: number; pages: number } } }>({ method: 'GET', endpoint: `/admin/communications/campaigns?page=${page}&limit=${limit}`, token }); }
export function getAdminCampaignReport(token: string, id: string) { return request<{ success: true; data: AdminCampaignRecord }>({ method: 'GET', endpoint: `/admin/communications/campaigns/${id}/report`, token }); }
export function getAdminCampaignDeliveries(token: string, id: string, page = 1, limit = 50) { return request<{ success: true; data: { campaignId: string; deliveries: AdminCampaignDelivery[]; pagination: PagePagination } }>({ method: 'GET', endpoint: `/admin/communications/campaigns/${id}/deliveries?page=${page}&limit=${limit}`, token }); }

export function getEmailPreferences(token: string) {
  return request<{ success: true; data: EmailPreferences }>({ method: 'GET', endpoint: '/auth/email-preferences', token });
}

export function updateEmailPreferences(token: string, marketingEmailsEnabled: boolean) {
  return request<{ success: true; data: EmailPreferences }>({
    method: 'PATCH',
    endpoint: '/auth/email-preferences',
    body: { marketingEmailsEnabled },
    token,
  });
}

export function getLegalAcceptanceStatus(token: string) {
  return request<{ success: true; data: LegalAcceptanceStatus }>({
    method: 'GET',
    endpoint: '/auth/legal-acceptances',
    token,
  });
}

export function acceptCurrentLegalDocuments(
  token: string,
  acceptance: { termsAccepted: true; privacyAccepted: true; acceptedTermsVersion: string; acceptedPrivacyVersion: string },
) {
  return request<{ success: true; data: LegalAcceptanceStatus }>({
    method: 'POST',
    endpoint: '/auth/legal-acceptances',
    body: acceptance,
    token,
  });
}

export function requestPasswordReset(email: string) {
  return request<{ message: string }>({ method: 'POST', endpoint: '/auth/forgot-password', body: { email } });
}

export type EmailVerificationResponse = {
  success: true;
  message: string;
  token: string;
  user: {
    id: string;
    email: string;
    firstName: string;
    lastName: string;
    role: 'SEEKER' | 'EMPLOYER';
    isVerified: boolean;
    isActive: boolean;
  };
};

export function verifyEmailCode(email: string, code: string) {
  return request<EmailVerificationResponse>({
    method: 'POST',
    endpoint: '/auth/verify-email',
    body: { email, code },
    credentials: 'include',
  });
}

export function verifyGoogleEmailCode(email: string, code: string, pendingId: string) {
  return request<EmailVerificationResponse>({
    method: 'POST',
    endpoint: '/auth/google/complete/verify-email',
    body: { email, code, pendingId },
    credentials: 'include',
  });
}

export function logoutAuthSession(token: string) {
  return request<{ success: true; message: string }>({
    method: 'POST',
    endpoint: '/auth/logout',
    token,
    credentials: 'include',
  });
}

export type GoogleRegistrationCompletion = {
  pendingId: string;
  email: string;
};

export type GoogleRegistrationStatus = {
  email: string;
  role: 'SEEKER' | 'EMPLOYER';
  isVerified: boolean;
  isActive: boolean;
  requiresEmailVerification: boolean;
  requiresEmployerProfile: boolean;
};

export function getGoogleRegistrationStatus(pendingId: string) {
  return request<{ success: true; data: GoogleRegistrationStatus }>({
    method: 'GET',
    endpoint: `/auth/google/complete/status?pendingId=${encodeURIComponent(pendingId)}`,
    credentials: 'include',
  });
}

export function completeGoogleRegistration(completion: GoogleRegistrationCompletion) {
  return request<{
    success: true;
    token: string;
    user: {
      id: string;
      email: string;
      firstName: string;
      lastName: string;
      phone: string | null;
      role: 'SEEKER' | 'EMPLOYER';
      isActive: boolean;
      isVerified: boolean;
      createdAt: string;
    };
  }>({
    method: 'POST',
    endpoint: '/auth/google/complete',
    body: completion,
    credentials: 'include',
  });
}

export function resendEmailVerification(email: string) {
  return request<{ success: true; message: string }>({
    method: 'POST',
    endpoint: '/auth/verify-email/resend',
    body: { email },
  });
}

export function resetPassword(token: string, password: string) {
  return request<{ message: string }>({ method: 'POST', endpoint: '/auth/reset-password', body: { token, password } });
}

export function subscribeToJobUpdates(email: string) {
  return request<{ success: true; data: { message: string } }>({
    method: 'POST',
    endpoint: '/jobs/job-updates/subscribe',
    body: { email: email.trim().toLowerCase() },
  });
}

export function confirmJobUpdatesSubscription(token: string) {
  return request<{ success: true; data: { message: string } }>({
    method: 'POST',
    endpoint: '/jobs/job-updates/confirm',
    body: { token },
  });
}

export function unsubscribeFromJobUpdates(token: string) {
  return request<{ success: true; data: { message: string } }>({ method: 'GET', endpoint: `/jobs/job-updates/unsubscribe?token=${encodeURIComponent(token)}` });
}

export function unsubscribeFromMarketingEmails(token: string) {
  return request<{ success: true; data: { message: string } }>({ method: 'GET', endpoint: `/auth/unsubscribe?token=${encodeURIComponent(token)}` });
}

export function getAdminJobs(token: string, status?: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CLOSED', page = 1, limit = 20) {
  const params = new URLSearchParams({ page: String(page), limit: String(limit) });
  if (status) params.set('status', status);
  const endpoint = `/admin/jobs?${params.toString()}`;
  return request<AdminJobsResponse>({ method: 'GET', endpoint, token });
}

export function getAdminUsers(token: string, query: AdminUsersQuery = {}) {
  const params = new URLSearchParams();

  if (query.page !== undefined) params.set('page', String(query.page));
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.search?.trim()) params.set('search', query.search.trim());
  if (query.role) params.set('role', query.role);
  if (query.status) params.set('status', query.status);
  if (query.sortBy) params.set('sortBy', query.sortBy);
  if (query.sortOrder) params.set('sortOrder', query.sortOrder);

  const queryString = params.toString();
  return request<AdminUsersResponse>({
    method: 'GET',
    endpoint: `/admin/users${queryString ? `?${queryString}` : ''}`,
    token,
  });
}

export function anonymizeAdminUser(token: string, userId: string) {
  return request<{
    success: true;
    data: {
      userId: string;
      role: 'SEEKER' | 'EMPLOYER';
      anonymized: true;
      isActive: false;
      anonymizedAt: string;
      retainedHistory: string[];
    };
  }>({ method: 'DELETE', endpoint: `/admin/users/${encodeURIComponent(userId)}`, token });
}

export type AdminCompany = {
  id: string;
  userId: string;
  companyName: string;
  companyDescription: string | null;
  website: string | null;
  industry: string | null;
  companySize: string | null;
  location: string | null;
  companyLogoUrl: string | null;
  email: string;
  firstName: string;
  lastName: string;
  isActive: boolean;
  isVerified: boolean;
  createdAt: string;
  jobCount: number;
};

export type AdminCompaniesQuery = {
  page?: number;
  limit?: number;
  search?: string;
  industry?: string;
  companySize?: string;
  sortBy?: 'createdAt' | 'companyName' | 'jobCount';
  sortOrder?: 'asc' | 'desc';
};

export type AdminCompaniesResponse = {
  success: true;
  data: {
    companies: AdminCompany[];
    pagination: { page: number; limit: number; total: number; pages: number };
  };
};

export function getAdminCompanies(token: string, query: AdminCompaniesQuery = {}) {
  const params = new URLSearchParams();

  if (query.page !== undefined) params.set('page', String(query.page));
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.search?.trim()) params.set('search', query.search.trim());
  if (query.industry) params.set('industry', query.industry);
  if (query.companySize) params.set('companySize', query.companySize);
  if (query.sortBy) params.set('sortBy', query.sortBy);
  if (query.sortOrder) params.set('sortOrder', query.sortOrder);

  const queryString = params.toString();
  return request<AdminCompaniesResponse>({
    method: 'GET',
    endpoint: `/admin/companies${queryString ? `?${queryString}` : ''}`,
    token,
  });
}

export function getLeamJobsEmployer(token: string) {
  return request<{ success: true; data: { employer: { userId: string; email: string; companyName: string } } }>({
    method: 'GET',
    endpoint: '/admin/companies/leamjobs',
    token,
  });
}

export type AdminSeeker = {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  isActive: boolean;
  isVerified: boolean;
  lastLogin: string | null;
  createdAt: string;
  profile: {
    professionalTitle: string | null;
    location: string | null;
    skills: string[];
    hasResume: boolean;
    profilePictureUrl: string | null;
  } | null;
  applicationCount: number;
};

export type AdminSeekersQuery = {
  page?: number;
  limit?: number;
  search?: string;
  status?: 'ACTIVE' | 'INACTIVE';
  verification?: 'VERIFIED' | 'UNVERIFIED';
  location?: string;
  sortBy?: 'createdAt' | 'lastLogin' | 'applicationCount' | 'name';
  sortOrder?: 'asc' | 'desc';
};

export type AdminSeekersResponse = {
  success: true;
  data: {
    seekers: AdminSeeker[];
    pagination: { page: number; limit: number; total: number; pages: number };
  };
};

export function getAdminSeekers(token: string, query: AdminSeekersQuery = {}) {
  const params = new URLSearchParams();

  if (query.page !== undefined) params.set('page', String(query.page));
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.search?.trim()) params.set('search', query.search.trim());
  if (query.status) params.set('status', query.status);
  if (query.verification) params.set('verification', query.verification);
  if (query.location?.trim()) params.set('location', query.location.trim());
  if (query.sortBy) params.set('sortBy', query.sortBy);
  if (query.sortOrder) params.set('sortOrder', query.sortOrder);

  const queryString = params.toString();
  return request<AdminSeekersResponse>({
    method: 'GET',
    endpoint: `/admin/seekers${queryString ? `?${queryString}` : ''}`,
    token,
  });
}

export type AdminAnalytics = {
  dateRange: { from: string; to: string; granularity: 'day' | 'week' | 'month' };
  summary: {
    totalUsers: number; totalSeekers: number; totalEmployers: number; activeUsers: number; verifiedUsers: number;
    totalJobs: number; pendingJobs: number; approvedJobs: number; rejectedJobs: number; closedJobs: number;
    totalApplications: number; totalContracts: number;
  };
  trends: Record<'users' | 'jobs' | 'applications' | 'contracts', { date: string; count: number }[]>;
  breakdowns: {
    jobsByStatus: { status: string; count: number }[];
    applicationsByStatus: { status: string; count: number }[];
    contractsByStatus: { status: string; count: number }[];
    contractsByType: { type: string; count: number }[];
    paymentsByStatus: { status: string; count: number }[];
    paymentsByType: { paymentType: string; count: number }[];
    subscriptionsByStatus: { status: string; count: number }[];
  };
  financial: Record<'successfulPayments' | 'contractFunding' | 'subscriptionPayments' | 'pendingPayments' | 'failedPayments' | 'fundedEscrow' | 'releasedEscrow' | 'platformFees', { currency: string; amount: string }[]>;
};

export type AdminAnalyticsResponse = { success: true; data: AdminAnalytics };

export function getAdminAnalytics(token: string, query: { from?: string; to?: string; granularity?: 'day' | 'week' | 'month' } = {}) {
  const params = new URLSearchParams();
  if (query.from) params.set('from', query.from);
  if (query.to) params.set('to', query.to);
  if (query.granularity) params.set('granularity', query.granularity);
  return request<AdminAnalyticsResponse>({ method: 'GET', endpoint: `/admin/analytics?${params.toString()}`, token });
}

export type AdminPaymentStatus = 'PENDING' | 'PROCESSING' | 'SUCCESSFUL' | 'FAILED' | 'CANCELLED' | 'REFUNDED';
export type AdminPaymentType = 'SUBSCRIPTION' | 'CONTRACT_FUNDING' | 'OTHER';
export type AdminPaymentProvider = 'FLUTTERWAVE' | 'PAYSTACK' | 'OTHER';
export type AdminPaymentVerificationMismatch = {
  reason: string;
  providerReference: string | null;
  transactionId: string | null;
  expectedAmount: string | null;
  actualAmount: string | null;
  expectedCurrency: string | null;
  actualCurrency: string | null;
};
export type AdminPaymentReconciliationError = {
  category: 'FLUTTERWAVE_REQUEST_ERROR' | 'RECONCILIATION_ERROR' | 'NO_PROVIDER_TRANSACTION_FOUND';
  httpStatus: number | null;
  providerStatus: string | null;
  providerCode: string | null;
  providerMessage: string | null;
  outcomeUnknown: boolean;
  operation?: 'SUBSCRIPTION_REFERENCE_LOOKUP' | 'SUBSCRIPTION_TRANSACTION_VERIFY' | 'CONTRACT_PAYMENT_RECONCILIATION' | 'CONTRACT_REFERENCE_LOOKUP' | 'CONTRACT_TRANSACTION_VERIFY' | null;
  retryClass?: 'TRANSIENT' | 'DETERMINISTIC' | 'INCONCLUSIVE' | null;
  recordedAt: string | null;
};

export type AdminPayment = {
  id: string;
  providerReference: string;
  transactionId: string | null;
  payer: { id: string; name: string; email: string };
  paymentType: AdminPaymentType;
  provider: AdminPaymentProvider;
  amount: string;
  currency: string;
  status: AdminPaymentStatus;
  manualReviewRequired: boolean;
  manualReviewReason: string | null;
  manualReviewReasons: string[];
  additionalProviderTransactionIds: string[];
  verificationMismatch: AdminPaymentVerificationMismatch | null;
  verificationMismatches: AdminPaymentVerificationMismatch[];
  reconciliationLastError: AdminPaymentReconciliationError | null;
  reconciliationStatus: 'MANUAL_REVIEW' | 'LOCALLY_FAILED_EMPTY_RESULT' | 'PROVIDER_CONFIRMED_SUCCESS' | 'PROVIDER_CONFIRMED_FAILURE' | 'PERMANENT_ERROR_PAUSED' | 'TEMPORARY_PROVIDER_ERROR' | 'ABANDONMENT_GRACE_PERIOD' | 'AWAITING_PROVIDER_VERIFICATION' | 'PROCESSING' | 'RESOLVED';
  reconciliationHistory: Array<{
    event: string;
    at: string | null;
    providerStatus: string | null;
    httpStatus: number | null;
    providerMessage: string | null;
    reason: string | null;
  }>;
  checkoutStatus: 'ACTIVE' | 'ABANDONED' | 'EXPIRED' | 'CLOSED';
  localResolutionReason: string | null;
  localResolutionAt: string | null;
  abandonmentGraceElapsedAt: string | null;
  providerStatus: string | null;
  lastVerificationAt: string | null;
  lastReconciliationAttemptAt: string | null;
  lastSuccessfulProviderLookupAt: string | null;
  reconciliationNextRetryAt: string | null;
  reconciliationSearchComplete: boolean;
  reconciliationAttemptCount: number;
  reconciliationEscalated: boolean;
  reconciliationAutoPaused: boolean;
  failureReason: string | null;
  locallyAbandoned: boolean;
  checkoutExpiresAt: string | null;
  checkoutSessionExpiredAt: string | null;
  webhookHistory: Array<{
    eventType: string | null;
    transactionId: string | null;
    attempts: number;
    status: 'PROCESSED' | 'RETRY_SCHEDULED' | 'RECEIVED';
    processedAt: string | null;
    createdAt: string;
  }>;
  verifiedAt: string | null;
  createdAt: string;
  updatedAt: string;
  context: {
    subscriptionId: string | null;
    subscriptionPlan: string | null;
    subscriptionStatus: string | null;
    escrowId: string | null;
    contractId: string | null;
    jobId: string | null;
    jobTitle: string | null;
  };
};

export type AdminPaymentsQuery = {
  limit?: number;
  cursor?: string;
  status?: AdminPaymentStatus;
  paymentType?: AdminPaymentType;
  provider?: AdminPaymentProvider;
  currency?: string;
  from?: string;
  to?: string;
  search?: string;
};

export type AdminPaymentsResponse = { success: true; data: { items: AdminPayment[]; nextCursor: string | null } };

export type AdminWithdrawalStatus = 'PENDING' | 'PROCESSING' | 'SUCCESSFUL' | 'FAILED' | 'REVERSED' | 'CANCELLED';
export type AdminWithdrawalProvider = 'FLUTTERWAVE' | 'PAYSTACK';

export type AdminWithdrawalSummary = {
  currency: string;
  totalWithdrawals: number;
  pending: number;
  processing: number;
  successful: number;
  inconsistentSuccessful: number;
  failed: number;
  reversed: number;
  cancelled: number;
  totalSuccessfullyPaid: string;
  totalAwaitingProcessing: string;
};

export type AdminWithdrawal = {
  id: string;
  seeker: { id: string; name: string; email: string };
  amount: string;
  currency: string;
  provider: AdminWithdrawalProvider | null;
  status: AdminWithdrawalStatus;
  financialConsistencyWarnings: string[];
  requestedAt: string;
  updatedAt: string;
  providerReference: string | null;
  providerTransferCode: string | null;
};

export type AdminWithdrawalQuery = {
  limit?: number;
  cursor?: string;
  status?: AdminWithdrawalStatus;
  provider?: AdminWithdrawalProvider;
  currency?: string;
  from?: string;
  to?: string;
  search?: string;
  seeker?: string;
};

export type AdminWithdrawalDetails = {
  id: string;
  seeker: { id: string; name: string; email: string };
  amount: string;
  withdrawalFeeAmount: string;
  payoutAmount: string;
  currency: string;
  status: AdminWithdrawalStatus;
  financialConsistencyWarnings: string[];
  provider: AdminWithdrawalProvider | null;
  providerReference: string | null;
  requestedAt: string;
  processingAt: string | null;
  completedAt: string | null;
  failedAt: string | null;
  updatedAt: string;
  failureReason: string | null;
  bankDestination: {
    bankName: string | null;
    accountHolderName: string | null;
    maskedAccountNumber: string | null;
    payoutMethod: string | null;
    country: string | null;
  };
  providerInfo: {
    transferReference: string | null;
    transferCode: string | null;
    status: string;
    lastReconciliationAt: string | null;
    reconciliationTimestampRecorded: boolean;
    reconciliationAttempts: number;
    nextReconciliationAt: string | null;
    lastReconciliationError: string | null;
    verifiedTransferId: string | null;
  };
  payout: {
    id: string;
    amount: string;
    currency: string;
    provider: AdminWithdrawalProvider;
    providerReference: string | null;
    status: string;
    requestedAt: string;
    processedAt: string | null;
    failedAt: string | null;
    createdAt: string;
    updatedAt: string;
    failureReason: string | null;
    attempts: {
      id: string;
      attemptNumber: number;
      providerReference: string | null;
      status: string;
      failureReason: string | null;
      createdAt: string;
      updatedAt: string | null;
      processedAt: string | null;
    }[];
  } | null;
  ledgerEntries: { id: string; entryType: string; amount: string; currency: string; createdAt: string }[];
  auditEvents: { id: string; action: string; status: string | null; reason: string | null; createdAt: string }[];
  webhookEvents: {
    id: string;
    provider: string;
    eventType: string | null;
    attempts: number;
    lastError: string | null;
    nextAttemptAt: string | null;
    transactionId: string | null;
    createdAt: string;
    processedAt: string | null;
  }[];
  timeline: { id: string; type: string; title: string; status?: string | null; detail?: string | null; amount?: string; currency?: string; occurredAt: string }[];
};

export type AdminWithdrawalsResponse = {
  success: true;
  data: { items: AdminWithdrawal[]; nextCursor: string | null; summaryByCurrency: AdminWithdrawalSummary[] };
};
export type AdminWithdrawalDetailsResponse = { success: true; data: AdminWithdrawalDetails };

export function getAdminWithdrawals(token: string, query: AdminWithdrawalQuery = {}) {
  const params = new URLSearchParams();
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.cursor) params.set('cursor', query.cursor);
  if (query.status) params.set('status', query.status);
  if (query.provider) params.set('provider', query.provider);
  if (query.currency?.trim()) params.set('currency', query.currency.trim().toUpperCase());
  if (query.from) params.set('from', query.from);
  if (query.to) params.set('to', query.to);
  if (query.search?.trim()) params.set('search', query.search.trim());
  if (query.seeker?.trim()) params.set('seeker', query.seeker.trim());
  const queryString = params.toString();
  return request<AdminWithdrawalsResponse>({ method: 'GET', endpoint: `/admin/withdrawals${queryString ? `?${queryString}` : ''}`, token });
}

export function getAdminWithdrawal(token: string, id: string) {
  return request<AdminWithdrawalDetailsResponse>({ method: 'GET', endpoint: `/admin/withdrawals/${encodeURIComponent(id)}`, token });
}

export type AdminConversionOperation = {
  id: string;
  escrowId: string;
  seekerId: string;
  sourceCurrency: string;
  destinationCurrency: string;
  sourceAmount: string;
  convertedAmount: string | null;
  status: 'BLOCKED' | 'QUOTED' | 'SUBMITTED' | 'UNCERTAIN' | 'CONFIRMED' | 'FAILED' | 'RECONCILIATION_REQUIRED';
  statusReason: string | null;
  providerTransactionId: string | null;
  reconciliationAttempts: number;
  createdAt: string;
  updatedAt: string;
  lastReconciledAt: string | null;
  events: { id: string; actorUserId: string | null; eventType: string; fromStatus: string | null; toStatus: string; reason: string | null; createdAt: string }[];
};

export type AdminConversionOperationsResponse = {
  success: true;
  data: { items: AdminConversionOperation[]; nextCursor: string | null };
};

export type AdminPlatformFeeConfiguration = {
  key: string;
  percentage: string;
  withdrawalPercentage: string;
  isActive: boolean;
  updatedAt: string;
};

export type AdminPlatformFeeResponse = {
  success: true;
  data: { configuration: AdminPlatformFeeConfiguration };
};

export function getAdminPlatformFee(token: string) {
  return request<AdminPlatformFeeResponse>({ method: 'GET', endpoint: '/admin/platform-fee', token });
}

export function updateAdminPlatformFee(payload: { percentage?: string; withdrawalPercentage?: string }, token: string) {
  return request<AdminPlatformFeeResponse>({ method: 'PATCH', endpoint: '/admin/platform-fee', body: payload, token });
}

export function getAdminPayments(token: string, query: AdminPaymentsQuery = {}) {
  const params = new URLSearchParams();
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.cursor) params.set('cursor', query.cursor);
  if (query.status) params.set('status', query.status);
  if (query.paymentType) params.set('paymentType', query.paymentType);
  if (query.provider) params.set('provider', query.provider);
  if (query.currency?.trim()) params.set('currency', query.currency.trim().toUpperCase());
  if (query.from) params.set('from', query.from);
  if (query.to) params.set('to', query.to);
  if (query.search?.trim()) params.set('search', query.search.trim());
  const queryString = params.toString();
  return request<AdminPaymentsResponse>({ method: 'GET', endpoint: `/admin/payments${queryString ? `?${queryString}` : ''}`, token });
}

export function reconcileAdminFlutterwavePayment(paymentId: string, token: string) {
  return request<{
    success: true;
    data: {
      paymentId: string;
      status: AdminPaymentStatus;
      transactionId: string | null;
      verifiedAt: string | null;
      localResolution: 'CHECKOUT_ABANDONED' | null;
      manualReviewRequired: boolean;
    };
  }>({ method: 'POST', endpoint: `/admin/payments/${encodeURIComponent(paymentId)}/reconcile`, token });
}

export function getAdminConversionOperations(token: string, query: { status?: AdminConversionOperation['status'] | ''; staleMinutes?: number } = {}) {
  const params = new URLSearchParams({ limit: '50' });
  if (query.status) params.set('status', query.status);
  if (query.staleMinutes) params.set('staleMinutes', String(query.staleMinutes));
  return request<AdminConversionOperationsResponse>({
    method: 'GET',
    endpoint: `/admin/conversion-operations?${params.toString()}`,
    token,
  });
}

export type AdminSubscriptionPlan = {
  id: string;
  key: string;
  name: string;
  description: string | null;
  price: string | null;
  currency: string | null;
  billingInterval: 'MONTHLY';
  active: boolean;
  public: boolean;
  displayOrder: number;
  benefits: string[];
  entitlements: { key: string; displayName: string; description: string | null; isActive: boolean }[];
  availableEntitlements?: { key: string; displayName: string; description: string | null; isActive: boolean }[];
  aiAllowance: number | null;
  aiUnlimited: boolean;
  featureConfig: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

export type AdminSubscriptionPayment = {
  id: string;
  amount: string | null;
  currency: string;
  status: string;
  provider: string;
  providerReference: string;
  transactionId: string | null;
  verifiedAt: string | null;
  createdAt: string;
};

export type AdminSubscription = {
  id: string;
  userId: string;
  seeker: { id: string; name: string; email: string };
  plan: { id: string; key: string; name: string };
  status: 'PENDING' | 'ACTIVE' | 'EXPIRED' | 'CANCELLED' | 'FAILED';
  startDate: string | null;
  endDate: string | null;
  priceSnapshot: string | null;
  currencySnapshot: string | null;
  billingInterval: 'MONTHLY' | null;
  cancelledAt: string | null;
  cancellationReason: string | null;
  nextRenewalAt: string | null;
  latestPayment: AdminSubscriptionPayment | null;
  createdAt: string;
  updatedAt: string;
};

export type AdminSubscriptionSummary = {
  subscriptionCounts: { total: number; active: number; pending: number; expired: number; cancelled: number; failed: number };
  plans: { planKey: string; active: number }[];
  payments: { successful: number; failed: number };
  revenue: { currency: string; amount: string }[];
};

export type AdminSubscriptionsQuery = {
  limit?: number;
  cursor?: string;
  status?: AdminSubscription['status'];
  plan?: string;
  currency?: string;
  from?: string;
  to?: string;
  search?: string;
};

export type AdminSubscriptionPlanPayload = {
  key: string;
  displayName: string;
  description?: string | null;
  price?: number | null;
  currency?: string | null;
  billingInterval: 'MONTHLY';
  isActive: boolean;
  isPublic: boolean;
  displayOrder: number;
  benefits: string[];
  entitlementKeys: string[];
  aiAllowance?: number;
  aiUnlimited?: boolean;
  featureConfig?: Record<string, unknown>;
};

export type AdminSubscriptionTrialSettings = {
  id: string;
  trialEnabled: boolean;
  trialDurationDays: number;
  trialPlanKey: string;
  updatedAt?: string;
};

export type AdminSubscriptionTrialSettingsPayload = Pick<AdminSubscriptionTrialSettings, 'trialEnabled' | 'trialDurationDays' | 'trialPlanKey'>;

export function getAdminSubscriptionPlans(token: string) {
  return request<{ success: true; data: { plans: AdminSubscriptionPlan[]; availableEntitlements: AdminSubscriptionPlan['entitlements'] } }>({ method: 'GET', endpoint: '/admin/subscription-plans', token });
}

export function getAdminSubscriptionTrialSettings(token: string) {
  return request<{ success: true; data: { settings: AdminSubscriptionTrialSettings } }>({ method: 'GET', endpoint: '/admin/subscription-trial-settings', token });
}

export function updateAdminSubscriptionTrialSettings(payload: AdminSubscriptionTrialSettingsPayload, token: string) {
  return request<{ success: true; data: { settings: AdminSubscriptionTrialSettings } }>({ method: 'PATCH', endpoint: '/admin/subscription-trial-settings', body: payload, token });
}

export function createAdminSubscriptionPlan(payload: AdminSubscriptionPlanPayload, token: string) {
  return request<{ success: true; data: { plan: AdminSubscriptionPlan } }>({ method: 'POST', endpoint: '/admin/subscription-plans', body: payload, token });
}

export function updateAdminSubscriptionPlan(planId: string, payload: Partial<AdminSubscriptionPlanPayload>, token: string) {
  return request<{ success: true; data: { plan: AdminSubscriptionPlan } }>({ method: 'PATCH', endpoint: `/admin/subscription-plans/${encodeURIComponent(planId)}`, body: payload, token });
}

export function getAdminSubscriptionSummary(token: string) {
  return request<{ success: true; data: AdminSubscriptionSummary }>({ method: 'GET', endpoint: '/admin/subscriptions/summary', token });
}

export function getAdminSubscriptions(token: string, query: AdminSubscriptionsQuery = {}) {
  const params = new URLSearchParams();
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.cursor) params.set('cursor', query.cursor);
  if (query.status) params.set('status', query.status);
  if (query.plan) params.set('plan', query.plan);
  if (query.currency?.trim()) params.set('currency', query.currency.trim().toUpperCase());
  if (query.from) params.set('from', query.from);
  if (query.to) params.set('to', query.to);
  if (query.search?.trim()) params.set('search', query.search.trim());
  const queryString = params.toString();
  return request<{ success: true; data: { items: AdminSubscription[]; nextCursor: string | null } }>({ method: 'GET', endpoint: `/admin/subscriptions${queryString ? `?${queryString}` : ''}`, token });
}

export function getAdminSubscription(id: string, token: string) {
  return request<{ success: true; data: { subscription: AdminSubscription & { payments: AdminSubscriptionPayment[]; events: { id: string; eventType: string; occurredAt: string; providerReference: string | null }[] } } }>({ method: 'GET', endpoint: `/admin/subscriptions/${encodeURIComponent(id)}`, token });
}

export type SeekerSubscriptionPlan = {
  id: string;
  key: string;
  displayName: string;
  description: string | null;
  price: string | null;
  currency: string | null;
  billingInterval: 'MONTHLY';
  active: boolean;
  public: boolean;
  benefits: string[];
  entitlements?: string[];
  aiAllowance?: number | null;
  aiUnlimited?: boolean;
  featureConfig?: Record<string, unknown>;
};

export type SeekerSubscriptionState = {
  subscriptions: Array<{
    id: string;
    userId: string;
    planId: string;
    status: string;
    priceSnapshot: string | null;
    currencySnapshot: string | null;
    billingIntervalSnapshot: 'MONTHLY' | null;
    startDate: string | null;
    endDate: string | null;
    cancelledAt: string | null;
    cancellationReason: string | null;
    nextRenewalAt: string | null;
    createdAt: string;
    updatedAt: string;
    plan: SeekerSubscriptionPlan | null;
    payments: Array<{ id: string; subscriptionId: string | null; providerReference: string; transactionId: string | null; amount: string | null; currency: string; status: string; paymentType: string; provider: string; verifiedAt: string | null; createdAt: string; checkoutUrl: string | null; checkoutExpiresAt: string | null; cancellationRequested: boolean; checkoutSessionExpiredAt: string | null; locallyAbandoned?: boolean; manualReviewRequired?: boolean }>;
  }>;
  currentSubscription: SeekerSubscriptionState['subscriptions'][number] | null;
  activeSubscription: SeekerSubscriptionState['subscriptions'][number] | null;
  activeTrial: { id: string; grantedPlanKey: string; status: string; startAt: string; endAt: string; durationDays: number; source: string | null } | null;
  aiUsage: { userId: string; planKey: string; source: string; limit: number | null; used: number; remaining: number | null; allowed: boolean; unlimited?: boolean };
  currentPlan: SeekerSubscriptionPlan;
};

export type SeekerTrialOffer = {
  available: boolean;
  durationDays: number;
  trialPlanKey: string;
};

export type SeekerSubscriptionCheckoutRecord = {
  id: string;
  userId: string;
  planId: string;
  status: string;
  plan: { id: string; key: string; displayName: string } | null;
};

export type SeekerSubscriptionPaymentRecord = {
  id: string;
  subscriptionId: string | null;
  providerReference: string;
  transactionId: string | null;
  amount: string | null;
  currency: string;
  status: string;
  paymentType: string;
  provider: string;
  verifiedAt: string | null;
  createdAt: string;
  checkoutUrl: string | null;
  checkoutExpiresAt: string | null;
  cancellationRequested: boolean;
  checkoutSessionExpiredAt: string | null;
  locallyAbandoned?: boolean;
  manualReviewRequired?: boolean;
};

export function getSeekerSubscriptionPlans(token: string) {
  return request<{ success: true; data: { plans: SeekerSubscriptionPlan[] } }>({ method: 'GET', endpoint: '/seeker/subscription-plans', token });
}

export function getSeekerSubscriptions(token: string) {
  return request<{ success: true; data: SeekerSubscriptionState }>({ method: 'GET', endpoint: '/seeker/subscriptions', token });
}

export function getSeekerTrialOffer(token: string) {
  return request<{ success: true; data: { offer: SeekerTrialOffer } }>({ method: 'GET', endpoint: '/seeker/subscriptions/trial', token });
}

export function startSeekerFreeTrial(token: string) {
  return request<{ success: true; data: { trial: SeekerSubscriptionState['activeTrial'] } }>({ method: 'POST', endpoint: '/seeker/subscriptions/trial', token });
}

export type AiSuggestion = { section: string; suggestion: string; reason: string };
export type AiProfileResponse = { success: true; data: { suggestions: AiSuggestion[] } };
export type AiCvResponse = { success: true; data: { summary: string | null; suggestions: { section: string; original: string; suggested: string; reason: string }[] } };
export type AiApplicationResponse = { success: true; data: { coverLetter: string; alignmentPoints: string[]; strengths: string[]; gaps: string[] } };

export function requestProfileAssistant(body: Record<string, unknown>, token: string) {
  return request<AiProfileResponse>({ method: 'POST', endpoint: '/seeker/ai/profile-assistant', body, token });
}

export function requestCvOptimizer(body: Record<string, unknown>, token: string) {
  return request<AiCvResponse>({ method: 'POST', endpoint: '/seeker/ai/cv-optimizer', body, token });
}

export function requestApplicationAssistance(body: Record<string, unknown>, token: string) {
  return request<AiApplicationResponse>({ method: 'POST', endpoint: '/seeker/ai/application-assistance', body, token });
}

export function generateApplicationCoverLetter(body: { applicationId?: string; jobId?: string; request?: string; coverLetter?: string }, token: string) {
  return request<{ success: true; data: { coverLetter: string; planKey: string; remaining: number } }>({ method: 'POST', endpoint: '/seeker/applications/cover-letter/generate', body, token });
}

export function createSeekerSubscriptionCheckout(planId: string, token: string, idempotencyKey?: string) {
  return request<{ success: true; data: { alreadyInitialized: boolean; initializing?: boolean; checkoutUrl: string | null; payment: SeekerSubscriptionPaymentRecord; subscription: SeekerSubscriptionCheckoutRecord | null } }>({
    method: 'POST',
    endpoint: '/seeker/subscriptions/checkout',
    body: { planId, ...(idempotencyKey ? { idempotencyKey } : {}) },
    token,
  });
}

export function verifySeekerSubscriptionPayment(providerReference: string | undefined, transactionId: string | undefined, token: string, returnFailureState = false) {
  return request<{ success: true; data: { payment: SeekerSubscriptionPaymentRecord; subscription: SeekerSubscriptionCheckoutRecord | null; alreadyVerified: boolean; pending?: boolean; failed?: boolean; cancelled?: boolean; locallyAbandoned?: boolean; manualReviewRequired?: boolean; failureType?: 'failed' | 'cancelled' | 'abandoned' } }>({
    method: 'POST',
    endpoint: '/seeker/subscriptions/verify',
    body: { ...(providerReference ? { providerReference } : {}), ...(transactionId ? { transactionId } : {}), ...(returnFailureState ? { returnFailureState: true } : {}) },
    token,
  });
}

export function cancelSeekerSubscriptionPayment(providerReference: string, transactionId: string | undefined, token: string) {
  return request<{ success: true; data: { status: 'PROCESSING' | 'SUCCESSFUL' | 'FAILED' | 'CANCELLED'; cancellationRequested?: boolean } }>({
    method: 'POST',
    endpoint: '/seeker/subscriptions/payment/cancel',
    body: { providerReference, ...(transactionId ? { transactionId } : {}) },
    token,
  });
}

export type SiteContentResponse = { success: true; data: { content: Record<string, unknown> } };

export function getSiteContent() {
  return request<SiteContentResponse>({ method: 'GET', endpoint: '/content' });
}

export function updateAdminSiteContent(token: string, pageKey: string, content: unknown) {
  return request<{ success: true; data: { page: { pageKey: string; content: unknown; updatedAt: string } } }>({ method: 'PUT', endpoint: '/admin/content', body: { pageKey, content }, token });
}

export function uploadAdminAboutTeamImage(token: string, image: File) {
  const body = new FormData();
  body.append('image', image);
  return request<{ success: true; data: { imageUrl: string } }>({
    method: 'POST',
    endpoint: '/admin/content/about/team-images',
    body,
    token,
  });
}

export function getAdminJob(jobId: string, token: string) {
  return request<AdminJobResponse>({ method: 'GET', endpoint: `/admin/jobs/${encodeURIComponent(jobId)}`, token });
}

export type AdminReleaseCandidate = {
  contractId: string;
  job: { id: string; title: string };
  employer: { id: string; firstName: string; lastName: string; email: string };
  seeker: { id: string; firstName: string; lastName: string; email: string };
  freelance: {
    agreedAmount: string;
    currency: string;
    duration: string | null;
    startMode: 'IMMEDIATE' | 'SCHEDULED' | null;
    platformFeePercentage: string;
    platformFeeAmount: string;
    seekerNetAmount: string;
    completionSubmittedAt: string | null;
    employerCompletionConfirmedAt: string | null;
    workStatus: string;
    escrow: {
      id: string;
      grossAmount: string;
      platformFeeAmount: string;
      seekerNetAmount: string;
      status: string;
      fundingVerified: boolean;
      fundingState: 'VERIFIED_FUNDED' | 'UNFUNDED' | 'PENDING_OR_UNVERIFIED' | 'MANUAL_REVIEW' | 'DISPUTE_REVIEW' | 'REFUND_REVIEW';
      matchedFundingPayment: {
        id: string;
        provider: AdminPaymentProvider;
        providerReference: string;
        transactionId: string;
        amount: string;
        currency: string;
        status: string;
        verifiedAt: string;
      } | null;
      fundingPayments: Array<{
        id: string;
        provider: AdminPaymentProvider;
        providerReference: string;
        transactionId: string | null;
        amount: string;
        currency: string;
        status: string;
        verifiedAt: string | null;
      }>;
      disputes: Array<{ id: string; status: string; openedAt: string }>;
      refunds: Array<{
        id: string;
        amount: string;
        currency: string;
        provider: AdminPaymentProvider;
        providerReference: string | null;
        status: string;
        requestedAt: string;
      }>;
      refundedAmount: string;
      manualReviewIndicators: string[];
      releaseEligibleAt: string | null;
      releasedAmount: string;
      releasedAt: string | null;
    };
  };
};

export type AdminReleaseCandidatesResponse = {
  success: true;
  data: { contracts: AdminReleaseCandidate[]; pagination: PagePagination };
};

export function getAdminReleaseCandidates(token: string, page = 1, limit = 20) {
  return request<AdminReleaseCandidatesResponse>({ method: 'GET', endpoint: `/admin/contracts/release-eligible?page=${page}&limit=${limit}`, token });
}

export function releaseAdminContract(contractId: string, token: string) {
  return request<{ success: true; message: string; data: { alreadyReleased: boolean; escrow: { escrowId: string; contractId: string; status: string; releasedAmount: string; currency: string; releasedAt: string } } }>({
    method: 'POST',
    endpoint: `/admin/contracts/${encodeURIComponent(contractId)}/release`,
    token,
  });
}

export function approveAdminJob(jobId: string, token: string) {
  return request<AdminJobResponse>({ method: 'PATCH', endpoint: `/admin/jobs/${encodeURIComponent(jobId)}/approve`, token });
}

export function removeAdminJob(jobId: string, token: string) {
  return request<AdminJobResponse>({ method: 'PATCH', endpoint: `/admin/jobs/${encodeURIComponent(jobId)}/remove`, token });
}

export function rejectAdminJob(jobId: string, rejectionReason: string, token: string) {
  return request<AdminJobResponse>({
    method: 'PATCH',
    endpoint: `/admin/jobs/${encodeURIComponent(jobId)}/reject`,
    body: { rejectionReason },
    token,
  });
}

export function createAdminJob(employerId: string, payload: EmployerJobPayload, token: string) {
  return request<AdminJobResponse>({
    method: 'POST',
    endpoint: '/admin/jobs',
    body: { employerId, ...payload },
    token,
  });
}

export function updateAdminJob(jobId: string, payload: EmployerJobPayload, token: string) {
  return request<AdminJobResponse>({
    method: 'PATCH',
    endpoint: `/admin/jobs/${encodeURIComponent(jobId)}`,
    body: payload,
    token,
  });
}

export function createEmployerJob(payload: EmployerJobPayload, token: string) {
  return request<EmployerJobResponse>({ method: 'POST', endpoint: '/employer/jobs', body: payload, token });
}

export function updateEmployerJob(jobId: string, payload: EmployerJobPayload, token: string) {
  return request<EmployerJobResponse>({ method: 'PATCH', endpoint: `/employer/jobs/${encodeURIComponent(jobId)}`, body: payload, token });
}

export function closeEmployerJob(jobId: string, token: string) {
  return request<EmployerJobResponse>({ method: 'PATCH', endpoint: `/employer/jobs/${encodeURIComponent(jobId)}/close`, token });
}

export function getEmployerApplications(jobId: string, token: string, page = 1, limit = 20) {
  return request<EmployerApplicationsResponse>({ method: 'GET', endpoint: `/employer/jobs/${encodeURIComponent(jobId)}/applications?page=${page}&limit=${limit}`, token });
}

export function createEmployerInterview(jobId: string, applicationId: string, payload: InterviewSchedulePayload, token: string) {
  return request<InterviewResponse>({
    method: 'POST',
    endpoint: `/employer/jobs/${encodeURIComponent(jobId)}/applications/${encodeURIComponent(applicationId)}/interviews`,
    body: payload,
    token,
  });
}

export function getEmployerInterviews(token: string, page = 1, limit = 20) {
  return request<InterviewListResponse>({ method: 'GET', endpoint: `/employer/interviews?page=${page}&limit=${limit}`, token });
}

export function getEmployerInterview(interviewId: string, token: string) {
  return request<InterviewResponse>({ method: 'GET', endpoint: `/employer/interviews/${encodeURIComponent(interviewId)}`, token });
}

export function rescheduleEmployerInterview(interviewId: string, payload: InterviewSchedulePayload, token: string) {
  return request<InterviewResponse>({
    method: 'PATCH',
    endpoint: `/employer/interviews/${encodeURIComponent(interviewId)}`,
    body: payload,
    token,
  });
}

export function cancelEmployerInterview(interviewId: string, reason: string, token: string) {
  return request<InterviewResponse>({
    method: 'POST',
    endpoint: `/employer/interviews/${encodeURIComponent(interviewId)}/cancel`,
    body: { reason },
    token,
  });
}

export function getSeekerInterviews(token: string, page = 1, limit = 20) {
  return request<InterviewListResponse>({ method: 'GET', endpoint: `/seeker/interviews?page=${page}&limit=${limit}`, token });
}

export function getSeekerInterview(interviewId: string, token: string) {
  return request<InterviewResponse>({ method: 'GET', endpoint: `/seeker/interviews/${encodeURIComponent(interviewId)}`, token });
}

export function getAdminJobApplications(jobId: string, token: string) {
  return request<AdminApplicationsResponse>({ method: 'GET', endpoint: `/admin/jobs/${encodeURIComponent(jobId)}/applications`, token });
}

export function getAdminJobApplication(jobId: string, applicationId: string, token: string) {
  return request<AdminApplicationResponse>({ method: 'GET', endpoint: `/admin/jobs/${encodeURIComponent(jobId)}/applications/${encodeURIComponent(applicationId)}`, token });
}

export function getEmployerApplication(jobId: string, applicationId: string, token: string) {
  return request<EmployerApplicationResponse>({ method: 'GET', endpoint: `/employer/jobs/${encodeURIComponent(jobId)}/applications/${encodeURIComponent(applicationId)}`, token });
}

export function updateEmployerApplicationStatus(jobId: string, applicationId: string, status: EmployerApplicationStatus, token: string) {
  return request<EmployerApplicationResponse>({
    method: 'PATCH',
    endpoint: `/employer/jobs/${encodeURIComponent(jobId)}/applications/${encodeURIComponent(applicationId)}/status`,
    body: { status },
    token,
  });
}

export function updateAdminApplicationStatus(jobId: string, applicationId: string, status: EmployerApplicationStatus, token: string) {
  return request<AdminApplicationResponse>({
    method: 'PATCH',
    endpoint: `/admin/jobs/${encodeURIComponent(jobId)}/applications/${encodeURIComponent(applicationId)}/status`,
    body: { status },
    token,
  });
}

export function selectContractApplication(jobId: string, applicationId: string, token: string) {
  return request<{ success: true; data: { selection: { contractId: string; applicationId: string; status: 'PAYMENT_PENDING' } } }>({
    method: 'POST',
    endpoint: `/employer/jobs/${encodeURIComponent(jobId)}/applications/${encodeURIComponent(applicationId)}/select-contract`,
    token,
  });
}

export function selectAdminContractApplication(jobId: string, applicationId: string, token: string) {
  return request<{ success: true; data: { selection: { contractId: string; applicationId: string; status: 'PAYMENT_PENDING' } } }>({
    method: 'POST',
    endpoint: `/admin/jobs/${encodeURIComponent(jobId)}/applications/${encodeURIComponent(applicationId)}/select-contract`,
    token,
  });
}

export type ContractPayment = {
  id: string;
  amount: string;
  currency: string;
  transactionId: string | null;
  status: string;
  paymentType: string;
  provider?: string | null;
  providerReference?: string | null;
  checkoutUrl?: string | null;
  checkoutExpiresAt?: string | null;
  cancellationRequested?: boolean;
  checkoutSessionExpiredAt?: string | null;
  locallyAbandoned?: boolean;
  providerCancellationConfirmed?: boolean;
  manualReviewRequired?: boolean;
  manualReviewReason?: string | null;
  verifiedAt: string | null;
  createdAt: string;
};

export type EmployerContractStatus = 'PENDING' | 'ACTIVE' | 'IN_PROGRESS' | 'COMPLETED' | 'ENDED' | 'DISPUTED' | 'CANCELLED';

export type ContractData = {
  id: string;
  contractId?: string;
  applicationId: string;
  jobId: string;
  employerId: string;
  seekerId: string;
  type: string;
  status: string;
  startDate: string | null;
  expectedEndDate: string | null;
  completedAt?: string | null;
  endedAt?: string | null;
  cancelledAt?: string | null;
  employerArchivedAt?: string | null;
  job: { id: string; title: string; description?: string; jobType?: string; engagementType?: string };
  application?: { id: string; status: string; createdAt: string } | null;
  employer: { id: string; firstName: string; lastName: string; companyName?: string | null };
  isAdminOwned?: boolean;
  seeker: {
    id: string;
    firstName: string;
    lastName: string;
    professionalTitle?: string | null;
    profilePictureUrl?: string | null;
  };
  createdAt: string;
  updatedAt: string;
  funding?: {
    projectAmount: string | null;
    percentage: string | null;
    feeAmount: string | null;
    totalEmployerPayment: string | null;
    seekerEntitlement: string | null;
    currency: string;
    fundedAmount: string | null;
    escrowStatus: string | null;
    paymentStatus: string | null;
  } | null;
  availableActions?: {
    fund: boolean;
    cancel: boolean;
    confirmCompletion: boolean;
    delete: boolean;
    archive?: boolean;
  };
  freelance: {
    id: string;
    agreedAmount: string;
    currency: string;
    duration: string | null;
    startMode: 'IMMEDIATE' | 'SCHEDULED' | null;
    platformFeePercentage: string | null;
    platformFeeAmount: string | null;
    seekerNetAmount: string | null;
    employerConfirmedAt: string | null;
    seekerConfirmedAt: string | null;
    employerCompletionConfirmedAt: string | null;
    completionSubmittedAt: string | null;
    completionNote: string | null;
    workStatus: string;
    expectedCompletionDate?: string | null;
    escrow: {
      id: string;
      grossAmount: string;
      platformFeeAmount: string;
      seekerNetAmount: string;
      currency: string;
      fundedAmount: string;
      releasedAmount: string;
      refundedAmount: string;
      status: string;
      fundedAt: string | null;
      releaseEligibleAt: string | null;
      releasedAt?: string | null;
      cancelledAt?: string | null;
      payments: ContractPayment[];
    } | null;
  } | null;
};

export type ContractActivity = {
  id: string;
  type: 'PROGRESS_UPDATE' | 'SUBMISSION' | 'REVISION_REQUEST' | 'FEEDBACK' | 'APPROVAL';
  status: 'IN_PROGRESS' | 'BLOCKED' | 'WAITING' | 'SUBMITTED_FOR_REVIEW' | 'REVISION_IN_PROGRESS' | null;
  description: string;
  links: string[];
  submissionVersion: number | null;
  parentActivityId: string | null;
  actor: string;
  createdAt: string;
  attachments: Array<{
    id: string;
    fileName: string;
    contentType: string;
    fileSize: number;
    createdAt: string;
  }>;
};

type ContractActivityResponse = { success: true; data: { activity: ContractActivity } };

export function getContractActivities(contractId: string, role: 'EMPLOYER' | 'SEEKER', token: string) {
  return request<{ success: true; data: { activities: ContractActivity[] } }>({
    method: 'GET',
    endpoint: `/${role.toLowerCase()}/contracts/${encodeURIComponent(contractId)}/activities`,
    token,
  });
}

export function updateContractProgress(
  contractId: string,
  payload: { description: string; status: NonNullable<ContractActivity['status']> },
  token: string,
) {
  return request<ContractActivityResponse>({
    method: 'POST',
    endpoint: `/seeker/contracts/${encodeURIComponent(contractId)}/progress`,
    body: payload,
    token,
  });
}

export function submitContractWork(
  contractId: string,
  payload: { description: string; links: string[]; files: File[] },
  token: string,
) {
  const body = new FormData();
  body.append('description', payload.description);
  body.append('links', JSON.stringify(payload.links));
  payload.files.forEach((file) => body.append('files', file));
  return request<ContractActivityResponse>({
    method: 'POST',
    endpoint: `/seeker/contracts/${encodeURIComponent(contractId)}/submissions`,
    body,
    token,
  });
}

export function reviewContractSubmission(
  contractId: string,
  activityId: string,
  payload: { action: 'REQUEST_REVISION' | 'FEEDBACK' | 'APPROVE'; description: string },
  token: string,
) {
  return request<ContractActivityResponse>({
    method: 'POST',
    endpoint: `/employer/contracts/${encodeURIComponent(contractId)}/submissions/${encodeURIComponent(activityId)}/review`,
    body: payload,
    token,
  });
}

export async function downloadContractWorkAttachment(
  contractId: string,
  activityId: string,
  attachmentId: string,
  role: 'EMPLOYER' | 'SEEKER',
  token: string,
): Promise<ApiResponse<Blob>> {
  try {
    const endpoint = `/${role.toLowerCase()}/contracts/${encodeURIComponent(contractId)}/activities/${encodeURIComponent(activityId)}/attachments/${encodeURIComponent(attachmentId)}`;
    const fetchResult = await fetchWithSessionRefresh(endpoint, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
    }, token);
    if (fetchResult.failure) return fetchResult.failure;
    const response = fetchResult.response;
    if (!response) {
      return { ok: false, status: 0, error: getUserFacingError(new Error('Failed to fetch'), 'upload') };
    }
    if (!response.ok) {
      const data = await response.json().catch(() => undefined) as { message?: string; error?: { message?: string; code?: string }; errors?: unknown } | undefined;
      if (!isCurrentAuthResponse(token, response.status)) return authContextChangedFailure;
      const normalizedError = normalizeApiError({
        status: response.status,
        message: data?.message ?? data?.error?.message ?? 'The attachment could not be loaded.',
        code: data?.error?.code,
        details: data?.errors,
        context: 'upload',
      });
      const safeDetails = normalizedError.fieldErrors
        ? Object.entries(normalizedError.fieldErrors).map(([field, message]) => ({ field, message }))
        : undefined;
      return { ok: false, status: response.status, error: { ...normalizedError, details: safeDetails } };
    }
    const data = await response.blob();
    if (!isCurrentAuthResponse(token, response.status)) return authContextChangedFailure;
    return { ok: true, status: response.status, data };
  } catch (error) {
    return { ok: false, status: 0, error: getUserFacingError(error, 'upload') };
  }
}

export type ContractResponse = { success: true; data: { contract: ContractData } };
export type AdminContractListEscrow = Pick<
  NonNullable<NonNullable<ContractData['freelance']>['escrow']>,
  'id' | 'grossAmount' | 'fundedAmount' | 'releasedAmount' | 'refundedAmount' | 'currency' | 'status' | 'fundedAt' | 'releaseEligibleAt' | 'releasedAt' | 'cancelledAt'
>;
export type AdminContractListItem = Omit<ContractData, 'freelance'> & {
  freelance: {
    id: string;
    agreedAmount: string;
    currency: string;
    workStatus: string;
    escrow: AdminContractListEscrow | null;
  } | null;
};
export type EmployerContractListResponse = {
  success: true;
  data: {
    contracts: ContractData[];
    pagination: {
      page: number;
      limit: number;
      total: number;
      totalPages: number;
    };
  };
};
export type AdminContractListResponse = {
  success: true;
  data: {
    contracts: AdminContractListItem[];
    pagination: {
      page: number;
      limit: number;
      total: number;
      totalPages: number;
    };
  };
};
export type ContractPaymentResponse = {
  success: true;
  data: {
    alreadyFunded: boolean;
    payment: ContractPayment & { providerReference: string; transactionId: string | null; checkoutUrl: string | null };
    contract?: ContractData;
  };
};

export type EmployerContractPaymentStatus = {
  payment: ContractPayment & { providerReference: string };
  fundingContext: 'EMPLOYER' | 'ADMIN';
  contract: {
    id: string;
    jobId: string;
    type: string;
    status: string;
    escrowStatus: string;
  };
  retryEligible: boolean;
  cancelEligible: boolean;
  providerConfirmationPending: boolean;
  message: string;
};

export type EmployerContractPaymentStatusResponse = {
  success: true;
  data: EmployerContractPaymentStatus;
};

export function getEmployerContract(contractId: string, token: string) {
  return request<ContractResponse>({ method: 'GET', endpoint: `/employer/contracts/${encodeURIComponent(contractId)}`, token });
}

export function cancelEmployerContract(contractId: string, token: string) {
  return request<ContractResponse>({ method: 'POST', endpoint: `/employer/contracts/${encodeURIComponent(contractId)}/cancel`, token });
}

export function deleteEmployerContract(contractId: string, token: string) {
  return request<{ success: true; data: { deleted: boolean; alreadyDeleted: boolean } }>({
    method: 'DELETE',
    endpoint: `/employer/contracts/${encodeURIComponent(contractId)}`,
    token,
  });
}

export function confirmEmployerContractTerms(contractId: string, token: string) {
  return request<ContractResponse>({ method: 'POST', endpoint: `/employer/contracts/${encodeURIComponent(contractId)}/confirm`, token });
}

export function getEmployerContracts(
  token: string,
  options: { page?: number; limit?: number; status?: EmployerContractStatus } = {},
) {
  const query = new URLSearchParams();
  if (options.page !== undefined) query.set('page', String(options.page));
  if (options.limit !== undefined) query.set('limit', String(options.limit));
  if (options.status) query.set('status', options.status);
  const search = query.toString();
  return request<EmployerContractListResponse>({
    method: 'GET',
    endpoint: `/employer/contracts${search ? `?${search}` : ''}`,
    token,
  });
}

export function getAdminContract(contractId: string, token: string) {
  return request<ContractResponse>({ method: 'GET', endpoint: `/admin/contracts/${encodeURIComponent(contractId)}`, token });
}

export function getAdminContracts(
  token: string,
  options: { page?: number; limit?: number; search?: string; status?: string; escrowStatus?: string; workStatus?: string } = {},
) {
  const query = new URLSearchParams();
  if (options.page !== undefined) query.set('page', String(options.page));
  if (options.limit !== undefined) query.set('limit', String(options.limit));
  if (options.search?.trim()) query.set('search', options.search.trim());
  if (options.status) query.set('status', options.status);
  if (options.escrowStatus) query.set('escrowStatus', options.escrowStatus);
  if (options.workStatus) query.set('workStatus', options.workStatus);
  const search = query.toString();
  return request<AdminContractListResponse>({
    method: 'GET',
    endpoint: `/admin/contracts${search ? `?${search}` : ''}`,
    token,
  });
}

export function cancelAdminContract(contractId: string, token: string) {
  return request<ContractResponse>({
    method: 'POST',
    endpoint: `/admin/contracts/${encodeURIComponent(contractId)}/cancel`,
    token,
  });
}

export function archiveAdminContract(contractId: string, token: string) {
  return request<{ success: true; data: { archived: boolean; alreadyArchived: boolean } }>({
    method: 'POST',
    endpoint: `/admin/contracts/${encodeURIComponent(contractId)}/archive`,
    token,
  });
}

export function initializeEmployerContractPayment(contractId: string, token: string, idempotencyKey: string) {
  return request<ContractPaymentResponse>({ method: 'POST', endpoint: `/employer/contracts/${encodeURIComponent(contractId)}/payment`, body: { idempotencyKey }, token });
}

export function initializeAdminContractPayment(contractId: string, token: string, idempotencyKey: string) {
  return request<ContractPaymentResponse>({ method: 'POST', endpoint: `/admin/contracts/${encodeURIComponent(contractId)}/payment`, body: { idempotencyKey }, token });
}

export function verifyEmployerContractPayment(contractId: string, payload: { providerReference?: string; transactionId: string }, token: string) {
  return request<{ success: true; data: { payment: ContractPayment; contract: ContractData } }>({ method: 'POST', endpoint: `/employer/contracts/${encodeURIComponent(contractId)}/payment/verify`, body: payload, token });
}

export function getEmployerContractPaymentStatus(
  contractId: string,
  payload: { providerReference: string; transactionId?: string },
  token: string,
) {
  return request<EmployerContractPaymentStatusResponse>({
    method: 'POST',
    endpoint: `/employer/contracts/${encodeURIComponent(contractId)}/payment/status`,
    body: payload,
    token,
  });
}

export function cancelEmployerContractPayment(
  contractId: string,
  payload: { providerReference: string; transactionId?: string },
  token: string,
) {
  return request<EmployerContractPaymentStatusResponse>({
    method: 'POST',
    endpoint: `/employer/contracts/${encodeURIComponent(contractId)}/payment/cancel`,
    body: payload,
    token,
  });
}

export function getAdminContractPaymentStatus(
  contractId: string,
  payload: { providerReference: string; transactionId?: string },
  token: string,
) {
  return request<EmployerContractPaymentStatusResponse>({
    method: 'POST',
    endpoint: `/admin/contracts/${encodeURIComponent(contractId)}/payment/status`,
    body: payload,
    token,
  });
}

export function cancelAdminContractPayment(
  contractId: string,
  payload: { providerReference: string; transactionId?: string },
  token: string,
) {
  return request<EmployerContractPaymentStatusResponse>({
    method: 'POST',
    endpoint: `/admin/contracts/${encodeURIComponent(contractId)}/payment/cancel`,
    body: payload,
    token,
  });
}

export function verifyAdminContractPayment(contractId: string, payload: { providerReference?: string; transactionId: string }, token: string) {
  return request<{ success: true; data: { payment: ContractPayment; contract: ContractData } }>({ method: 'POST', endpoint: `/admin/contracts/${encodeURIComponent(contractId)}/payment/verify`, body: payload, token });
}

export function confirmEmployerCompletion(contractId: string, token: string) {
  return request<ContractResponse>({ method: 'POST', endpoint: `/employer/contracts/${encodeURIComponent(contractId)}/confirm-completion`, token });
}

export function confirmAdminCompletion(contractId: string, token: string) {
  return request<ContractResponse>({ method: 'POST', endpoint: `/admin/contracts/${encodeURIComponent(contractId)}/confirm-completion`, token });
}

export function getSeekerContract(contractId: string, token: string) {
  return request<ContractResponse>({ method: 'GET', endpoint: `/seeker/contracts/${encodeURIComponent(contractId)}`, token });
}

export function confirmSeekerContractTerms(contractId: string, token: string) {
  return request<ContractResponse>({ method: 'POST', endpoint: `/seeker/contracts/${encodeURIComponent(contractId)}/confirm`, token });
}

export function submitSeekerCompletion(contractId: string, completionNote: string, token: string) {
  return request<ContractResponse>({ method: 'POST', endpoint: `/seeker/contracts/${encodeURIComponent(contractId)}/submit-completion`, body: { completionNote }, token });
}

export function createEmployerApplicationConversation(jobId: string, applicationId: string, token: string) {
  return request<EmployerConversationResponse>({
    method: 'POST',
    endpoint: `/employer/jobs/${encodeURIComponent(jobId)}/applications/${encodeURIComponent(applicationId)}/conversation`,
    token,
  });
}

export async function getEmployerApplicationResume(jobId: string, applicationId: string, token: string): Promise<ApiResponse<Blob>> {
  try {
    const endpoint = `/employer/jobs/${encodeURIComponent(jobId)}/applications/${encodeURIComponent(applicationId)}/resume`;
    const fetchResult = await fetchWithSessionRefresh(endpoint, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
    }, token);
    if (fetchResult.failure) return fetchResult.failure;
    const response = fetchResult.response;
    if (!response) {
      return { ok: false, status: 0, error: getUserFacingError(new Error('Failed to fetch'), 'upload') };
    }
    if (!response.ok) {
      const data = await response.json().catch(() => undefined) as { message?: string; error?: { message?: string; code?: string }; errors?: unknown } | undefined;
      if (!isCurrentAuthResponse(token, response.status)) return authContextChangedFailure;
      const normalizedError = normalizeApiError({
        status: response.status,
        message: data?.message ?? data?.error?.message ?? 'CV could not be loaded.',
        code: data?.error?.code,
        details: data?.errors,
        context: 'upload',
      });
      const safeDetails = normalizedError.fieldErrors
        ? Object.entries(normalizedError.fieldErrors).map(([field, message]) => ({ field, message }))
        : undefined;
      return { ok: false, status: response.status, error: { ...normalizedError, details: safeDetails } };
    }
    const data = await response.blob();
    if (!isCurrentAuthResponse(token, response.status)) return authContextChangedFailure;
    return { ok: true, status: response.status, data };
  } catch (error) {
    return { ok: false, status: 0, error: getUserFacingError(error, 'upload') };
  }
}

export async function getAdminJobApplicationResume(jobId: string, applicationId: string, token: string): Promise<ApiResponse<Blob>> {
  try {
    const endpoint = `/admin/jobs/${encodeURIComponent(jobId)}/applications/${encodeURIComponent(applicationId)}/resume`;
    const fetchResult = await fetchWithSessionRefresh(endpoint, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
    }, token);
    if (fetchResult.failure) return fetchResult.failure;
    const response = fetchResult.response;
    if (!response) {
      return { ok: false, status: 0, error: getUserFacingError(new Error('Failed to fetch'), 'upload') };
    }
    if (!response.ok) {
      const data = await response.json().catch(() => undefined) as { message?: string; error?: { message?: string; code?: string }; errors?: unknown } | undefined;
      if (!isCurrentAuthResponse(token, response.status)) return authContextChangedFailure;
      const normalizedError = normalizeApiError({
        status: response.status,
        message: data?.message ?? data?.error?.message ?? 'CV could not be loaded.',
        code: data?.error?.code,
        details: data?.errors,
        context: 'upload',
      });
      const safeDetails = normalizedError.fieldErrors
        ? Object.entries(normalizedError.fieldErrors).map(([field, message]) => ({ field, message }))
        : undefined;
      return { ok: false, status: response.status, error: { ...normalizedError, details: safeDetails } };
    }
    const data = await response.blob();
    if (!isCurrentAuthResponse(token, response.status)) return authContextChangedFailure;
    return { ok: true, status: response.status, data };
  } catch (error) {
    return { ok: false, status: 0, error: getUserFacingError(error, 'upload') };
  }
}

export function getEmployerConversations(token: string, page = 1, limit = 20) {
  return request<EmployerConversationsResponse>({ method: 'GET', endpoint: `/employer/conversations?page=${page}&limit=${limit}`, token });
}

export function getEmployerConversation(conversationId: string, token: string) {
  return request<EmployerConversationResponse>({ method: 'GET', endpoint: `/employer/conversations/${encodeURIComponent(conversationId)}`, token });
}

export function getEmployerConversationMessages(conversationId: string, token: string, options: { limit?: number; cursor?: string } = {}) {
  const params = new URLSearchParams();
  params.set('limit', String(options.limit ?? 50));
  if (options.cursor) params.set('cursor', options.cursor);
  return request<EmployerMessagesResponse>({ method: 'GET', endpoint: `/employer/conversations/${encodeURIComponent(conversationId)}/messages?${params.toString()}`, token });
}

export function sendEmployerMessage(conversationId: string, body: string, token: string, clientMessageId?: string) {
  return request<EmployerMessageResponse>({
    method: 'POST',
    endpoint: `/employer/conversations/${encodeURIComponent(conversationId)}/messages`,
    body: { body, ...(clientMessageId ? { clientMessageId } : {}) },
    token,
  });
}

export function markEmployerConversationAsRead(conversationId: string, token: string) {
  return request<EmployerReadResponse>({ method: 'PATCH', endpoint: `/employer/conversations/${encodeURIComponent(conversationId)}/read`, token });
}

export function getSeekerJobs(query: SeekerJobsQuery, token: string) {
  const params = new URLSearchParams();
  if (query.search?.trim()) params.set('search', query.search.trim());
  if (query.location?.trim()) params.set('location', query.location.trim());
  if (query.jobType) params.set('jobType', query.jobType);
  if (query.skills?.length) params.set('skills', query.skills.join(','));
  params.set('limit', String(query.limit ?? 25));
  if (query.cursor) params.set('cursor', query.cursor);

  return request<SeekerJobsResponse>({
    method: 'GET',
    endpoint: `/seeker/jobs?${params.toString()}`,
    token,
  });
}

export type SeekerRecommendation = {
  job: SeekerJobListItem;
  matchScore: number;
  matchedSkills: string[];
  totalJobSkills: number;
};

export type SeekerRecommendationsResponse = {
  success: true;
  data: {
    recommendations: SeekerRecommendation[];
    nextCursor: string | null;
  };
};

export function getSeekerRecommendations(query: { limit?: number; cursor?: string }, token: string) {
  const params = new URLSearchParams();
  params.set('limit', String(query.limit ?? 25));
  if (query.cursor) params.set('cursor', query.cursor);
  return request<SeekerRecommendationsResponse>({ method: 'GET', endpoint: `/seeker/recommendations?${params.toString()}`, token });
}

export type SavedJob = { id: string; savedAt: string; job: SeekerJobListItem };
export type JobAlert = { id: string; name: string; keywords: string | null; skills: string[]; location: string | null; jobType: 'NORMAL_EMPLOYMENT' | 'FREELANCE_PROJECT' | null; workArrangement: 'REMOTE' | 'HYBRID' | 'ONSITE' | null; salaryMin: number | null; salaryMax: number | null; isActive: boolean; lastRunAt: string | null; createdAt: string; updatedAt: string };
export type PremiumFeatureResult = { success: true; data: Record<string, unknown> };

export function getSavedJobs(token: string) {
  return request<{ success: true; data: { items: SavedJob[] } }>({ method: 'GET', endpoint: '/seeker/saved-jobs', token });
}

export function saveSeekerJob(jobId: string, token: string) {
  return request<{ success: true; data: { saved: boolean; id: string; limit: number | null } }>({ method: 'POST', endpoint: `/seeker/saved-jobs/${encodeURIComponent(jobId)}`, token });
}

export function unsaveSeekerJob(jobId: string, token: string) {
  return request<{ success: true; data: { saved: boolean } }>({ method: 'DELETE', endpoint: `/seeker/saved-jobs/${encodeURIComponent(jobId)}`, token });
}

export function getSeekerJobAlerts(token: string) {
  return request<{ success: true; data: { items: JobAlert[]; limits: { alerts: number; planKey: string } } }>({ method: 'GET', endpoint: '/seeker/job-alerts', token });
}

export function createSeekerJobAlert(body: Omit<JobAlert, 'id' | 'lastRunAt' | 'createdAt' | 'updatedAt'>, token: string) {
  return request<{ success: true; data: JobAlert }>({ method: 'POST', endpoint: '/seeker/job-alerts', body, token });
}

export function updateSeekerJobAlert(alertId: string, body: Partial<Omit<JobAlert, 'id' | 'lastRunAt' | 'createdAt' | 'updatedAt'>>, token: string) {
  return request<{ success: true; data: JobAlert }>({ method: 'PATCH', endpoint: `/seeker/job-alerts/${encodeURIComponent(alertId)}`, body, token });
}

export function deleteSeekerJobAlert(alertId: string, token: string) {
  return request<{ success: true; data: { deleted: boolean } }>({ method: 'DELETE', endpoint: `/seeker/job-alerts/${encodeURIComponent(alertId)}`, token });
}

export function getAdvancedProfileStrength(token: string) {
  return request<{ success: true; data: { score: number; dimensions: { label: string; score: number; complete: boolean }[]; strengths: string[]; recommendations: string[] } }>({ method: 'GET', endpoint: '/seeker/profile/strength', token });
}

export function getCareerRecommendations(token: string) {
  return request<{ success: true; data: { recommendations: { title: string; score: number; matchedSkills: string[] }[]; basedOn: { skills: string[]; currentTitle: string | null } } }>({ method: 'GET', endpoint: '/seeker/career-recommendations', token });
}

export function getSalaryInsights(token: string, params?: { title?: string; location?: string }) {
  const query = new URLSearchParams();
  if (params?.title) query.set('title', params.title);
  if (params?.location) query.set('location', params.location);
  return request<{ success: true; data: { sampleSize: number; message?: string; minimum?: number; maximum?: number; average?: number; currency?: string | null; ranges: { title: string; location: string; minimum: number | null; maximum: number | null; currency: string | null }[] } }>({ method: 'GET', endpoint: `/seeker/salary-insights${query.toString() ? `?${query}` : ''}`, token });
}

export type InterviewPreparation = { questions: { question: string; type: 'technical' | 'behavioral' | 'role'; guidance: string }[]; preparationAreas: string[]; answerFramework: string; remaining: number };
export type InterviewQuestion = { id: string; type: 'technical' | 'behavioral' | 'role' | 'situational'; question: string; answerType: 'multiple_choice' | 'text'; options: string[] };
export type InterviewStartResponse = { sessionId: string; sessionToken: string; questions: InterviewQuestion[]; remaining: number | null };
export type InterviewEvaluation = {
  readinessScore: number;
  categories: { technicalKnowledge: number; communication: number; problemSolving: number; roleUnderstanding: number; behavioralResponses: number };
  strengths: string[];
  improvementAreas: string[];
  recommendation: string;
};
export type InterviewAnswer = { questionId: string; answer: string };
export type SkillsGapResult = { matchedSkills: string[]; missingSkills: string[]; relatedSkills: string[]; priorities: string[]; recommendations: string[]; remaining: number };
export type CareerAssistantResult = { answer: string; nextSteps: string[]; referencedProfileData: string[]; remaining: number };
export function requestInterviewPreparation(body: { jobId: string }, token: string) { return request<{ success: true; data: InterviewPreparation }>({ method: 'POST', endpoint: '/seeker/ai/interview-preparation', body, token }); }
export function requestInterviewStart(body: { jobId: string }, token: string) { return request<{ success: true; data: InterviewStartResponse }>({ method: 'POST', endpoint: '/seeker/ai/interview/start', body, token }); }
export function requestInterviewEvaluation(body: { sessionToken: string; answers: InterviewAnswer[] }, token: string) { return request<{ success: true; data: InterviewEvaluation }>({ method: 'POST', endpoint: '/seeker/ai/interview/evaluate', body, token }); }
export function requestCareerAssistant(body: { question: string }, token: string) { return request<{ success: true; data: CareerAssistantResult }>({ method: 'POST', endpoint: '/seeker/ai/career-assistant', body, token }); }
export function requestSkillsGap(body: { jobId: string }, token: string) { return request<{ success: true; data: SkillsGapResult }>({ method: 'POST', endpoint: '/seeker/ai/skills-gap', body, token }); }
export function requestPersonalizedJobMatches(token: string) { return request<{ success: true; data: { matches: { jobId: string; score: number; rationale: string; job: SeekerJobListItem }[]; remaining: number } }>({ method: 'POST', endpoint: '/seeker/ai/job-matching', token }); }
export function getPremiumSupportRequests(token: string) { return request<{ success: true; data: { items: { id: string; subject: string; category: string; message: string; status: string; response: string | null; createdAt: string }[] } }>({ method: 'GET', endpoint: '/seeker/support/requests', token }); }
export function createPremiumSupportRequest(body: { subject: string; category: string; message: string }, token: string) { return request<{ success: true; data: { id: string; status: string } }>({ method: 'POST', endpoint: '/seeker/support/requests', body, token }); }

export function getSeekerApplications(token: string, page = 1, limit = 20) {
  return request<SeekerApplicationsResponse>({
    method: 'GET',
    endpoint: `/seeker/applications?page=${page}&limit=${limit}`,
    token,
  });
}

export function createSeekerApplication(payload: CreateSeekerApplicationPayload, token: string) {
  return request<CreateSeekerApplicationResponse>({
    method: 'POST',
    endpoint: '/seeker/applications',
    body: payload,
    token,
  });
}

export function getSeekerProfile(token: string) {
  return request<GetSeekerProfileResponse>({
    method: 'GET',
    endpoint: '/seeker/profile',
    token,
  });
}

export function updateSeekerProfile(payload: UpdateSeekerProfilePayload, token: string) {
  return request<UpdateSeekerProfileResponse>({
    method: 'PATCH',
    endpoint: '/seeker/profile',
    body: payload,
    token,
  });
}

export function updateSeekerCV(payload: UpdateSeekerCVPayload, token: string) {
  return request<UpdateSeekerCVResponse>({
    method: 'PATCH',
    endpoint: '/seeker/profile/cv',
    body: payload,
    token,
  });
}

export type ProfileFileResponse = {
  success: true;
  data: {
    profilePictureUrl?: string | null;
    resumeUrl?: string | null;
  };
};

export function uploadSeekerProfilePicture(file: File, token: string) {
  const body = new FormData();
  body.append('file', file);
  return request<ProfileFileResponse>({ method: 'POST', endpoint: '/seeker/profile/picture', body, token });
}

export function getSeekerProfilePicture(token: string) {
  return getProtectedBlob('/seeker/profile/picture', token, 'Profile picture could not be loaded.');
}

export function deleteSeekerProfilePicture(token: string) {
  return request<ProfileFileResponse>({ method: 'DELETE', endpoint: '/seeker/profile/picture', token });
}

export function uploadSeekerResume(file: File, token: string) {
  const body = new FormData();
  body.append('file', file);
  return request<ProfileFileResponse>({ method: 'POST', endpoint: '/seeker/profile/resume', body, token });
}

export function deleteSeekerResume(token: string) {
  return request<ProfileFileResponse>({ method: 'DELETE', endpoint: '/seeker/profile/resume', token });
}

export type SeekerMessage = {
  id: string;
  conversationId: string;
  senderId: string;
  body: string;
  clientMessageId: string | null;
  createdAt: string;
  readAt: string | null;
};

export type SeekerConversation = {
  id: string;
  employer: {
    id: string;
    firstName: string;
    lastName: string;
    companyName: string | null;
    companyLogoUrl: string | null;
  };
  job: { id: string; title: string; location: string; jobType: string } | null;
  application: { id: string; status: string; jobId: string } | null;
  lastMessage: SeekerMessage | null;
  lastMessageAt: string | null;
  unreadCount: number;
  invitation: SeekerInvitation | null;
};

export type SeekerConversationsResponse = {
  success: true;
  data: { conversations: SeekerConversation[]; pagination: PagePagination };
};

export type SeekerConversationResponse = {
  success: true;
  data: { conversation: SeekerConversation };
};

export type SeekerMessagesResponse = {
  success: true;
  data: { messages: SeekerMessage[]; nextCursor: string | null };
};

export type SeekerMessageResponse = {
  success: true;
  data: { message: SeekerMessage };
};

export type SeekerReadResponse = {
  success: true;
  data: { conversationId: string; unreadCount: number };
};

export function getSeekerConversations(token: string, page = 1, limit = 20) {
  return request<SeekerConversationsResponse>({ method: 'GET', endpoint: `/seeker/conversations?page=${page}&limit=${limit}`, token });
}

export function getSeekerConversation(conversationId: string, token: string) {
  return request<SeekerConversationResponse>({ method: 'GET', endpoint: `/seeker/conversations/${encodeURIComponent(conversationId)}`, token });
}

export function getSeekerConversationMessages(conversationId: string, token: string, options: { limit?: number; cursor?: string } = {}) {
  const params = new URLSearchParams();
  params.set('limit', String(options.limit ?? 50));
  if (options.cursor) params.set('cursor', options.cursor);
  return request<SeekerMessagesResponse>({ method: 'GET', endpoint: `/seeker/conversations/${encodeURIComponent(conversationId)}/messages?${params.toString()}`, token });
}

export function createSeekerConversationFromApplication(applicationId: string, token: string) {
  return request<SeekerConversationResponse>({ method: 'POST', endpoint: `/seeker/conversations/from-application/${encodeURIComponent(applicationId)}`, token });
}

export function sendSeekerMessage(conversationId: string, body: string, token: string, clientMessageId?: string) {
  return request<SeekerMessageResponse>({
    method: 'POST',
    endpoint: `/seeker/conversations/${encodeURIComponent(conversationId)}/messages`,
    body: { body, ...(clientMessageId ? { clientMessageId } : {}) },
    token,
  });
}

export function markSeekerConversationAsRead(conversationId: string, token: string) {
  return request<SeekerReadResponse>({ method: 'PATCH', endpoint: `/seeker/conversations/${encodeURIComponent(conversationId)}/read`, token });
}

export type SeekerPaymentSummary = {
  currency: string | null;
  availableBalance: string;
  pendingWithdrawalBalance: string;
  pendingEarnings: string;
  totalEarnings: string;
  totalWithdrawn: string;
  wallets: {
    currency: string;
    availableBalance: string;
    pendingWithdrawalBalance: string;
    pendingEarnings: string;
    totalEarnings: string;
    totalWithdrawn: string;
  }[];
  conversionEnabled: false;
};

export type SeekerPaymentItem = {
  id: string;
  jobTitle: string | null;
  employerName: string | null;
  amount: string;
  currency: string;
  platformFee: string | null;
  netAmount: string;
  status: string;
  date: string;
};

export type SeekerTransactionItem = {
  id: string;
  type: string;
  status: string | null;
  amount: string;
  currency: string;
  description: string | null;
  createdAt: string;
  balanceAfter: string | null;
};

export type SeekerWithdrawalItem = {
  id: string;
  amount: string;
  withdrawalFeePercentage: string;
  withdrawalFeeAmount: string;
  payoutAmount: string;
  currency: string;
  status: string;
  requestedAt: string;
  processingAt: string | null;
  completedAt: string | null;
  failedAt: string | null;
  failureReason: string | null;
  paymentMethod: { type: string; last4: string } | null;
};

export type SeekerPaymentPageResponse<T> = {
  success: true;
  data: T;
};

export function getSeekerPaymentSummary(token: string) {
  return request<SeekerPaymentPageResponse<SeekerPaymentSummary>>({ method: 'GET', endpoint: '/seeker/payments/summary', token });
}

export function provisionSeekerUsdWallet(token: string) {
  return request<SeekerPaymentPageResponse<{ wallet: { currency: 'USD' } }>>({
    method: 'POST',
    endpoint: '/seeker/payments/wallets/USD',
    token,
  });
}

export function getSeekerPayments(token: string, currency = 'NGN', cursor?: string) {
  const params = new URLSearchParams({ limit: '25', currency });
  if (cursor) params.set('cursor', cursor);
  return request<SeekerPaymentPageResponse<{ items: SeekerPaymentItem[]; nextCursor: string | null }>>({ method: 'GET', endpoint: `/seeker/payments?${params.toString()}`, token });
}

export function getSeekerTransactions(token: string, currency = 'NGN', cursor?: string) {
  const params = new URLSearchParams({ limit: '25', currency });
  if (cursor) params.set('cursor', cursor);
  return request<SeekerPaymentPageResponse<{ items: SeekerTransactionItem[]; nextCursor: string | null }>>({ method: 'GET', endpoint: `/seeker/payments/transactions?${params.toString()}`, token });
}

export function getSeekerWithdrawals(token: string, currency = 'NGN', cursor?: string) {
  const params = new URLSearchParams({ limit: '25', currency });
  if (cursor) params.set('cursor', cursor);
  return request<SeekerPaymentPageResponse<{ items: SeekerWithdrawalItem[]; nextCursor: string | null }>>({ method: 'GET', endpoint: `/seeker/payments/withdrawals?${params.toString()}`, token });
}

export type SeekerPayoutAccount = {
  id: string;
  provider: string;
  payoutMethod: string;
  country: string;
  currency: string;
  bankCode: string | null;
  bankName: string | null;
  accountName: string;
  accountNumberLast4: string;
  maskedAccountNumber: string;
  isDefault: boolean;
  verifiedAt: string | null;
  verified: boolean;
  withdrawalSupported: boolean;
  status: 'ACTIVE' | 'SUPPORTED_FOR_PAYOUT' | 'PENDING_VERIFICATION' | 'DISABLED' | string;
};

export type SeekerPayoutAccountsResponse = {
  success: true;
  data: { payoutAccounts: SeekerPayoutAccount[] };
};

export type SeekerPayoutBank = {
  code: string;
  name: string;
};

export type SeekerPayoutCapability = {
  country: string;
  countryCode: string;
  currency: string;
  provider: string;
  payoutMethod: string;
  verificationMethod: string;
  verifiedBeforeWithdrawal: boolean;
  bankListAvailable: boolean;
  requiredFields: string[];
  route?: string;
  withdrawalEnabled?: boolean;
  destinationSetupEnabled?: boolean;
  unavailableReason?: string;
};

export function getSeekerPayoutCapabilities(token: string) {
  return request<{ success: true; data: { capabilities: SeekerPayoutCapability[] } }>({
    method: 'GET',
    endpoint: '/seeker/payout-accounts/capabilities',
    token,
  });
}

export function getSeekerPayoutBanks(countryCode: string, token: string) {
  return request<{ success: true; data: { banks: SeekerPayoutBank[] } }>({
    method: 'GET',
    endpoint: `/seeker/payout-accounts/banks?country=${encodeURIComponent(countryCode)}`,
    token,
  });
}

export type CreateSeekerPayoutAccountPayload = {
  country: string;
  currency?: 'NGN' | 'USD';
  bankCode?: string;
  accountNumber?: string;
  routingNumber?: string;
  swiftCode?: string;
  bankName?: string;
  accountType?: 'checking' | 'depository';
  beneficiaryName?: string;
  beneficiaryAddress?: string;
  postalCode?: string;
  streetNumber?: string;
  streetName?: string;
  city?: string;
  email?: string;
  mobileNumber?: string;
  isDefault?: boolean;
};

export type UpdateSeekerPayoutAccountPayload = CreateSeekerPayoutAccountPayload | { isDefault: boolean };

export type SeekerPayoutAccountResponse = {
  success: true;
  data: { payoutAccount: SeekerPayoutAccount };
};

export type SeekerWithdrawalRequest = {
  quoteReference: string;
};

export type SeekerWithdrawalQuote = {
  amount: string;
  withdrawalFeePercentage: string;
  withdrawalFeeAmount: string;
  payoutAmount: string;
  currency: string;
  quoteReference: string;
  expiresAt: string;
};

export function getSeekerWithdrawalQuote(amount: string, currency: string, payoutAccountId: string, token: string) {
  const params = new URLSearchParams({ amount, currency, payoutAccountId });
  return request<{ success: true; data: { withdrawalQuote: SeekerWithdrawalQuote } }>({
    method: 'GET',
    endpoint: `/seeker/payments/withdrawal-quote?${params.toString()}`,
    token,
  });
}

export type SeekerWithdrawal = {
  id: string;
  amount: string;
  withdrawalFeePercentage: string;
  withdrawalFeeAmount: string;
  payoutAmount: string;
  currency: string;
  status: 'PENDING' | 'PROCESSING' | 'SUCCESSFUL' | 'FAILED' | 'CANCELLED' | string;
  requestedAt: string;
  createdAt: string;
  payoutAccount: SeekerPayoutAccount | null;
};

export type SeekerWithdrawalResponse = {
  success: true;
  data: { withdrawal: SeekerWithdrawal };
};

export function getSeekerPayoutAccounts(token: string) {
  return request<SeekerPayoutAccountsResponse>({ method: 'GET', endpoint: '/seeker/payout-accounts?scope=all', token });
}

export function createSeekerPayoutAccount(payload: CreateSeekerPayoutAccountPayload, token: string) {
  return request<SeekerPayoutAccountResponse>({ method: 'POST', endpoint: '/seeker/payout-accounts', body: payload, token });
}

export function updateSeekerPayoutAccount(id: string, payload: UpdateSeekerPayoutAccountPayload, token: string) {
  return request<SeekerPayoutAccountResponse>({ method: 'PATCH', endpoint: `/seeker/payout-accounts/${encodeURIComponent(id)}`, body: payload, token });
}

export function requestSeekerWithdrawal(payload: SeekerWithdrawalRequest, idempotencyKey: string, token: string) {
  return request<SeekerWithdrawalResponse>({
    method: 'POST',
    endpoint: '/seeker/payments/withdrawals',
    body: payload,
    token,
    headers: { 'Idempotency-Key': idempotencyKey },
  });
}

export type AdminStaffPermission = {
  key: string;
  module: string;
  description: string;
};

export type AdminStaffMember = {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  isActive: boolean;
  isVerified: boolean;
  createdAt: string;
  lastLogin?: string | null;
  suspendedAt?: string | null;
  permissionKeys: string[];
};

export type AdminStaffDetails = Omit<AdminStaffMember, 'permissionKeys'> & {
  adminAccount: {
    tier: 'STAFF_ADMIN';
    suspendedAt: string | null;
  };
  permissions: Array<AdminStaffPermission & {
    enabled: boolean;
    grantedAt: string;
    grantedById: string;
  }>;
};

export type AdminStaffInvitation = {
  id: string;
  email: string;
  expiresAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  createdById: string;
  permissionKeys: string[];
  emailSent?: boolean;
};

export type AdminStaffAuditEvent = {
  id: string;
  actorId: string;
  subjectId: string;
  action: string;
  entityType: string | null;
  entityId: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  requestId: string | null;
  createdAt: string;
};

export type AdminStaffPage<T> = {
  items: T[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
};

export type AdminStaffPageResponse<T> = {
  success: true;
  data: AdminStaffPage<T>;
};

export function getAdminStaff(token: string, page = 1, limit = 20) {
  return request<AdminStaffPageResponse<AdminStaffMember>>({
    method: 'GET',
    endpoint: `/admin/staff?page=${page}&limit=${limit}`,
    token,
  });
}

export function getAdminStaffInvitations(token: string, page = 1, limit = 20) {
  return request<AdminStaffPageResponse<AdminStaffInvitation>>({
    method: 'GET',
    endpoint: `/admin/staff/invitations?page=${page}&limit=${limit}`,
    token,
  });
}

export function getAdminStaffPermissions(token: string) {
  return request<{ success: true; data: AdminStaffPermission[] }>({
    method: 'GET',
    endpoint: '/admin/staff/permissions',
    token,
  });
}

export type CurrentAdminPermissionsResponse = {
  success: true;
  data: CurrentAdminPermissions;
};

export async function getCurrentAdminPermissions(token: string): Promise<ApiResponse<CurrentAdminPermissionsResponse>> {
  const result = await request<unknown>({
    method: 'GET',
    endpoint: '/admin/me/permissions',
    token,
  });

  if (!result.ok) return result;

  const data = parseCurrentAdminPermissionsResponse(result.data);
  if (!data) {
    return {
      ok: false,
      status: result.status,
      error: { message: 'Administrator permissions could not be verified. Please retry.' },
    };
  }

  return {
    ...result,
    data: { success: true, data },
  };
}

export function createAdminStaffInvitation(token: string, payload: { email: string; permissionKeys: string[] }) {
  return request<{ success: true; data: AdminStaffInvitation }>({
    method: 'POST',
    endpoint: '/admin/staff/invitations',
    body: payload,
    token,
  });
}

export function getAdminStaffDetails(token: string, userId: string) {
  return request<{ success: true; data: AdminStaffDetails }>({
    method: 'GET',
    endpoint: `/admin/staff/${encodeURIComponent(userId)}`,
    token,
  });
}

export function resendAdminStaffInvitation(token: string, invitationId: string) {
  return request<{ success: true; data: AdminStaffInvitation }>({
    method: 'POST',
    endpoint: `/admin/staff/invitations/${encodeURIComponent(invitationId)}/resend`,
    token,
  });
}

export function revokeAdminStaffInvitation(token: string, invitationId: string) {
  return request<{ success: true; data: AdminStaffInvitation }>({
    method: 'POST',
    endpoint: `/admin/staff/invitations/${encodeURIComponent(invitationId)}/revoke`,
    token,
  });
}

export function updateAdminStaffPermissions(token: string, userId: string, permissionKeys: string[]) {
  return request<{ success: true; data: { userId: string; permissionKeys: string[] } }>({
    method: 'PATCH',
    endpoint: `/admin/staff/${encodeURIComponent(userId)}/permissions`,
    body: { permissionKeys },
    token,
  });
}

export function suspendAdminStaff(token: string, userId: string) {
  return request<{ success: true; data: { userId: string; isActive: false; suspendedAt: string } }>({
    method: 'POST',
    endpoint: `/admin/staff/${encodeURIComponent(userId)}/suspend`,
    token,
  });
}

export function reactivateAdminStaff(token: string, userId: string) {
  return request<{ success: true; data: { userId: string; isActive: true; suspendedAt: null } }>({
    method: 'POST',
    endpoint: `/admin/staff/${encodeURIComponent(userId)}/reactivate`,
    token,
  });
}

export function getAdminStaffAudit(token: string, userId: string, page = 1, limit = 20) {
  return request<AdminStaffPageResponse<AdminStaffAuditEvent>>({
    method: 'GET',
    endpoint: `/admin/staff/${encodeURIComponent(userId)}/audit?page=${page}&limit=${limit}`,
    token,
  });
}

export function acceptAdminStaffInvitation(payload: {
  token: string;
  firstName: string;
  lastName: string;
  password: string;
}) {
  return request<{ success: true; data: { id: string; email: string; firstName: string; lastName: string } }>({
    method: 'POST',
    endpoint: '/auth/admin-invitations/accept',
    body: payload,
  });
}
