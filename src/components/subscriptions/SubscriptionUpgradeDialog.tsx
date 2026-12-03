import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import type { SubscriptionUpgradePlan } from '../../context/SubscriptionContext';

type SubscriptionUpgradeDialogProps = {
  featureName: string;
  requiredPlan: SubscriptionUpgradePlan;
  onClose: () => void;
};

type SubscriptionUpgradeNoticeProps = {
  featureName: string;
  requiredPlan: SubscriptionUpgradePlan;
};

const getPlanName = (plan: SubscriptionUpgradePlan) => plan === 'PROFESSIONAL' ? 'Professional' : 'Premium';

export function SubscriptionUpgradeNotice({ featureName, requiredPlan }: SubscriptionUpgradeNoticeProps) {
  const planName = getPlanName(requiredPlan);
  return (
    <aside className="subscription-upgrade-notice" aria-label={`${featureName} plan requirement`}>
      <strong>{requiredPlan === 'PROFESSIONAL' ? 'Upgrade to Professional' : 'Unlock Premium'}</strong>
      <p>{featureName} is available with the {planName} plan. Upgrade to unlock this feature and get more tools for your career.</p>
      <Link to="/seeker/subscription">View {planName} Plan</Link>
    </aside>
  );
}

export function SubscriptionUpgradeDialog({
  featureName,
  requiredPlan,
  onClose,
}: SubscriptionUpgradeDialogProps) {
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const planName = getPlanName(requiredPlan);

  useEffect(() => {
    closeButtonRef.current?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  return (
    <div
      className="subscription-upgrade-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        className="subscription-upgrade-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="subscription-upgrade-title"
        aria-describedby="subscription-upgrade-description"
      >
        <button
          ref={closeButtonRef}
          className="subscription-upgrade-dialog__close"
          type="button"
          aria-label="Close upgrade information"
          onClick={onClose}
        >
          ×
        </button>
        <span className="subscription-upgrade-dialog__eyebrow">Plan benefit</span>
        <h2 id="subscription-upgrade-title">
          {requiredPlan === 'PROFESSIONAL' ? 'Upgrade to Professional' : 'Unlock Premium'}
        </h2>
        <p id="subscription-upgrade-description">
          {requiredPlan === 'PROFESSIONAL'
            ? `${featureName} is available with the Professional plan. Upgrade to unlock this feature and explore more tools designed to help your career grow.`
            : `${featureName} is exclusive to Premium members. Upgrade to Premium to access this advanced functionality.`}
        </p>
        <div className="subscription-upgrade-dialog__actions">
          <button type="button" className="subscription-upgrade-dialog__secondary" onClick={onClose}>Not now</button>
          <Link to="/seeker/subscription" onClick={onClose}>View {planName} Plan</Link>
        </div>
      </section>
    </div>
  );
}
