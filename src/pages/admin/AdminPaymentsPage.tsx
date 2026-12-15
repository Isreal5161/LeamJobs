import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useOutletContext } from 'react-router-dom';
import { FaCheckCircle, FaChevronDown, FaCoins, FaEye, FaFilter, FaLock, FaSearch, FaTimes } from 'react-icons/fa';
import { useAuth } from '../../context/AuthContext';
import {
  getAdminAnalytics,
  getAdminConversionOperations,
  getAdminPayments,
  getAdminPlatformFee,
  getAdminReleaseCandidates,
  getFreelancePaymentCapabilities,
  reconcileAdminFlutterwavePayment,
  releaseAdminContract,
  updateAdminPlatformFee,
  type AdminAnalytics,
  type AdminConversionOperation,
  type AdminPayment,
  type AdminPaymentProvider,
  type AdminPaymentStatus,
  type AdminPaymentType,
  type AdminReleaseCandidate,
  type FreelancePaymentCapabilities,
} from '../../services/api';
import type { AdminPermissionState } from '../../utils/adminNavigation.js';
import {
  canAccessAdminPaymentsSection,
  canExecuteAdminEscrowRelease,
  getAdminPlatformFeeUpdatePayload,
} from './adminPaymentsPermissions';
import AdminPageSkeleton from './AdminPageSkeleton';

const formatDate = (value: string | null) => value ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)) : 'Not recorded';
const fullName = (person: { firstName: string; lastName: string }) => `${person.firstName} ${person.lastName}`.trim();
const money = (amount: string, currency: string) => `${currency} ${amount}`;
const label = (value: string) => value.replaceAll('_', ' ').toLowerCase().replace(/(^| )\w/g, (letter) => letter.toUpperCase());
const metricValue = (rows: { currency: string; amount: string }[]) => rows.length ? rows.map((row) => `${row.currency} ${row.amount}`).join(' / ') : 'No records';
const isVerifiedFundingPayment = (payment: AdminPayment) => payment.paymentType === 'CONTRACT_FUNDING'
  && payment.status === 'SUCCESSFUL'
  && Boolean(payment.verifiedAt)
  && Boolean(payment.transactionId?.trim());
const releaseHasFinancialBlockers = (candidate: AdminReleaseCandidate) => (
  candidate.freelance.escrow.disputes.length > 0
  || candidate.freelance.escrow.refunds.some((refund) => !['FAILED', 'CANCELLED'].includes(refund.status))
  || Number(candidate.freelance.escrow.refundedAmount) > 0
);
const statuses: AdminPaymentStatus[] = ['PENDING', 'PROCESSING', 'SUCCESSFUL', 'FAILED', 'CANCELLED', 'REFUNDED'];
const paymentTypes: AdminPaymentType[] = ['CONTRACT_FUNDING', 'SUBSCRIPTION', 'OTHER'];
const providers: AdminPaymentProvider[] = ['FLUTTERWAVE', 'PAYSTACK', 'OTHER'];

type PaymentFilters = {
  search: string;
  status: AdminPaymentStatus | '';
  paymentType: AdminPaymentType | '';
  provider: AdminPaymentProvider | '';
  currency: string;
  from: string;
  to: string;
};

const emptyFilters: PaymentFilters = { search: '', status: '', paymentType: '', provider: '', currency: '', from: '', to: '' };

