import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useOutletContext, useSearchParams } from 'react-router-dom';
import { FaCheckCircle, FaClock, FaExclamationCircle, FaLock, FaSpinner } from 'react-icons/fa';
import { useAuth } from '../../context/AuthContext';
import type { AdminPermissionState } from '../../utils/adminNavigation.js';
import { canExecuteAdminContractOperation } from '../admin/adminContractsPermissions';
import {
  cancelAdminContractPayment,
  cancelEmployerContractPayment,
  getAdminContractPaymentStatus,
  getEmployerContractPaymentStatus,
  initializeAdminContractPayment,
  initializeEmployerContractPayment,
  type EmployerContractPaymentStatus,
} from '../../services/api';

type PaymentResultContext = 'EMPLOYER' | 'ADMIN';

const paymentStates = new Set(['PENDING', 'PROCESSING', 'SUCCESSFUL', 'FAILED', 'CANCELLED', 'REFUNDED']);

const formatMoney = (amount: string, currency: string) => {
  const numericAmount = Number(amount);
  if (!Number.isFinite(numericAmount)) return `${currency} ${amount}`;
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(numericAmount);
  } catch {
    return `${currency} ${numericAmount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
};

function EmployerContractPaymentResultPage({ context }: { context: PaymentResultContext }) {
  const { token, user } = useAuth();
  const adminPermissionState = useOutletContext<AdminPermissionState | undefined>();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const contractId = searchParams.get('contractId')?.trim() ?? '';
  const providerReference = (
    searchParams.get('providerReference')
    ?? searchParams.get('tx_ref')
    ?? searchParams.get('reference')
  )?.trim() ?? '';
  const transactionId = (
    searchParams.get('transaction_id')
    ?? searchParams.get('transactionId')
  )?.trim() ?? undefined;
  const providerCancellationRedirect = ['cancelled', 'canceled'].includes((searchParams.get('status') ?? '').toLowerCase());
  const [payment, setPayment] = useState<EmployerContractPaymentStatus | null>(null);
  const [isChecking, setIsChecking] = useState(false);
  const [isCancelling, setIsCancelling] = useState(false);
  const [isRetrying, setIsRetrying] = useState(false);
  const [error, setError] = useState('');
  const [actionMessage, setActionMessage] = useState('');
  const [now, setNow] = useState(Date.now());
  const statusRequestInFlight = useRef(false);
  const cancelRequestInFlight = useRef(false);
  const cancellationCallbackHandled = useRef('');
  const retryRequestInFlight = useRef(false);
  const mounted = useRef(true);
  const canOperate = context === 'ADMIN'
    ? user?.role === 'ADMIN'
      && canExecuteAdminContractOperation(adminPermissionState, 'finance.contractFunding.execute')
    : user?.role === 'EMPLOYER';

  const checkPaymentStatus = useCallback(async () => {
    if (!token || !canOperate || !contractId || !providerReference || statusRequestInFlight.current) return;
    statusRequestInFlight.current = true;
    setIsChecking(true);
    setError('');
    try {
      const getPaymentStatus = context === 'ADMIN'
        ? getAdminContractPaymentStatus
        : getEmployerContractPaymentStatus;
      const result = await getPaymentStatus(
        contractId,
        { providerReference, ...(transactionId ? { transactionId } : {}) },
        token,
      );
      if (!mounted.current) return;
      if (!result.ok) {
        setPayment((current) => current
          ? { ...current, retryEligible: false, cancelEligible: false }
          : null);
        setError(result.error.message || 'Payment details could not be retrieved. Please check again.');
        return;
      }
      if (result.data.data.fundingContext !== context) {
        setPayment(null);
        setError('This payment does not belong to the current funding workflow.');
        return;
      }
      setPayment(result.data.data);
      setError('');
    } catch {
      if (mounted.current) {
        setPayment((current) => current
          ? { ...current, retryEligible: false, cancelEligible: false }
          : null);
        setError('Payment details could not be retrieved. Please check again.');
      }
    } finally {
      statusRequestInFlight.current = false;
      if (mounted.current) setIsChecking(false);
    }
  }, [canOperate, context, contractId, providerReference, token, transactionId]);

  useEffect(() => {
    mounted.current = true;
    if (!canOperate) {
      setError(context === 'ADMIN'
        ? 'Your admin account is not authorized to manage contract funding.'
        : 'Sign in with the employer account that started this payment.');
      return () => { mounted.current = false; };
    }
    if (!contractId || !providerReference) {
      setError('This payment link is missing the contract or payment reference.');
      return () => { mounted.current = false; };
    }
    if (!providerCancellationRedirect) void checkPaymentStatus();
    return () => { mounted.current = false; };
  }, [canOperate, checkPaymentStatus, context, contractId, providerCancellationRedirect, providerReference]);

  const handleCancel = async () => {
    if (!token
      || !canOperate
      || (!payment?.cancelEligible && !providerCancellationRedirect)
      || cancelRequestInFlight.current) return;
    cancelRequestInFlight.current = true;
    setIsCancelling(true);
    setError('');
    setActionMessage('');
    try {
      const cancelPayment = context === 'ADMIN'
        ? cancelAdminContractPayment
        : cancelEmployerContractPayment;
      const result = await cancelPayment(
        contractId,
        { providerReference, ...(transactionId ? { transactionId } : {}) },
        token,
      );
      if (!result.ok) {
        setError(result.error.message || "We couldn't cancel this payment attempt. Check its status before trying again.");
        await checkPaymentStatus();
        return;
      }
      if (result.data.data.fundingContext !== context) {
        setError('This payment does not belong to the current funding workflow.');
        return;
      }
      setPayment(result.data.data);
      setActionMessage(result.data.data.message);
    } catch {
      setError("We couldn't cancel this payment attempt. Check its status before trying again.");
      await checkPaymentStatus();
    } finally {
      cancelRequestInFlight.current = false;
      setIsCancelling(false);
    }
  };

  useEffect(() => {
    if (!providerCancellationRedirect || !token || !canOperate || !contractId || !providerReference) return;
    const callbackKey = `${contractId}:${providerReference}:${transactionId ?? ''}`;
    if (cancellationCallbackHandled.current === callbackKey) return;
    cancellationCallbackHandled.current = callbackKey;
    void handleCancel();
  }, [canOperate, contractId, context, providerCancellationRedirect, providerReference, token, transactionId]);

  const handleRetry = async () => {
    if (!token || !canOperate || !payment?.retryEligible || retryRequestInFlight.current) return;
    const idempotencyKey = globalThis.crypto?.randomUUID?.();
    if (!idempotencyKey) {
      setError('A secure payment attempt could not be created in this browser. Please reload and try again.');
      return;
    }
    retryRequestInFlight.current = true;
    setIsRetrying(true);
    setError('');
    setActionMessage('');
    try {
      const initializePayment = context === 'ADMIN'
        ? initializeAdminContractPayment
        : initializeEmployerContractPayment;
      const result = await initializePayment(contractId, token, idempotencyKey);
      if (!result.ok) {
        setError(result.error.message || 'A new payment attempt could not be started. Check the payment status before retrying.');
        await checkPaymentStatus();
        return;
      }
      const nextPayment = result.data.data.payment;
      if (nextPayment.amount !== payment.payment.amount || nextPayment.currency !== payment.payment.currency) {
        setError('The new attempt does not match the saved payment amount and currency. Contact support before continuing.');
        return;
      }
      if (result.data.data.alreadyFunded || nextPayment.status === 'SUCCESSFUL') {
        const params = new URLSearchParams({ contractId, providerReference: nextPayment.providerReference });
        navigate(`/${context === 'ADMIN' ? 'admin' : 'employer'}/contracts/payment-result?${params.toString()}`, { replace: true });
        return;
      }
      if (nextPayment.checkoutUrl) {
        window.location.assign(nextPayment.checkoutUrl);
        return;
      }
      const params = new URLSearchParams({ contractId, providerReference: nextPayment.providerReference });
      navigate(`/${context === 'ADMIN' ? 'admin' : 'employer'}/contracts/payment-result?${params.toString()}`, { replace: true });
    } catch {
      setError('A new payment attempt could not be started. Check the payment status before retrying.');
      await checkPaymentStatus();
    } finally {
      retryRequestInFlight.current = false;
      setIsRetrying(false);
    }
  };

  const status = payment?.payment.status && paymentStates.has(payment.payment.status)
    ? payment.payment.status
    : null;
  const hasPendingPayment = ['PENDING', 'PROCESSING'].includes(status ?? '');

  useEffect(() => {
    if (!hasPendingPayment) return undefined;
    const timer = window.setInterval(() => void checkPaymentStatus(), 30_000);
    return () => window.clearInterval(timer);
  }, [checkPaymentStatus, hasPendingPayment]);

  useEffect(() => {
    if (!hasPendingPayment || !payment?.payment.checkoutExpiresAt) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [hasPendingPayment, payment?.payment.checkoutExpiresAt]);

  const checkoutRemainingMs = payment?.payment.checkoutExpiresAt
    ? Math.max(0, new Date(payment.payment.checkoutExpiresAt).getTime() - now)
    : null;
  const icon = status === 'SUCCESSFUL'
    ? <FaCheckCircle />
    : ['PENDING', 'PROCESSING'].includes(status ?? '') || isChecking
      ? <FaClock />
      : <FaExclamationCircle />;
  const returnToFreelanceJob = context === 'ADMIN'
    && payment?.contract.type === 'FREELANCE_PROJECT'
    && Boolean(payment.contract.jobId);
  const returnPath = !payment
    ? context === 'ADMIN' ? '/admin/contracts' : '/employer/contracts'
    : returnToFreelanceJob
      ? `/admin/jobs?jobId=${encodeURIComponent(payment.contract.jobId)}`
      : `/${context === 'ADMIN' ? 'admin' : 'employer'}/contracts/${encodeURIComponent(payment.contract.id)}`;

  return (
    <main className="employer-contract-payment-result">
      <section
        className={`employer-payment-result-panel${status ? ` employer-payment-result-panel--${status.toLowerCase()}` : ''}`}
        aria-live="polite"
      >
        <span className="employer-payment-result-icon" aria-hidden="true">{icon}</span>
        <span className="employer-payment-result-eyebrow"><FaLock aria-hidden="true" /> Secure {context === 'ADMIN' ? 'admin-funded project' : 'contract'} payment</span>
        {isChecking && !payment ? (
          <>
            <h1>Checking your payment</h1>
            <p>LeamJobs is checking the saved payment with the backend. A redirect from the payment provider alone does not confirm success.</p>
            <span className="employer-payment-result-progress" role="status"><FaSpinner className="employer-payment-result-spin" aria-hidden="true" /> Verifying payment status…</span>
          </>
        ) : null}
        {!isChecking && !payment ? (
          <>
            <h1>{error ? 'Payment details unavailable' : 'Payment status unavailable'}</h1>
            <p>{error
              ? 'No payment is considered successful until LeamJobs confirms it with the payment provider. Check the contract or try again.'
              : 'We could not load this payment attempt. No payment is considered successful until it is confirmed by LeamJobs.'}</p>
          </>
        ) : null}
        {payment ? (
          <>
            <h1>
              {status === 'SUCCESSFUL' && payment.payment.manualReviewRequired ? 'Payment needs review'
                : status === 'SUCCESSFUL' ? 'Payment successful'
                : status === 'PENDING' ? 'Payment pending'
                  : status === 'PROCESSING' ? 'Payment processing'
                    : status === 'FAILED' && payment.payment.locallyAbandoned ? 'Checkout abandoned'
                    : status === 'FAILED' && payment.payment.providerCancellationConfirmed ? 'Payment cancelled'
                      : status === 'FAILED' ? 'Payment failed'
                      : status === 'CANCELLED' ? 'Payment cancelled'
                        : status === 'REFUNDED' ? 'Payment refunded'
                          : 'Payment status unavailable'}
            </h1>
            <p>{payment.message}</p>
            <dl className="employer-payment-result-details">
              <div><dt>Amount</dt><dd>{formatMoney(payment.payment.amount, payment.payment.currency)}</dd></div>
              <div><dt>Currency</dt><dd>{payment.payment.currency}</dd></div>
              <div><dt>Contract</dt><dd>{payment.contract.id}</dd></div>
              <div><dt>Payment reference</dt><dd>{payment.payment.providerReference}</dd></div>
              <div><dt>Payment status</dt><dd><span className={`employer-payment-status employer-payment-status--${status?.toLowerCase() ?? 'unknown'}`}>{status ?? 'Unavailable'}</span></dd></div>
            </dl>
            {payment.providerConfirmationPending ? (
              <p className="employer-payment-result-note" role="status">
                {payment.payment.provider ?? 'The payment provider'} has not confirmed the transaction yet. Your contract will not be marked funded unless the backend verifies a successful payment.
              </p>
            ) : null}
            {hasPendingPayment && checkoutRemainingMs !== null ? (
              <p className="employer-payment-result-note" role="status">
                {payment.payment.cancellationRequested
                  ? 'Cancellation was requested and Flutterwave is being checked now. A provider-confirmed failure is resolved immediately. If the lookup is empty, the 5-minute safety grace starts at cancellation, but retry stays blocked until checkout expires and a fresh authoritative lookup is empty.'
                  : checkoutRemainingMs > 0
                  ? `Checkout session expires in ${Math.floor(checkoutRemainingMs / 60_000)}:${String(Math.floor((checkoutRemainingMs % 60_000) / 1_000)).padStart(2, '0')}.`
                  : 'Checkout session expired. A 5-minute safety grace follows expiry. LeamJobs will only make this attempt retryable after an authoritative empty provider lookup; expiry alone does not confirm failure.'}
              </p>
            ) : null}
          </>
        ) : null}
        {error ? <p className="employer-payment-result-error" role="alert">{error}</p> : null}
        {actionMessage ? <p className="employer-payment-result-note" role="status">{actionMessage}</p> : null}
        <div className="employer-payment-result-actions">
          <button
            type="button"
            className="subscription-action-button"
            onClick={() => void checkPaymentStatus()}
            disabled={isChecking || !contractId || !providerReference}
          >
            {isChecking ? <><FaSpinner className="employer-payment-result-spin" aria-hidden="true" /> Checking status…</> : 'Check Payment Status'}
          </button>
          {payment?.retryEligible ? (
            <button type="button" className="subscription-action-button" onClick={() => void handleRetry()} disabled={isRetrying || isChecking}>
              {isRetrying ? <><FaSpinner className="employer-payment-result-spin" aria-hidden="true" /> Starting new attempt…</> : 'Retry Payment'}
            </button>
          ) : null}
          {payment?.cancelEligible ? (
            <>
              <button type="button" className="subscription-action-button employer-payment-cancel-button" onClick={() => void handleCancel()} disabled={isCancelling || isChecking}>
                {isCancelling ? <><FaSpinner className="employer-payment-result-spin" aria-hidden="true" /> Cancelling…</> : 'Cancel Payment'}
              </button>
              <span className="employer-payment-result-cancel-note">This cancels only the payment attempt, not the contract.</span>
            </>
          ) : null}
          <Link className="subscription-action-button subscription-action-button--secondary" to={returnPath}>
            {returnToFreelanceJob ? 'Return to Freelance Job' : 'Return to Contract'}
          </Link>
        </div>
      </section>
    </main>
  );
}

export default EmployerContractPaymentResultPage;
