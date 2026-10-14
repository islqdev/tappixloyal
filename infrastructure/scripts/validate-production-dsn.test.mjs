import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validProductionDSN } from './validate-production-dsn.mjs';

test('production database tools require unambiguous verified TLS', () => {
  assert.equal(validProductionDSN('postgres://user:fixture@db/app?sslmode=verify-full'), true);
  for (const value of [undefined, '', 'host=db sslmode=verify-full',
    'postgres://user:sslmode=verify-full@db/app?sslmode=disable',
    'postgres://user:fixture@db/app?sslmode=require',
    'postgres://user:fixture@db/app?sslmode=verify-full&sslmode=disable',
    'postgres://user:fixture@db/app?sslmode=verify-full&%73slmode=disable',
    'postgres://user:fixture@db/app?sslmode=disable#sslmode=verify-full',
    'https://db/app?sslmode=verify-full']) {
    assert.equal(validProductionDSN(value), false);
  }
});
