import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assessRecovery } from './recovery-readiness.mjs';

const now = Date.parse('2026-10-20T12:00:00Z');
const day = 86400000;
const date = offset => new Date(now + offset * day).toISOString();
function prepared() {
  return {
    version: 1,
    attestations: {
      independentBackupAccount: true, offlineRecoveryKeys: true,
      recoveryLoginWithoutDomain: true, releaseAndConfigOffHost: true,
      backupDeletionProtection: true, externalMonitoring: true,
    },
    evidence: { lastOffsiteBackupAt: date(-0.5), lastFullRestoreAt: date(-7), lastAccessReviewAt: date(-7) },
    renewals: { hostingPaidUntil: date(31), domainPaidUntil: date(100), storagePaidUntil: date(31) },
  };
}
test('prepared checklist is explicitly operator-reported, not independent verification', () => {
  const result = assessRecovery(prepared(), now);
  assert.equal(result.status, 'reported-ready');
  assert.equal(result.basis, 'operator-reported; no provider or backup access verified');
});
test('unconfigured example must not report readiness', () => {
  const plan = JSON.parse(readFileSync(new URL('../recovery-plan.example.json', import.meta.url)));
  const result = assessRecovery(plan, now);
  assert.equal(result.status, 'blocked');
  assert.equal(result.checks.filter(check => check.status === 'blocked').length, 12);
});
test('every missing independence safeguard blocks readiness', () => {
  for (const key of Object.keys(prepared().attestations)) {
    const plan = prepared(); plan.attestations[key] = false;
    assert.equal(assessRecovery(plan, now).status, 'blocked', key);
  }
});
test('missing, stale or future backup/restore/access evidence blocks readiness', () => {
  for (const key of Object.keys(prepared().evidence)) {
    for (const value of [null, date(-40), date(1)]) {
      const plan = prepared(); plan.evidence[key] = value;
      assert.equal(assessRecovery(plan, now).status, 'blocked', key);
    }
  }
  const plan = prepared(); plan.evidence.lastOffsiteBackupAt = date(-2);
  assert.equal(assessRecovery(plan, now).status, 'blocked');
});
test('all renewal deadlines warn before expiry and block at expiry or when unknown', () => {
  for (const key of Object.keys(prepared().renewals)) {
    for (const days of [14, 7, 1]) {
      const plan = prepared(); plan.renewals[key] = date(days);
      assert.equal(assessRecovery(plan, now).status, 'attention', key);
    }
    for (const value of [null, date(0), date(-1)]) {
      const plan = prepared(); plan.renewals[key] = value;
      assert.equal(assessRecovery(plan, now).status, 'blocked', key);
    }
  }
});
test('invalid types, unknown fields, invalid dates and secrets are rejected without echo', () => {
  for (const change of [
    p => { p.apiKey = 'must-not-appear'; },
    p => { p.attestations.offlineRecoveryKeys = 'true'; },
    p => { p.evidence.lastOffsiteBackupAt = 'must-not-appear'; },
    p => { p.renewals.domainPaidUntil = '2026-02-30T12:00:00Z'; },
    p => { delete p.renewals.storagePaidUntil; },
    p => { p.version = 2; },
  ]) {
    const plan = prepared(); change(plan);
    assert.throws(() => assessRecovery(plan, now), /^Error: Invalid recovery checklist\.$/);
  }
  assert.throws(() => assessRecovery(prepared(), NaN));
});
