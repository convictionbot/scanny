import test from 'node:test';
import assert from 'node:assert/strict';
import { marker, validate } from './version.mjs';

const pkg = { version: '1.0.0', release: { product: 'Connie', from: '0.2.5' } };
test('first release accepts the existing transition PR and canonical version name', () => {
  validate(pkg, '0.2.5', 'release/beta-0.2.6');
  validate(pkg, '0.2.5', 'release/v1.0.0');
  for (const ref of ['feature/foo', 'release/v1.0.1', 'main', '']) {
    assert.throws(() => validate(pkg, '0.2.5', ref));
  }
});
test('each successor advances the actual main version, including double digits', () => {
  const next = { version: '1.10.0', release: { product: 'Connie', from: '1.9.0' } };
  validate(next, '1.9.0', 'release/v1.10.0');
  assert.throws(() => validate(next, '1.8.0'));
  assert.throws(() => validate(next, '1.9.0', 'release/beta-0.2.6'));
  for (const version of ['1.9.0', '1.8.1', '1.10', '01.10.0', '1.11.0/foo', '1.10.0-beta']) {
    assert.throws(() => validate({ ...next, version }, '1.9.0'));
  }
});
test('the public version stamp contains only release identity and the exact commit', () => {
  const sha = 'a'.repeat(40);
  assert.deepEqual(marker({ ...pkg, unrelated: 1 }, sha),
    { product: 'Connie', version: '1.0.0', from: '0.2.5', revision: sha });
  assert.throws(() => marker(pkg, sha.slice(0, 7)));
});
