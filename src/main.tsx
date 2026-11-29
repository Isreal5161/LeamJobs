import React, { useLayoutEffect } from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import { AuthProvider } from './context/AuthContext';
import './styles/global.css';
import './styles/components.css';
import './styles/layout.css';
import './styles/welcome.css';
import './styles/about.css';
import './styles/features.css';
import './styles/how-it-works.css';
import './styles/companies.css';
import './styles/company-profile.css';
import './styles/auth.css';
import './styles/job-details.css';
import './styles/seeker-home.css';
import './styles/seeker-jobs.css';
import './styles/seeker-applications.css';
import './styles/seeker-profile.css';
import './styles/seeker-onboarding.css';
import './styles/seeker-typography.css';
import './styles/employer.css';
import './styles/employer-applicants.css';
import './styles/employer-candidates.css';
import './styles/messages.css';
import './styles/admin.css';
import './styles/payments.css';
import './styles/subscriptions.css';
import './styles/employer-contract-payment-result.css';
import './styles/premium-overview.css';
import './styles/saved-jobs.css';
import './styles/job-alerts.css';
import './styles/premium-insights.css';
import './styles/contracts.css';
import './styles/employer-contracts.css';
import './styles/interviews.css';
import './styles/admin-release.css';
import './styles/dashboard-theme.css';
import './styles/email-preferences.css';
import './styles/admin-communications.css';
import './styles/admin-staff.css';
import './styles/admin-contracts.css';
import './styles/admin-withdrawals.css';
import './styles/job-updates-popup.css';
import './styles/public-seo.css';
import './styles/legal-cookie-consent.css';

function MarkAppReady() {
  useLayoutEffect(() => {
    document.getElementById('root')?.removeAttribute('data-app-ready');
  }, []);
  return null;
}

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <MarkAppReady />
    <BrowserRouter>
      <AuthProvider>
        <App />
      </AuthProvider>
    </BrowserRouter>
  </React.StrictMode>
);
