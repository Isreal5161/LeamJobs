import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const app = read('../src/App.tsx');
const page = read('../src/pages/employer/EmployerContractPaymentResultPage.tsx');
const api = read('../src/services/api.ts');
const contractPage = read('../src/pages/contracts/ContractPage.tsx');

test('employer payment result is nested under the authenticated employer route and directly routable', () => {
  assert.match(app, /<Route path="\/employer" element=\{<ProtectedRoute allowedRoles=\{\['EMPLOYER'\]\}><EmployerLayout \/><\/ProtectedRoute>\}>/);
  assert.match(app, /<Route path="contracts\/payment-result" element=\{<EmployerContractPaymentResultPage context="EMPLOYER" \/>}/);
});

test('admin payment result shares the page and requires contract-funding execution permission', () => {
  const navigation = read('../src/utils/adminNavigation.js');
  assert.match(app, /<Route path="contracts\/payment-result" element=\{<EmployerContractPaymentResultPage context="ADMIN" \/>}/);
  assert.match(page, /getAdminContractPaymentStatus/);
  assert.match(page, /initializeAdminContractPayment/);
  assert.match(page, /cancelAdminContractPayment/);
  assert.match(page, /canExecuteAdminContractOperation\(adminPermissionState, 'finance\.contractFunding\.execute'\)/);
  assert.match(navigation, /path === '\/admin\/contracts\/payment-result'[\s\S]*?finance\.contractFunding\.execute/);
});

test('payment result gets contract/payment identity from navigation context and displays backend amount and status', () => {
  assert.match(page, /searchParams\.get\('contractId'\)/);
  assert.match(page, /searchParams\.get\('providerReference'\)/);
  assert.match(page, /getEmployerContractPaymentStatus,/);
  assert.match(page, /const getPaymentStatus = context === 'ADMIN'/);
  assert.match(page, /formatMoney\(payment\.payment\.amount, payment\.payment\.currency\)/);
  assert.match(page, /payment\.payment\.status/);
  assert.doesNotMatch(page, /searchParams\.get\('status'\)/);
});

test('retry and cancellation are gated by server eligibility and prevent duplicate requests', () => {
  assert.match(page, /payment\?\.retryEligible/);
  assert.match(page, /payment\?\.cancelEligible/);
  assert.match(page, /retryRequestInFlight\.current/);
  assert.match(page, /cancelRequestInFlight\.current/);
  assert.match(page, /globalThis\.crypto\?\.randomUUID\?\.\(\)/);
  assert.match(page, /window\.location\.assign\(nextPayment\.checkoutUrl\)/);
  assert.match(page, /cancelEmployerContractPayment,/);
  assert.match(page, /const cancelPayment = context === 'ADMIN'/);
});

test('employer API exposes separate authenticated status and cancel actions', () => {
  assert.match(api, /\/payment\/status/);
  assert.match(api, /\/payment\/cancel/);
  assert.match(api, /\/admin\/contracts\/\$\{encodeURIComponent\(contractId\)\}\/payment\/status/);
  assert.match(api, /\/admin\/contracts\/\$\{encodeURIComponent\(contractId\)\}\/payment\/cancel/);
  assert.match(contractPage, /navigate\(`\/employer\/contracts\/payment-result\?/);
});

test('admin return destinations use backend project type and job identity', () => {
  assert.match(page, /payment\?\.contract\.type === 'FREELANCE_PROJECT'/);
  assert.match(page, /`\/admin\/jobs\?jobId=\$\{encodeURIComponent\(payment\.contract\.jobId\)\}`/);
  assert.match(page, /payment\?\.contract\.type/);
  assert.match(page, /fundingContext !== context/);
});
