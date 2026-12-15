import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { FaCheckCircle, FaClock, FaExclamationCircle, FaLock, FaSpinner } from 'react-icons/fa';
import { useAuth } from '../../context/AuthContext';
import { getAccountTypeLabel, useSubscriptions } from '../../context/SubscriptionContext';
import { cancelSeekerSubscriptionPayment, verifySeekerSubscriptionPayment } from '../../services/api';

type PaymentResultState = 'verifying' | 'success' | 'pending' | 'review' | 'failed' | 'cancelled' | 'abandoned' | 'missing';

const idempotencyStorageKey = (userId: string, planId: string) => `leamjobs:subscription-checkout:${userId}:${planId}`;

function SubscriptionPaymentResultPage() {
  const { token, user } = useAuth();
  const { plans, subscriptions, refresh } = useSubscriptions();
  const [searchParams] = useSearchParams();
  const [resultState, setResultState] = useState<PaymentResultState>('verifying');
  const [confirmedPlanName, setConfirmedPlanName] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const [canCancel, setCanCancel] = useState(false);
  const [cancellationRequested, setCancellationRequested] = useState(false);
  const [checkoutExpiresAt, setCheckoutExpiresAt] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const [reviewSubscriptionActive, setReviewSubscriptionActive] = useState(false);
  const [isCancelling, setIsCancelling] = useState(false);
  const [cancelError, setCancelError] = useState('');
  const cancelRequestInFlight = useRef(false);
  const cancellationCallbackHandled = useRef('');
  const verificationRequestRef = useRef<{ requestKey: string; request: ReturnType<typeof verifySeekerSubscriptionPayment> } | null>(null);
  const plansRef = useRef(plans);
  plansRef.current = plans;

  const providerReference = searchParams.get('reference')
    ?? searchParams.get('tx_ref')
    ?? searchParams.get('providerReference')
    ?? undefined;
  const transactionId = searchParams.get('transaction_id') ?? searchParams.get('transactionId') ?? undefined;
  const providerCancellationRedirect = ['cancelled', 'canceled'].includes((searchParams.get('status') ?? '').toLowerCase());
  const planKey = (searchParams.get('plan') ?? '').trim().toUpperCase();

  useEffect(() => {
    if (!token || !user?.id) {
      setResultState('pending');
      return undefined;
    }

    if (!providerReference && (!transactionId || !/^\d+$/.test(transactionId))) {
      setResultState('missing');
      return undefined;
    }

    let isCurrent = true;
    const requestKey = `${providerReference ?? ''}:${transactionId}:${retryCount}`;
    setResultState('verifying');
    setCanCancel(false);
    if (verificationRequestRef.current?.requestKey !== requestKey) {
      verificationRequestRef.current = {
        requestKey,
        request: verifySeekerSubscriptionPayment(providerReference, transactionId, token, true),
      };
    }

    void verificationRequestRef.current.request.then(async (result) => {
      if (!isCurrent) return;
      if (!result.ok) {
        setResultState('pending');
        return;
      }

      const { payment, subscription, pending, failed, cancelled, locallyAbandoned, manualReviewRequired, failureType } = result.data.data;
      setCheckoutExpiresAt(payment.checkoutExpiresAt);
      setCancellationRequested(payment.cancellationRequested);
      if (payment.status === 'SUCCESSFUL' && manualReviewRequired) {
        setResultState('review');
        setCanCancel(false);
        setReviewSubscriptionActive(subscription?.status === 'ACTIVE');
        return;
      }
      if (locallyAbandoned || payment.locallyAbandoned) {
        setResultState('abandoned');
        setCanCancel(false);
        return;
      }
      if (failed) {
        setResultState(failureType === 'cancelled' ? 'cancelled' : 'failed');
        clearAttemptKey(subscription?.plan?.id);
        return;
      }
      if (cancelled || payment.status === 'CANCELLED') {
        setResultState('cancelled');
        setCanCancel(false);
        clearAttemptKey(subscription?.plan?.id);
        try { await refresh(); } catch { /* Provider-confirmed cancellation remains authoritative. */ }
        return;
      }

      if (pending || ['PENDING', 'PROCESSING'].includes(String(payment.status))) {
        setResultState('pending');
        setCanCancel(['PENDING', 'PROCESSING'].includes(payment.status)
          && subscription?.status === 'PENDING'
          && !payment.cancellationRequested);
        return;
      }

      if (payment.status === 'SUCCESSFUL' && subscription?.status === 'ACTIVE') {
        setResultState('success');
        setConfirmedPlanName(subscription.plan?.displayName ?? getAccountTypeLabel(planKey));
        clearAttemptKey(subscription.plan?.id);
        try {
          await refresh();
        } catch {
          // The payment result remains authoritative if refreshing the view state is temporarily unavailable.
        }
        return;
      }

      setResultState('failed');
      clearAttemptKey(subscription?.plan?.id);
    }).catch(() => {
      if (isCurrent) setResultState('pending');
    });

    return () => { isCurrent = false; };
  }, [planKey, providerReference, refresh, retryCount, token, transactionId, user?.id]);

  useEffect(() => {
    if (!['pending', 'review'].includes(resultState)) return undefined;
    const timer = window.setInterval(() => setRetryCount((count) => count + 1), 30_000);
    return () => window.clearInterval(timer);
  }, [resultState]);

  useEffect(() => {
    if (!['pending', 'review'].includes(resultState) || !checkoutExpiresAt) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [checkoutExpiresAt, resultState]);

  const clearAttemptKey = (verifiedPlanId?: string) => {
    if (!user?.id) return;
    const planId = verifiedPlanId ?? plansRef.current.find((plan) => plan.key?.toUpperCase() === planKey)?.id;
    if (!planId) return;
    try { sessionStorage.removeItem(idempotencyStorageKey(user.id, planId)); } catch { /* Session storage is optional after the payment attempt. */ }
  };

  const handleCancelPayment = async () => {
    if (cancelRequestInFlight.current
      || (!canCancel && !providerCancellationRedirect)
      || !providerReference
      || !token) return;
    cancelRequestInFlight.current = true;
    setIsCancelling(true);
    setCancelError('');

    try {
      const result = await cancelSeekerSubscriptionPayment(providerReference, transactionId, token);
      if (result.ok && result.data.data.status === 'CANCELLED') {
        const cancelledSubscription = subscriptions.find((subscription) => (
          subscription.pendingPayment?.providerReference === providerReference
        ));
        clearAttemptKey(cancelledSubscription?.planId);
        setCanCancel(false);
        setResultState('cancelled');
        try {
          await refresh();
        } catch {
          // The server confirmed cancellation; the result remains valid if refresh is temporarily unavailable.
        }
        return;
      }
      if (result.ok && result.data.data.status === 'PROCESSING') {
        setCanCancel(false);
        setCancellationRequested(true);
        setResultState('pending');
        setRetryCount((count) => count + 1);
        try { await refresh(); } catch { /* The payment remains unresolved until provider reconciliation. */ }
        return;
      }
      if (result.ok && result.data.data.status === 'SUCCESSFUL') {
        setCanCancel(false);
        setRetryCount((count) => count + 1);
        return;
      }
      if (result.ok && result.data.data.status === 'FAILED') {
        setCanCancel(false);
        setResultState('failed');
        clearAttemptKey();
        try { await refresh(); } catch { /* The provider-confirmed result remains authoritative. */ }
        return;
      }

      if (!result.ok && result.status === 409) {
        try { await refresh(); } catch { /* Verification below decides whether activation won the race. */ }
        const verification = await verifySeekerSubscriptionPayment(providerReference, transactionId, token, true);
        if (verification.ok) {
          const { payment, subscription, pending, failed, cancelled, failureType } = verification.data.data;
          setCheckoutExpiresAt(payment.checkoutExpiresAt);
          setCancellationRequested(payment.cancellationRequested);
          if (payment.status === 'SUCCESSFUL' && verification.data.data.manualReviewRequired) {
            setCanCancel(false);
            setResultState('review');
            setReviewSubscriptionActive(subscription?.status === 'ACTIVE');
            return;
          }
          if (payment.status === 'SUCCESSFUL' && subscription?.status === 'ACTIVE') {
            setCanCancel(false);
            setConfirmedPlanName(subscription.plan?.displayName ?? getAccountTypeLabel(planKey));
            clearAttemptKey(subscription.plan?.id);
            setResultState('success');
            try {
              await refresh();
            } catch {
              // The server-confirmed activation remains authoritative if refresh is temporarily unavailable.
            }
            return;
          }
          if (failed) {
            setCanCancel(false);
            setResultState(failureType === 'cancelled' ? 'cancelled' : 'failed');
            clearAttemptKey(subscription?.plan?.id);
            return;
          }
          if (cancelled || payment.status === 'CANCELLED') {
            setCanCancel(false);
            setResultState('cancelled');
            clearAttemptKey(subscription?.plan?.id);
            try { await refresh(); } catch { /* Provider-confirmed cancellation remains authoritative. */ }
            return;
          }
          if (pending || ['PENDING', 'PROCESSING'].includes(String(payment.status))) {
            setCanCancel(['PENDING', 'PROCESSING'].includes(String(payment.status))
              && subscription?.status === 'PENDING'
              && !payment.cancellationRequested);
          }
        }
      }

      setCancelError("We couldn't cancel this payment attempt. Please try again.");
    } catch {
      setCancelError("We couldn't cancel this payment attempt. Please try again.");
    } finally {
      cancelRequestInFlight.current = false;
      setIsCancelling(false);
    }
  };

  useEffect(() => {
    if (!providerCancellationRedirect || resultState !== 'pending' || !providerReference || !token) return;
    const callbackKey = `${providerReference}:${transactionId ?? ''}`;
    if (cancellationCallbackHandled.current === callbackKey) return;
    cancellationCallbackHandled.current = callbackKey;
    void handleCancelPayment();
  }, [providerCancellationRedirect, providerReference, resultState, token, transactionId]);

  const checkoutRemainingMs = checkoutExpiresAt
    ? Math.max(0, new Date(checkoutExpiresAt).getTime() - now)
    : null;

  return (
    <main className="seeker-layout__main subscription-page subscription-result-page">
      <section className={`subscription-result-panel subscription-result-panel--${resultState}`} aria-live="polite">
        <span className="subscription-result-icon" aria-hidden="true">
          {resultState === 'success' ? <FaCheckCircle /> : ['pending', 'review', 'verifying'].includes(resultState) ? <FaClock /> : <FaExclamationCircle />}
        </span>
        <span className="seeker-subscription-eyebrow"><FaLock aria-hidden="true" /> Secure payment confirmation</span>
        {resultState === 'verifying' ? <>
          <h1>Verifying your payment</h1>
          <p>The payment provider is confirming your transaction. Subscription access is granted only after server verification.</p>
          <span className="subscription-result-progress"><FaSpinner className="subscription-spin" aria-hidden="true" /> Checking payment securely…</span>
        </> : null}
        {resultState === 'success' ? <>
          <h1>Payment successful</h1>
          <p>Your {confirmedPlanName ?? getAccountTypeLabel(planKey)} plan is active. Your subscription access has been updated.</p>
          <Link className="subscription-action-button" to="/seeker/dashboard">Continue to LeamJobs</Link>
        </> : null}
        {resultState === 'review' ? <>
          <h1>{reviewSubscriptionActive ? 'Subscription active — payment review required' : 'Payment confirmed — review required'}</h1>
          <p>{reviewSubscriptionActive
            ? 'Your subscription is active. Flutterwave reported more than one successful transaction for this payment reference, so the additional charge is being reviewed.'
            : 'Flutterwave confirmed this payment after the subscription attempt had already ended. Subscription access has not been activated, and you must not start another payment while this charge is being reviewed.'}</p>
          <button type="button" className="subscription-action-button" onClick={() => setRetryCount((count) => count + 1)}>Check payment status</button>
          <Link className="subscription-action-button subscription-action-button--secondary" to="/seeker/subscription">Return to Subscription</Link>
        </> : null}
        {resultState === 'pending' ? <>
          <h1>{canCancel ? 'Payment not completed' : 'Payment is being confirmed'}</h1>
          <p>{canCancel
            ? "Your payment hasn't been completed yet. Your subscription has not been activated."
            : !token
              ? 'Your payment outcome is unresolved. Sign in again to check its status; do not make another payment until LeamJobs confirms the provider outcome.'
              : cancellationRequested
              ? 'Cancellation was requested, but the provider has not confirmed the final transaction state. The payment remains under review and another attempt is blocked until it is resolved.'
              : "We're confirming your payment with Flutterwave. You don't need to pay again. We'll update your payment status automatically."}</p>
          {checkoutRemainingMs !== null ? (
            <p className="subscription-result-note" role="status">
              {cancellationRequested
                ? 'Cancellation was requested and Flutterwave is being checked now. A provider-confirmed failure is resolved immediately. If the lookup is empty, the 5-minute safety grace starts at cancellation, but retry stays blocked until checkout expires and a fresh authoritative lookup is empty.'
                : checkoutRemainingMs > 0
                ? `Checkout session expires in ${Math.floor(checkoutRemainingMs / 60_000)}:${String(Math.floor((checkoutRemainingMs % 60_000) / 1_000)).padStart(2, '0')}.`
                : 'Checkout session expired. A 5-minute safety grace follows expiry. LeamJobs will only make this attempt retryable after an authoritative empty provider lookup; expiry alone does not confirm failure.'}
            </p>
          ) : null}
          {canCancel ? <div className="subscription-result-not-completed" role="status">
            <p>You can request cancellation. A new attempt stays unavailable until the provider confirms a final status.</p>
            {cancelError ? <p className="subscription-result-cancel-error" role="alert">{cancelError}</p> : null}
            <div className="subscription-result-actions">
              <button type="button" className="subscription-action-button" onClick={() => void handleCancelPayment()} disabled={isCancelling} aria-busy={isCancelling}>
                {isCancelling ? <><FaSpinner className="subscription-spin" aria-hidden="true" /> Checking cancellation...</> : 'Request Cancellation'}
              </button>
              <Link className="subscription-action-button subscription-action-button--secondary" to="/seeker/subscription">Return to Subscription</Link>
            </div>
          </div> : null}
          <div className="subscription-result-actions">
            <button type="button" className="subscription-action-button" onClick={() => setRetryCount((count) => count + 1)}>Check payment status</button>
            {!canCancel ? <Link className="subscription-action-button subscription-action-button--secondary" to="/seeker/subscription">Return to Subscription</Link> : null}
          </div>
        </> : null}
        {resultState === 'failed' ? <>
          <h1>Payment could not be completed</h1>
          <p>Your payment could not be verified, so your subscription has not been activated. You can return to plans and begin a new checkout.</p>
          <Link className="subscription-action-button" to="/seeker/subscription">Try again</Link>
        </> : null}
        {resultState === 'cancelled' ? <>
          <h1>Payment cancelled</h1>
          <p>Your payment was cancelled and your subscription has not been activated. You can return to plans and try again when you are ready.</p>
          <Link className="subscription-action-button" to="/seeker/subscription">Return to plans</Link>
        </> : null}
        {resultState === 'abandoned' ? <>
          <h1>Checkout abandoned</h1>
          <p>The checkout expired without a provider transaction being found. This is not a confirmed payment failure, so another payment remains blocked while LeamJobs continues reconciliation. If you completed a delayed bank-transfer or USSD payment, do not pay again; contact support if the status remains unresolved.</p>
          <button type="button" className="subscription-action-button" onClick={() => setRetryCount((count) => count + 1)}>Check payment status</button>
          <Link className="subscription-action-button subscription-action-button--secondary" to="/seeker/subscription">Return to Subscription</Link>
        </> : null}
        {resultState === 'missing' ? <>
          <h1>We couldn’t identify this payment</h1>
          <p>No subscription was activated because the callback did not include a transaction reference or a valid transaction ID.</p>
          <Link className="subscription-action-button" to="/seeker/subscription">Return to subscription plans</Link>
        </> : null}
      </section>
    </main>
  );
}

export default SubscriptionPaymentResultPage;