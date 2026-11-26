import test from 'node:test';
import assert from 'node:assert/strict';
import { runSelfTests, SELF_TEST_IDS } from '../js/selftest.mjs';

test('the in-page self-test runs 8 checks in a fixed order', async () => {
  const r = await runSelfTests();
  assert.deepEqual(r.map((x) => x.id), SELF_TEST_IDS);
  assert.equal(r.length, 8);
});

test('every in-page self-test check passes', async () => {
  const r = await runSelfTests();
  const failed = r.filter((x) => !x.ok).map((x) => x.id);
  assert.deepEqual(failed, []);
});

test('self-test results carry keys, not sentences, so they re-render per language', async () => {
  for (const x of await runSelfTests()) assert.deepEqual(Object.keys(x).sort(), ['id', 'ok']);
});