function AdminPaymentsPage() {
  const { token } = useAuth();
  const adminPermissionState = useOutletContext<AdminPermissionState | undefined>();
  const canViewFinancialSummary = canAccessAdminPaymentsSection(adminPermissionState, 'financialSummary');
  const canViewFees = canAccessAdminPaymentsSection(adminPermissionState, 'platformFees');
  const canManageFees = canAccessAdminPaymentsSection(adminPermissionState, 'managePlatformFees');
  const canViewConversionOperations = canAccessAdminPaymentsSection(adminPermissionState, 'conversionOperations');
  const canViewPayments = canAccessAdminPaymentsSection(adminPermissionState, 'paymentHistory');
  const canViewReleaseCandidates = canAccessAdminPaymentsSection(adminPermissionState, 'releaseCandidates');
  const canExecuteEscrowRelease = canExecuteAdminEscrowRelease(adminPermissionState);
  const hasAccessibleSection = canViewFinancialSummary
    || canViewFees
    || canManageFees
    || canViewConversionOperations
    || canViewPayments
    || canViewReleaseCandidates;
  const paymentDetailsCloseRef = useRef<HTMLButtonElement | null>(null);
  const paymentDetailsTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [analytics, setAnalytics] = useState<AdminAnalytics | null>(null);
  const [analyticsLoading, setAnalyticsLoading] = useState(true);
  const [analyticsError, setAnalyticsError] = useState('');
  const [payments, setPayments] = useState<AdminPayment[]>([]);
  const [paymentsLoading, setPaymentsLoading] = useState(true);
  const [paymentsError, setPaymentsError] = useState('');
  const [paymentFilters, setPaymentFilters] = useState<PaymentFilters>(emptyFilters);
  const [draftFilters, setDraftFilters] = useState<PaymentFilters>(emptyFilters);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [selectedPayment, setSelectedPayment] = useState<AdminPayment | null>(null);
  const [reconcilingPaymentId, setReconcilingPaymentId] = useState<string | null>(null);
  const [contracts, setContracts] = useState<AdminReleaseCandidate[]>([]);
  const [paymentCapabilities, setPaymentCapabilities] = useState<FreelancePaymentCapabilities | null>(null);
  const [paymentCapabilitiesError, setPaymentCapabilitiesError] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [released, setReleased] = useState<{ candidate: AdminReleaseCandidate; result: { releasedAmount: string; currency: string; status: string; releasedAt: string } } | null>(null);
  const [feeSettings, setFeeSettings] = useState({ percentage: '', withdrawalPercentage: '' });
  const [feeSettingsLoading, setFeeSettingsLoading] = useState(true);
  const [feeSettingsSaving, setFeeSettingsSaving] = useState(false);
  const [feeSettingsError, setFeeSettingsError] = useState('');
  const [feeSettingsNotice, setFeeSettingsNotice] = useState('');
  const [conversionOperations, setConversionOperations] = useState<AdminConversionOperation[]>([]);
  const [conversionOperationsLoading, setConversionOperationsLoading] = useState(true);
  const [conversionOperationsError, setConversionOperationsError] = useState('');
  const [conversionRefreshKey, setConversionRefreshKey] = useState(0);
  const [conversionStatusFilter, setConversionStatusFilter] = useState<AdminConversionOperation['status'] | ''>('');
  const [conversionStaleOnly, setConversionStaleOnly] = useState(false);
  const escrowReleaseEnabled = paymentCapabilities?.escrowReleaseEnabled === true;

  useEffect(() => {
    if (!canExecuteEscrowRelease) {
      setPaymentCapabilities(null);
      setPaymentCapabilitiesError('');
      return undefined;
    }
    let active = true;
    void getFreelancePaymentCapabilities().then((result) => {
      if (!active) return;
      if (result.ok) {
        setPaymentCapabilities(result.data.data);
        setPaymentCapabilitiesError('');
      } else {
        setPaymentCapabilities(null);
        setPaymentCapabilitiesError('Payment availability could not be confirmed. New escrow releases are disabled for safety.');
      }
    }).catch(() => {
      if (!active) return;
      setPaymentCapabilities(null);
      setPaymentCapabilitiesError('Payment availability could not be confirmed. New escrow releases are disabled for safety.');
    });
    return () => { active = false; };
  }, [canExecuteEscrowRelease]);

  useEffect(() => {
    if (!canViewConversionOperations) {
      setConversionOperations([]);
      setConversionOperationsLoading(false);
      setConversionOperationsError('');
      return undefined;
    }
    if (!token) {
      setConversionOperationsLoading(false);
      setConversionOperationsError('Your session could not be loaded. Please sign in again.');
      return undefined;
    }
    let active = true;
    setConversionOperationsLoading(true);
    void getAdminConversionOperations(token, {
      status: conversionStatusFilter,
      ...(conversionStaleOnly ? { staleMinutes: 1440 } : {}),
    }).then((result) => {
      if (!active) return;
      if (result.ok) {
        setConversionOperations(result.data.data.items);
        setConversionOperationsError('');
      } else {
        setConversionOperationsError(result.error.message || 'Conversion operations could not be loaded.');
      }
      setConversionOperationsLoading(false);
    });
    return () => { active = false; };
  }, [canViewConversionOperations, token, conversionRefreshKey, conversionStatusFilter, conversionStaleOnly]);

  useEffect(() => {
    if (!canViewFees) {
      setFeeSettings({ percentage: '', withdrawalPercentage: '' });
      setFeeSettingsLoading(false);
      setFeeSettingsError('');
      return undefined;
    }
    if (!token) {
      setFeeSettingsLoading(false);
      setFeeSettingsError('Your session could not be loaded. Please sign in again.');
      return undefined;
    }
    let active = true;
    setFeeSettingsLoading(true);
    void getAdminPlatformFee(token).then((result) => {
      if (!active) return;
      if (result.ok) {
        setFeeSettings({
          percentage: result.data.data.configuration.percentage,
          withdrawalPercentage: result.data.data.configuration.withdrawalPercentage,
        });
        setFeeSettingsError('');
      } else {
        setFeeSettingsError(result.error.message || 'Fee settings could not be loaded.');
      }
      setFeeSettingsLoading(false);
    });
    return () => { active = false; };
  }, [canViewFees, token]);

  useEffect(() => {
    if (!canViewFinancialSummary) {
      setAnalytics(null);
      setAnalyticsLoading(false);
      setAnalyticsError('');
      return undefined;
    }
    if (!token) {
      setAnalyticsLoading(false);
      setAnalyticsError('Your session could not be loaded. Please sign in again.');
      return undefined;
    }
    let active = true;
    setAnalyticsLoading(true);
    void getAdminAnalytics(token).then((result) => {
      if (!active) return;
      if (result.ok) {
        setAnalytics(result.data.data);
        setAnalyticsError('');
      } else {
        setAnalytics(null);
        setAnalyticsError(result.error.message || 'Financial summary could not be loaded.');
      }
      setAnalyticsLoading(false);
    });
    return () => { active = false; };
  }, [canViewFinancialSummary, token]);

  const loadPayments = async (cursor?: string, append = false) => {
    if (!canViewPayments) {
      setPayments([]);
      setNextCursor(null);
      setPaymentsLoading(false);
      setPaymentsError('');
      return;
    }
    if (!token) {
      setPaymentsLoading(false);
      setPaymentsError('Your session could not be loaded. Please sign in again.');
      return;
    }
    setPaymentsLoading(true);
    const result = await getAdminPayments(token, {
      limit: 20,
      cursor,
      ...(paymentFilters.status ? { status: paymentFilters.status } : {}),
      ...(paymentFilters.paymentType ? { paymentType: paymentFilters.paymentType } : {}),
      ...(paymentFilters.provider ? { provider: paymentFilters.provider } : {}),
      ...(paymentFilters.currency ? { currency: paymentFilters.currency } : {}),
      ...(paymentFilters.from ? { from: paymentFilters.from } : {}),
      ...(paymentFilters.to ? { to: paymentFilters.to } : {}),
      ...(paymentFilters.search ? { search: paymentFilters.search } : {}),
    });
    if (result.ok) {
      setPayments((current) => append ? [...current, ...result.data.data.items] : result.data.data.items);
      setNextCursor(result.data.data.nextCursor);
      setPaymentsError('');
    } else if (!append) {
      setPayments([]);
      setNextCursor(null);
      setPaymentsError(result.error.message || 'Payment history could not be loaded.');
    }
    setPaymentsLoading(false);
  };

  useEffect(() => {
    void loadPayments();
  }, [canViewPayments, token, paymentFilters]);

  const applyFilters = () => setPaymentFilters({ ...draftFilters });
  const clearFilters = () => {
    setDraftFilters(emptyFilters);
    setPaymentFilters(emptyFilters);
  };

  const reconcileSelectedPayment = async () => {
    if (!selectedPayment || !token || selectedPayment.provider !== 'FLUTTERWAVE'
      || !['SUBSCRIPTION', 'CONTRACT_FUNDING'].includes(selectedPayment.paymentType)
      || reconcilingPaymentId) return;
    setReconcilingPaymentId(selectedPayment.id);
    setPaymentsError('');
    const result = await reconcileAdminFlutterwavePayment(selectedPayment.id, token);
    if (!result.ok) {
      setPaymentsError(result.error.message || 'Payment reconciliation could not be completed.');
    } else {
      setMessage(`Provider reconciliation completed. Current payment status: ${label(result.data.data.status)}.`);
      setSelectedPayment(null);
      await loadPayments();
    }
    setReconcilingPaymentId(null);
  };

  const saveFeeSettings = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canManageFees || !token || feeSettingsSaving) return;
    const percentagePattern = /^(?:100(?:\.0{1,2})?|(?:\d|[1-9]\d)(?:\.\d{1,2})?)$/;
    const payload = getAdminPlatformFeeUpdatePayload(adminPermissionState, feeSettings);
    if (!payload) {
      setFeeSettingsError('Enter at least one fee percentage to update.');
      return;
    }
    if (Object.values(payload).some((value) => typeof value !== 'string' || !percentagePattern.test(value))) {
      setFeeSettingsError('Enter percentages from 0 to 100 with no more than 2 decimal places.');
      return;
    }
    setFeeSettingsSaving(true);
    setFeeSettingsError('');
    setFeeSettingsNotice('');
    const result = await updateAdminPlatformFee(payload, token);
    if (!result.ok) {
      setFeeSettingsError(result.error.message || 'Fee settings could not be saved.');
    } else {
      if (canViewFees) {
        setFeeSettings({
          percentage: result.data.data.configuration.percentage,
          withdrawalPercentage: result.data.data.configuration.withdrawalPercentage,
        });
      } else {
        setFeeSettings({ percentage: '', withdrawalPercentage: '' });
      }
      setFeeSettingsNotice('Fee settings saved. Existing contract funding terms remain unchanged.');
    }
    setFeeSettingsSaving(false);
  };

  const closePaymentDetails = () => {
    setSelectedPayment(null);
    paymentDetailsTriggerRef.current?.focus();
  };

  useEffect(() => {
    if (!selectedPayment) return undefined;

    paymentDetailsCloseRef.current?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closePaymentDetails();
        return;
      }
      if (event.key !== 'Tab') return;

      const dialog = paymentDetailsCloseRef.current?.closest('[role="dialog"]');
      if (!dialog) return;
      const focusable = Array.from(dialog.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'))
        .filter((element) => !element.hasAttribute('disabled'));
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [selectedPayment]);

  const loadCandidates = async () => {
    if (!canViewReleaseCandidates) {
      setContracts([]);
      setIsLoading(false);
      setError('');
      return;
    }
    if (!token) {
      setIsLoading(false);
      setError('Your session could not be loaded. Please sign in again.');
      return;
    }
    setIsLoading(true);
    const result = await getAdminReleaseCandidates(token);
    if (result.ok) {
      setContracts(result.data.data.contracts);
      setError('');
    } else setError(result.error.message || 'Release candidates could not be loaded.');
    setIsLoading(false);
  };

  useEffect(() => { void loadCandidates(); }, [canViewReleaseCandidates, token]);

  const release = async (candidate: AdminReleaseCandidate) => {
    if (!canExecuteEscrowRelease || !token || loadingId || !escrowReleaseEnabled || !candidate.freelance.escrow.fundingVerified || releaseHasFinancialBlockers(candidate)) return;
    setLoadingId(candidate.contractId);
    setError('');
    setMessage('');
    const result = await releaseAdminContract(candidate.contractId, token);
    if (!result.ok) setError(result.error.message || 'Funds could not be released. Refresh and try again.');
    else {
      setMessage(result.data.message);
      setConfirmingId(null);
      setReleased({ candidate, result: result.data.data.escrow });
      await loadCandidates();
    }
    setLoadingId(null);
  };

  const overviewCards = analytics ? [
    { title: 'Successful Payments', value: analytics.financial.successfulPayments, tone: 'success' },
    { title: 'Contract Funding', value: analytics.financial.contractFunding, tone: 'contract' },
    { title: 'Subscription Payments', value: analytics.financial.subscriptionPayments, tone: 'subscription' },
    { title: 'Escrow Funded', value: analytics.financial.fundedEscrow, tone: 'escrow' },
    { title: 'Released to Seekers', value: analytics.financial.releasedEscrow, tone: 'released' },
    { title: 'Pending Payments', value: analytics.financial.pendingPayments, tone: 'pending' },
    { title: 'Failed Payments', value: analytics.financial.failedPayments, tone: 'failed' },
    { title: 'Platform Fees', value: analytics.financial.platformFees, tone: 'fees' },
  ] : [];

  if (adminPermissionState?.status === 'loading' || !adminPermissionState) {
    return <section className="admin-permission-state" role="status">Verifying administrator permissions…</section>;
  }

  if (adminPermissionState.status === 'error') {
    return <section className="admin-permission-state admin-permission-state--error" role="alert">Administrator permissions could not be verified.</section>;
  }

  if (adminPermissionState.status === 'forbidden') {
    return <section className="admin-permission-state admin-permission-state--error" role="alert">{adminPermissionState.message}</section>;
  }

  if (!hasAccessibleSection) {
    return <section className="admin-permission-state admin-permission-state--error" role="alert">You do not have permission to access any Payments sections.</section>;
  }

  return (
    <div className="payment-page admin-release-page admin-payments-page">
      <section className="admin-hero payment-hero">
        <div><span className="admin-eyebrow"><FaCoins /> Admin finance control</span><h1>Payments</h1><p>Monitor platform payment activity, escrow movement, and release operations.</p></div>
        <div className="admin-hero__actions"><span className="admin-icon-button" aria-hidden="true"><FaCoins /></span></div>
      </section>

      {canViewReleaseCandidates ? <>
      {message ? <p className="payment-copy payment-copy--success" role="status">{message}</p> : null}
      {error ? <p className="payment-copy payment-copy--error" role="alert">{error}</p> : null}
      <section className="payment-panel admin-release-queue" aria-labelledby="release-queue-title" aria-busy={isLoading}>
        <div className="payment-heading"><div><span><FaLock /> Authoritative escrow queue</span><h2 id="release-queue-title">Contracts Awaiting Release</h2><p className="payment-copy">Review completed freelance contracts before crediting seeker wallets.</p></div><button type="button" onClick={() => void loadCandidates()} disabled={isLoading}>Refresh</button></div>
        {canExecuteEscrowRelease && !escrowReleaseEnabled ? <p className="payment-copy" role="status">{paymentCapabilitiesError || 'New escrow releases are temporarily disabled. Existing payment history and escrow status remain available.'}</p> : null}
        {isLoading ? <AdminPageSkeleton showToolbar={false} statCards={0} rows={4} /> : null}
        {!isLoading && !contracts.length ? <p className="payment-copy">No freelance contracts are currently release eligible.</p> : null}
        <div className="payment-list">
          {contracts.map((candidate) => {
            const { freelance } = candidate;
            const isConfirming = confirmingId === candidate.contractId;
            const isReleasing = loadingId === candidate.contractId;
            return <article className="payment-row payment-row--stack admin-release-card" key={candidate.contractId}>
              <div className="admin-release-card__heading"><div><strong>{candidate.job.title}</strong><p>Contract {candidate.contractId}</p></div><span className={`payment-status payment-status--${freelance.escrow.fundingVerified ? 'completed' : 'pending'}`}>{label(freelance.escrow.fundingState)}</span></div>
              <div className="admin-release-card__people"><div><span>Employer</span><strong>{fullName(candidate.employer)}</strong><small>{candidate.employer.email}</small></div><div><span>Seeker</span><strong>{fullName(candidate.seeker)}</strong><small>{candidate.seeker.email}</small></div></div>
              <div className="admin-release-card__money"><div><span>Gross/agreed amount</span><strong>{money(freelance.agreedAmount, freelance.currency)}</strong></div><div><span>Platform fee</span><strong>{money(freelance.platformFeeAmount, freelance.currency)} ({freelance.platformFeePercentage}%)</strong></div><div><span>Seeker net</span><strong>{money(freelance.seekerNetAmount, freelance.currency)}</strong></div><div><span>Escrow</span><strong>{freelance.escrow.status}</strong></div></div>
              <div className="admin-release-card__status">
                <span>Provider funding: {freelance.escrow.fundingVerified ? 'Verified against escrow amount' : 'Not verified — manual review required'}</span>
                {freelance.escrow.matchedFundingPayment ? <span>Matched payment: {label(freelance.escrow.matchedFundingPayment.provider)} · {freelance.escrow.matchedFundingPayment.providerReference} · {money(freelance.escrow.matchedFundingPayment.amount, freelance.escrow.matchedFundingPayment.currency)} · transaction {freelance.escrow.matchedFundingPayment.transactionId}</span> : null}
                {!freelance.escrow.fundingPayments.length ? <span>No contract-funding payment record exists.</span> : null}
                {freelance.escrow.fundingPayments.filter((payment) => payment.status !== 'SUCCESSFUL' || !payment.verifiedAt).map((payment) => <span key={payment.id}>Unverified payment: {label(payment.provider)} · {payment.providerReference} · {money(payment.amount, payment.currency)} · {label(payment.status)}</span>)}
                {freelance.escrow.disputes.map((dispute) => <span key={dispute.id}>Dispute {dispute.id}: {label(dispute.status)} — release blocked.</span>)}
                {freelance.escrow.refunds.map((refund) => <span key={refund.id}>Refund {refund.id}: {label(refund.status)} · {money(refund.amount, refund.currency)}{!['FAILED', 'CANCELLED'].includes(refund.status) ? ' — release blocked for review.' : ''}</span>)}
                {Number(freelance.escrow.refundedAmount) > 0 ? <span>Previously refunded: {money(freelance.escrow.refundedAmount, freelance.currency)} — release blocked.</span> : null}
                {freelance.escrow.manualReviewIndicators.includes('MULTIPLE_FUNDING_ATTEMPTS') ? <span>Multiple funding attempts exist; verify all provider outcomes before release.</span> : null}
                <span>Completion submitted: {formatDate(freelance.completionSubmittedAt)}</span><span>Employer confirmed: {formatDate(freelance.employerCompletionConfirmedAt)}</span><span>Release eligible: {formatDate(freelance.escrow.releaseEligibleAt)}</span>
              </div>
              {canExecuteEscrowRelease ? isConfirming ? <div className="admin-release-confirmation" role="alert"><p><strong>Release {money(freelance.seekerNetAmount, freelance.currency)} to {fullName(candidate.seeker)}?</strong><br />This action will credit the seeker's wallet and cannot be reversed from this screen.</p><div><button type="button" onClick={() => void release(candidate)} disabled={Boolean(loadingId) || !escrowReleaseEnabled || !freelance.escrow.fundingVerified || releaseHasFinancialBlockers(candidate)}>{isReleasing ? 'Releasing...' : 'Confirm Release'}</button><button type="button" onClick={() => setConfirmingId(null)} disabled={Boolean(loadingId)}>Cancel</button></div></div> : <button type="button" className="button button--primary" onClick={() => setConfirmingId(candidate.contractId)} disabled={Boolean(loadingId) || !escrowReleaseEnabled || !freelance.escrow.fundingVerified || releaseHasFinancialBlockers(candidate)}><FaCheckCircle /> {!freelance.escrow.fundingVerified || releaseHasFinancialBlockers(candidate) ? 'Review funding' : !escrowReleaseEnabled ? 'Release unavailable' : 'Release Funds'}</button> : null}
            </article>;
          })}
        </div>
      </section>
      </> : null}

      {canViewFinancialSummary ? <section className="payment-section" aria-labelledby="payments-overview-title">
        <div className="payment-section-heading"><div><span className="payment-section-kicker"><FaCoins /> Payments overview</span><h2 id="payments-overview-title">Financial summary</h2></div></div>
        {analyticsLoading ? <div className="payment-stat-grid payment-stat-grid--loading" aria-busy="true" aria-label="Loading financial summary">
          {Array.from({ length: 8 }, (_, index) => <article className="payment-stat-card payment-stat-card--skeleton" key={index} aria-hidden="true"><span className="payment-stat-card__icon" /><div><span className="payment-skeleton-line payment-skeleton-line--label" /><span className="payment-skeleton-line payment-skeleton-line--value" /><span className="payment-skeleton-line payment-skeleton-line--note" /></div></article>)}
        </div> : null}
        {!analyticsLoading && analyticsError ? <p className="payment-copy payment-copy--error" role="alert">{analyticsError}</p> : null}
        {!analyticsLoading && !analyticsError ? <div className="payment-stat-grid">
          {overviewCards.map((card) => <article className={`payment-stat-card payment-stat-card--${card.tone}`} key={card.title}><span className="payment-stat-card__icon" aria-hidden="true"><FaCoins /></span><div><span>{card.title}</span><strong>{metricValue(card.value)}</strong><small>Selected analytics period · currency-separated</small></div></article>)}
        </div> : null}
      </section> : null}

      {canViewFees || canManageFees ? <section className="payment-panel" aria-labelledby="platform-fees-title" aria-busy={(canViewFees && feeSettingsLoading) || feeSettingsSaving}>
        <div className="payment-heading"><div><span><FaCoins /> Fee configuration</span><h2 id="platform-fees-title">Platform charges</h2></div></div>
        <p className="payment-copy">{canViewFees ? 'These percentages are authoritative for new operations. Previously created contract funding snapshots are not repriced.' : 'Enter one or both fee percentages to update. Leave a field blank to keep its current setting unchanged.'}</p>
        {canViewFees && feeSettingsLoading ? <div className="payment-fee-settings-skeleton" role="status">Loading fee settings…</div> : null}
        {canViewFees && !feeSettingsLoading && feeSettingsError && !feeSettings.percentage ? <p className="payment-copy payment-copy--error" role="alert">{feeSettingsError} <button type="button" className="payment-filter-clear" onClick={() => { if (!token) return; setFeeSettingsError(''); setFeeSettingsLoading(true); void getAdminPlatformFee(token).then((result) => { if (result.ok) setFeeSettings({ percentage: result.data.data.configuration.percentage, withdrawalPercentage: result.data.data.configuration.withdrawalPercentage }); else setFeeSettingsError(result.error.message || 'Fee settings could not be loaded.'); setFeeSettingsLoading(false); }); }}>Retry</button></p> : null}
        {!feeSettingsLoading && canManageFees && (!canViewFees || Boolean(feeSettings.percentage)) ? <form className="admin-fee-settings" onSubmit={(event) => void saveFeeSettings(event)}>
          <label><span>Employer project funding charge</span><div><input type="number" min="0" max="100" step="0.01" inputMode="decimal" value={feeSettings.percentage} onChange={(event) => setFeeSettings((current) => ({ ...current, percentage: event.target.value }))} disabled={feeSettingsSaving} required={canViewFees} placeholder={canViewFees ? undefined : 'Leave unchanged'} /><span>%</span></div><small>Additive charge on top of the project amount.</small></label>
          <label><span>Seeker withdrawal charge</span><div><input type="number" min="0" max="100" step="0.01" inputMode="decimal" value={feeSettings.withdrawalPercentage} onChange={(event) => setFeeSettings((current) => ({ ...current, withdrawalPercentage: event.target.value }))} disabled={feeSettingsSaving} required={canViewFees} placeholder={canViewFees ? undefined : 'Leave unchanged'} /><span>%</span></div><small>Deducted from the requested withdrawal; the net amount is paid to the seeker.</small></label>
          <div className="admin-fee-settings__actions"><button type="submit" className="payment-heading-action" disabled={feeSettingsSaving}>{feeSettingsSaving ? 'Saving…' : 'Save fee settings'}</button>{feeSettingsError ? <p className="payment-copy payment-copy--error" role="alert">{feeSettingsError}</p> : null}{feeSettingsNotice ? <p className="payment-notice" role="status">{feeSettingsNotice}</p> : null}</div>
        </form> : null}
        {!feeSettingsLoading && canViewFees && feeSettings.percentage && !canManageFees ? <div className="admin-fee-settings">
          <p>Employer project funding charge: <strong>{feeSettings.percentage}%</strong></p>
          <p>Seeker withdrawal charge: <strong>{feeSettings.withdrawalPercentage}%</strong></p>
        </div> : null}
      </section> : null}

      {canViewConversionOperations ? <section className="payment-panel admin-conversion-panel" aria-labelledby="conversion-operations-title" aria-busy={conversionOperationsLoading}>
        <div className="payment-heading">
          <div><span><FaCoins /> Reconciliation view · currency-specific</span><h2 id="conversion-operations-title">Conversion operations</h2></div>
          <button type="button" className="payment-heading-action" onClick={() => setConversionRefreshKey((current) => current + 1)} disabled={conversionOperationsLoading}>Refresh</button>
        </div>
        <div className="admin-conversion-filters">
          <label><span>Operation status</span><select value={conversionStatusFilter} onChange={(event) => setConversionStatusFilter(event.target.value as AdminConversionOperation['status'] | '')}>
            <option value="">All statuses</option>
            {['BLOCKED', 'QUOTED', 'SUBMITTED', 'UNCERTAIN', 'RECONCILIATION_REQUIRED', 'FAILED', 'CONFIRMED'].map((status) => <option value={status} key={status}>{label(status)}</option>)}
          </select></label>
          <label className="admin-conversion-stale-filter"><input type="checkbox" checked={conversionStaleOnly} onChange={(event) => setConversionStaleOnly(event.target.checked)} /><span>Only stale for at least 24 hours</span></label>
        </div>
        <p className="payment-copy">Read-only operation status and audit history. Provider execution, retries, and manual status changes are disabled.</p>
        {conversionOperationsLoading ? <p className="payment-copy" role="status">Loading conversion operations…</p> : null}
        {!conversionOperationsLoading && conversionOperationsError ? <p className="payment-copy payment-copy--error" role="alert">{conversionOperationsError} <button type="button" className="payment-filter-clear" onClick={() => setConversionRefreshKey((current) => current + 1)}>Retry</button></p> : null}
        {!conversionOperationsLoading && !conversionOperationsError && conversionOperations.length === 0 ? <p className="payment-copy">No conversion operations have been recorded.</p> : null}
        {!conversionOperationsLoading && !conversionOperationsError && conversionOperations.length > 0 ? <div className="admin-conversion-list">
          {conversionOperations.map((operation) => <article className="admin-conversion-row" key={operation.id}>
            <div><strong>{operation.sourceCurrency} {operation.sourceAmount} <span aria-hidden="true">→</span> {operation.destinationCurrency}</strong><small>Escrow {operation.escrowId} · Seeker {operation.seekerId}</small></div>
            <span className={`payment-status payment-status--${operation.status.toLowerCase()}`}>{label(operation.status)}</span>
            <div><span>Outcome</span><strong>{operation.convertedAmount ? `${operation.destinationCurrency} ${operation.convertedAmount}` : 'Not confirmed'}</strong></div>
            <div><span>Last reconciled</span><strong>{formatDate(operation.lastReconciledAt)}</strong></div>
            <p>{operation.statusReason || 'No additional status detail recorded.'}</p>
            <small>{operation.reconciliationAttempts} reconciliation checks · {operation.events.length} recent audit events</small>
            {operation.events.length > 0 ? <ol className="admin-conversion-events">{operation.events.map((event) => <li key={event.id}>
              <strong>{label(event.toStatus)} · {label(event.eventType)}</strong>
              <span>{event.reason || 'No event detail recorded.'}</span>
              <small>{event.actorUserId ? `Operator ${event.actorUserId}` : 'System event'} · {formatDate(event.createdAt)}</small>
            </li>)}</ol> : null}
          </article>)}
        </div> : null}
      </section> : null}

      {canViewPayments ? <section className="payment-panel payment-history-panel" aria-labelledby="payment-history-title">
        <div className="payment-heading"><div><span><FaCoins /> Payment records</span><h2 id="payment-history-title">Payment History</h2></div><span className="payment-history-count">{payments.length} loaded</span></div>
        <form className="payment-filter-toolbar" onSubmit={(event) => { event.preventDefault(); applyFilters(); }}>
          <label className="payment-filter-search"><span>Search payments</span><div><FaSearch aria-hidden="true" /><input value={draftFilters.search} onChange={(event) => setDraftFilters((current) => ({ ...current, search: event.target.value }))} placeholder="Reference, transaction, payer" /></div></label>
          <label><span>Status</span><select value={draftFilters.status} onChange={(event) => setDraftFilters((current) => ({ ...current, status: event.target.value as PaymentFilters['status'] }))}><option value="">All statuses</option>{statuses.map((status) => <option key={status} value={status}>{label(status)}</option>)}</select></label>
          <label><span>Payment type</span><select value={draftFilters.paymentType} onChange={(event) => setDraftFilters((current) => ({ ...current, paymentType: event.target.value as PaymentFilters['paymentType'] }))}><option value="">All types</option>{paymentTypes.map((type) => <option key={type} value={type}>{label(type)}</option>)}</select></label>
          <label><span>Provider</span><select value={draftFilters.provider} onChange={(event) => setDraftFilters((current) => ({ ...current, provider: event.target.value as PaymentFilters['provider'] }))}><option value="">All providers</option>{providers.map((provider) => <option key={provider} value={provider}>{label(provider)}</option>)}</select></label>
          <label><span>Currency</span><input value={draftFilters.currency} onChange={(event) => setDraftFilters((current) => ({ ...current, currency: event.target.value.toUpperCase().slice(0, 3) }))} placeholder="NGN" maxLength={3} /></label>
          <label><span>From</span><input type="date" value={draftFilters.from} onChange={(event) => setDraftFilters((current) => ({ ...current, from: event.target.value }))} /></label>
          <label><span>To</span><input type="date" value={draftFilters.to} onChange={(event) => setDraftFilters((current) => ({ ...current, to: event.target.value }))} /></label>
          <div className="payment-filter-actions"><button type="submit" className="payment-heading-action"><FaFilter /> Apply filters</button><button type="button" className="payment-filter-clear" onClick={clearFilters}>Clear</button></div>
        </form>
        {paymentsError ? <p className="payment-copy payment-copy--error" role="alert">{paymentsError}</p> : null}
        {paymentsLoading && !payments.length ? <AdminPageSkeleton showToolbar={false} statCards={0} rows={4} /> : null}
        {!paymentsLoading && !paymentsError && !payments.length ? <p className="payment-copy payment-empty">No payment records found.</p> : null}
        {payments.length ? <div className="payment-history-list" aria-busy={paymentsLoading}>
          {payments.map((payment) => <article className="payment-history-row" key={payment.id}>
            <div className="payment-history-main"><strong title={payment.providerReference}>{payment.providerReference}</strong><span title={`${payment.payer.name} · ${payment.payer.email}`}>{payment.payer.name} · {payment.payer.email}</span><small title={payment.context.jobTitle || payment.context.subscriptionPlan || 'Platform payment'}>{payment.context.jobTitle || payment.context.subscriptionPlan || 'Platform payment'}</small></div>
            <div><span className="payment-history-label">Type</span><strong>{label(payment.paymentType)}</strong></div>
            <div><span className="payment-history-label">Amount</span><strong>{money(payment.amount, payment.currency)}</strong></div>
            <div><span className="payment-history-label">Provider</span><strong>{label(payment.provider)}</strong></div>
            <div>
              <span className="payment-history-label">Status</span>
              <span className={`payment-status payment-status--${payment.status.toLowerCase()}`}>{label(payment.status)}</span>
              {payment.manualReviewRequired ? <small role="status">{payment.paymentType === 'CONTRACT_FUNDING' && payment.manualReviewReason === 'MULTIPLE_PROVIDER_SUCCESSES' ? 'Multiple provider-confirmed charges require review; escrow funding is protected against duplicates.' : payment.manualReviewReason === 'PROVIDER_SUCCESS_DETAILS_MISMATCH' ? 'Provider confirmed a successful payment with mismatched details; manual review is required.' : payment.paymentType === 'CONTRACT_FUNDING' ? 'Provider payment verified, but escrow was not funded; administrator review is required.' : 'Verified payment requires manual review; subscription access was not activated.'}</small> : payment.paymentType === 'CONTRACT_FUNDING' ? <small>{isVerifiedFundingPayment(payment) ? 'Provider payment verified; escrow status is tracked separately.' : 'Not verified as escrow funding.'}</small> : null}
              <small>{label(payment.provider)} status: {payment.providerStatus ? label(payment.providerStatus) : 'No response recorded'}</small>
              <small>Last checked: {formatDate(payment.lastVerificationAt)} · {payment.reconciliationAttemptCount} reconciliation attempts</small>
              {payment.checkoutSessionExpiredAt ? <small>Checkout session expired: {formatDate(payment.checkoutSessionExpiredAt)}</small> : null}
              {payment.locallyAbandoned ? <small role="status">Checkout abandoned locally; provider has not confirmed failure.</small> : null}
              {payment.reconciliationNextRetryAt ? <small>Next retry: {formatDate(payment.reconciliationNextRetryAt)}</small> : null}
              {payment.paymentType === 'SUBSCRIPTION' && payment.reconciliationAttemptCount > 0 && !payment.reconciliationSearchComplete ? <small>Historical reference search is incomplete; further windows will be checked automatically.</small> : null}
              {payment.lastSuccessfulProviderLookupAt ? <small>Last successful lookup: {formatDate(payment.lastSuccessfulProviderLookupAt)}</small> : null}
              {payment.reconciliationEscalated ? <small role="status">Automated reconciliation escalated for administrator review; background monitoring continues.</small> : null}
              {payment.reconciliationAutoPaused ? <small role="alert">Automatic retries paused after a persistent technical or configuration error. Administrator verification is required.</small> : null}
              {payment.failureReason ? <small>Failure reason: {label(payment.failureReason)}</small> : null}
              {payment.webhookHistory.length ? (
                <details>
                  <summary>Webhook history ({payment.webhookHistory.length})</summary>
                  {payment.webhookHistory.map((event, index) => (
                    <small key={`${event.createdAt}:${event.eventType ?? 'event'}:${index}`}>
                      {event.eventType ? label(event.eventType) : 'Provider event'} · {label(event.status)} · {event.attempts} attempts · {formatDate(event.createdAt)}
                    </small>
                  ))}
                </details>
              ) : null}
            </div>
            <div className="payment-history-date"><span className="payment-history-label">Date</span><strong>{formatDate(payment.createdAt)}</strong></div>
            <button type="button" className="payment-history-details" onClick={(event) => { paymentDetailsTriggerRef.current = event.currentTarget; setSelectedPayment(payment); }} aria-label={`View details for ${payment.providerReference}`}><FaEye /> Details</button>
          </article>)}
        </div> : null}
        {nextCursor ? <button type="button" className="payment-load-more" onClick={() => void loadPayments(nextCursor, true)} disabled={paymentsLoading}>{paymentsLoading ? 'Loading...' : 'Load more payments'} <FaChevronDown /></button> : null}
      </section> : null}

      {canViewPayments && selectedPayment ? (
        <div className="payment-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) closePaymentDetails(); }}>
          <section className="payment-modal payment-details-modal" role="dialog" aria-modal="true" aria-labelledby="payment-details-title">
            <div className="payment-modal__header">
              <span>Payment details</span>
              <button ref={paymentDetailsCloseRef} type="button" className="payment-modal__close" onClick={closePaymentDetails} aria-label="Close payment details"><FaTimes /></button>
            </div>
            <h2 id="payment-details-title">{selectedPayment.providerReference}</h2>
            {selectedPayment.manualReviewRequired ? (
              <p className="payment-copy" role="status">
                {selectedPayment.manualReviewReason === 'PROVIDER_SUCCESS_DETAILS_MISMATCH'
                  ? 'The provider confirmed a successful transaction, but its details do not match the saved payment. No subscription access or additional escrow funding was applied; review the evidence below.'
                  : selectedPayment.paymentType === 'CONTRACT_FUNDING' && selectedPayment.manualReviewReason === 'MULTIPLE_PROVIDER_SUCCESSES'
                    ? 'Flutterwave confirmed multiple successful charges for this reference. Escrow funding is protected against duplicates; administrator review is required.'
                    : selectedPayment.paymentType === 'CONTRACT_FUNDING'
                      ? 'The provider payment is verified, but the contract escrow was not funded. Administrator review is required.'
                      : `The provider payment is verified, but the subscription remains ${label(selectedPayment.context.subscriptionStatus ?? 'unknown')}. Manual review is required; no subscription access was activated.`}
              </p>
            ) : null}
            <div className="payment-details-grid">
              <div><span>Payment ID</span><strong>{selectedPayment.id}</strong></div>
              <div><span>Provider reference</span><strong>{selectedPayment.providerReference}</strong></div>
              <div><span>Transaction ID</span><strong>{selectedPayment.transactionId || 'Not recorded'}</strong></div>
              <div><span>Payer</span><strong>{selectedPayment.payer.name}<small>{selectedPayment.payer.email}</small></strong></div>
              <div><span>Payment type</span><strong>{label(selectedPayment.paymentType)}</strong></div>
              <div><span>Amount</span><strong>{money(selectedPayment.amount, selectedPayment.currency)}</strong></div>
              <div><span>Provider</span><strong>{label(selectedPayment.provider)}</strong></div>
              <div><span>Status</span><strong>{label(selectedPayment.status)}</strong></div>
              <div><span>Created</span><strong>{formatDate(selectedPayment.createdAt)}</strong></div>
              <div><span>Checkout expiry</span><strong>{formatDate(selectedPayment.checkoutExpiresAt)}</strong></div>
              <div><span>Checkout condition</span><strong>{label(selectedPayment.checkoutStatus)}</strong></div>
              <div><span>Reconciliation state</span><strong>{label(selectedPayment.reconciliationStatus)}</strong></div>
              <div><span>Session expired</span><strong>{formatDate(selectedPayment.checkoutSessionExpiredAt)}</strong></div>
              <div><span>5-minute safety grace elapsed</span><strong>{formatDate(selectedPayment.abandonmentGraceElapsedAt)}</strong></div>
              <div><span>Verified</span><strong>{formatDate(selectedPayment.verifiedAt)}</strong></div>
              <div><span>Last attempt</span><strong>{formatDate(selectedPayment.lastReconciliationAttemptAt)}</strong></div>
              <div><span>Last successful provider lookup</span><strong>{formatDate(selectedPayment.lastSuccessfulProviderLookupAt)}</strong></div>
              <div><span>Next scheduled retry</span><strong>{formatDate(selectedPayment.reconciliationNextRetryAt)}</strong></div>
              <div><span>Historical reference search</span><strong>{selectedPayment.reconciliationAttemptCount === 0 ? 'Not started' : selectedPayment.reconciliationSearchComplete ? 'Complete' : 'Still progressing automatically'}</strong></div>
              <div><span>Reconciliation attempts</span><strong>{selectedPayment.reconciliationAttemptCount}</strong></div>
              {selectedPayment.reconciliationEscalated ? <div><span>Escalation</span><strong>Administrator review required; background monitoring continues</strong></div> : null}
              {selectedPayment.reconciliationAutoPaused ? <div><span>Automatic retry state</span><strong>Paused; use manual verification after resolving the configuration or technical issue</strong></div> : null}
              {selectedPayment.localResolutionReason ? <div><span>Local resolution reason</span><strong>{label(selectedPayment.localResolutionReason)}</strong></div> : null}
              {selectedPayment.localResolutionAt ? <div><span>Local resolution time</span><strong>{formatDate(selectedPayment.localResolutionAt)}</strong></div> : null}
              <div><span>Related record</span><strong>{selectedPayment.context.jobTitle || selectedPayment.context.subscriptionPlan || 'Not linked'}</strong></div>
              {selectedPayment.locallyAbandoned ? <div><span>Resolution</span><strong>Locally abandoned; provider did not confirm failure</strong></div> : null}
              {selectedPayment.manualReviewReasons.length ? <div><span>Review reasons</span><strong>{selectedPayment.manualReviewReasons.map(label).join(', ')}</strong></div> : null}
              {selectedPayment.context.subscriptionStatus ? <div><span>Subscription status</span><strong>{label(selectedPayment.context.subscriptionStatus)}</strong></div> : null}
              {selectedPayment.additionalProviderTransactionIds.length ? <div><span>Additional verified transaction IDs</span><strong>{selectedPayment.additionalProviderTransactionIds.join(', ')}</strong></div> : null}
            </div>
            {selectedPayment.verificationMismatches.length ? (
              <section className="payment-copy" aria-label="Provider verification mismatches">
                <h3>Verified transaction details requiring review</h3>
                {selectedPayment.verificationMismatches.map((mismatch, index) => (
                  <dl key={`${mismatch.reason}:${mismatch.transactionId ?? index}`}>
                    <div><dt>Mismatch</dt><dd>{label(mismatch.reason)}</dd></div>
                    <div><dt>Provider transaction</dt><dd>{mismatch.transactionId ?? 'Not recorded'}</dd></div>
                    <div><dt>Expected amount</dt><dd>{mismatch.expectedAmount ?? 'Unavailable'} {mismatch.expectedCurrency ?? ''}</dd></div>
                    <div><dt>Provider amount</dt><dd>{mismatch.actualAmount ?? 'Unavailable'} {mismatch.actualCurrency ?? ''}</dd></div>
                  </dl>
                ))}
              </section>
            ) : null}
            {selectedPayment.reconciliationLastError ? (
              <p className="payment-copy" role="status">
                Last provider lookup: {selectedPayment.reconciliationLastError.category.replaceAll('_', ' ')}
                {selectedPayment.reconciliationLastError.httpStatus ? ` · HTTP ${selectedPayment.reconciliationLastError.httpStatus}` : ''}
                {selectedPayment.reconciliationLastError.providerStatus ? ` · ${label(selectedPayment.reconciliationLastError.providerStatus)}` : ''}
                {selectedPayment.reconciliationLastError.providerCode ? ` · code ${selectedPayment.reconciliationLastError.providerCode}` : ''}
                {selectedPayment.reconciliationLastError.outcomeUnknown ? ' · outcome unknown; continue reconciliation' : ''}
                {selectedPayment.reconciliationLastError.operation ? ` · ${label(selectedPayment.reconciliationLastError.operation)}` : ''}
                {selectedPayment.reconciliationLastError.retryClass ? ` · ${label(selectedPayment.reconciliationLastError.retryClass)}` : ''}
                {selectedPayment.reconciliationLastError.recordedAt ? ` · ${formatDate(selectedPayment.reconciliationLastError.recordedAt)}` : ''}
                {selectedPayment.reconciliationLastError.providerMessage ? ` · ${selectedPayment.reconciliationLastError.providerMessage}` : ''}
              </p>
            ) : null}
            {selectedPayment.reconciliationHistory.length ? (
              <section className="payment-copy" aria-label="Reconciliation history">
                <h3>Reconciliation history</h3>
                <ol>
                  {selectedPayment.reconciliationHistory.map((event, index) => (
                    <li key={`${event.at ?? 'event'}:${event.event}:${index}`}>
                      <strong>{label(event.event)}</strong>
                      {event.at ? ` · ${formatDate(event.at)}` : ''}
                      {event.providerStatus ? ` · provider ${label(event.providerStatus)}` : ''}
                      {event.httpStatus ? ` · HTTP ${event.httpStatus}` : ''}
                      {event.reason ? ` · ${label(event.reason)}` : ''}
                      {event.providerMessage ? ` · ${event.providerMessage}` : ''}
                    </li>
                  ))}
                </ol>
              </section>
            ) : null}
            {selectedPayment.provider === 'FLUTTERWAVE' && ['CONTRACT_FUNDING', 'SUBSCRIPTION'].includes(selectedPayment.paymentType) ? (
              <button type="button" className="payment-heading-action" onClick={() => void reconcileSelectedPayment()} disabled={reconcilingPaymentId === selectedPayment.id}>
                {reconcilingPaymentId === selectedPayment.id ? 'Reconciling with Flutterwave…' : 'Reconcile with Flutterwave'}
              </button>
            ) : null}
            <button type="button" className="payment-heading-action" onClick={closePaymentDetails}>Close</button>
          </section>
        </div>
      ) : null}
    </div>
  );
}

export default AdminPaymentsPage;
