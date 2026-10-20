import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const day = 86400000;
const safeguards = ['independentBackupAccount', 'offlineRecoveryKeys', 'recoveryLoginWithoutDomain',
  'releaseAndConfigOffHost', 'backupDeletionProtection', 'externalMonitoring'];
const evidenceAges = { lastOffsiteBackupAt: 1.5 * day, lastFullRestoreAt: 30 * day, lastAccessReviewAt: 30 * day };
const renewals = ['hostingPaidUntil', 'domainPaidUntil', 'storagePaidUntil'];
const invalid = () => { throw new Error('Invalid recovery checklist.'); };
function keys(value, expected) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== expected.length || expected.some(key => !Object.hasOwn(value, key))) invalid();
}
function timestamp(value) {
  if (value === null) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) invalid();
  const time = Date.parse(value);
  const canonical = value.includes('.') ? value : value.slice(0, -1) + '.000Z';
  if (!Number.isFinite(time) || new Date(time).toISOString() !== canonical) invalid();
  return time;
}

// This checks operator records, not storage durability, payment APIs or credentials.
export function assessRecovery(plan, now = Date.now()) {
  if (!Number.isFinite(now) || now <= 0) invalid();
  keys(plan, ['version', 'attestations', 'evidence', 'renewals']);
  if (plan.version !== 1) invalid();
  keys(plan.attestations, safeguards);
  keys(plan.evidence, Object.keys(evidenceAges));
  keys(plan.renewals, renewals);
  const checks = [];
  for (const id of safeguards) {
    if (typeof plan.attestations[id] !== 'boolean') invalid();
    checks.push({ id, status: plan.attestations[id] ? 'reported' : 'blocked' });
  }
  for (const [id, maxAge] of Object.entries(evidenceAges)) {
    const time = timestamp(plan.evidence[id]);
    checks.push({ id, status: time !== null && time <= now && now - time <= maxAge ? 'reported' : 'blocked' });
  }
  for (const id of renewals) {
    const time = timestamp(plan.renewals[id]);
    checks.push({ id, status: time === null || time <= now ? 'blocked' : time - now <= 14 * day ? 'attention' : 'reported' });
  }
  return {
    status: checks.some(c => c.status === 'blocked') ? 'blocked' : checks.some(c => c.status === 'attention') ? 'attention' : 'reported-ready',
    basis: 'operator-reported; no provider or backup access verified',
    checks,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) invalid();
    const info = statSync(process.argv[2]);
    if (!info.isFile() || info.size > 16384) invalid();
    const result = assessRecovery(JSON.parse(readFileSync(process.argv[2], 'utf8')));
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.status === 'reported-ready' ? 0 : result.status === 'attention' ? 1 : 2;
  } catch {
    console.error('Cannot check recovery readiness; use the non-secret recovery-plan example.');
    process.exitCode = 2;
  }
}
