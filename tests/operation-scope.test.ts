import test from 'node:test';
import assert from 'node:assert/strict';
import { demoSnapshot } from '../shared/demo';
import { assertOperationScope, operationScope } from '../shared/operation-scope';
import { UserVisibleError, publicErrorMessage } from '../shared/errors';

test('confirmation authorization expires across accounts, families, modes and away/back generations', () => {
  const original = {
    ...demoSnapshot(),
    mode: 'live' as const,
    scopeGeneration: 12,
    account: { id: 'owner', name: 'Fixture' },
    homeId: 'family',
  };
  const token = operationScope(original);
  assert.doesNotThrow(() => assertOperationScope(token, original, 12));
  for (const current of [
    { ...original, account: { id: 'other', name: '' } },
    { ...original, homeId: 'other' },
    { ...original, mode: 'demo' as const },
    { ...original, scopeGeneration: 14 },
  ])
    assert.throws(() => assertOperationScope(token, current, current.scopeGeneration), /重新确认/);
  assert.throws(() => assertOperationScope(undefined, original, 12), /重新确认/);
});

test('only explicitly classified and redacted errors cross the IPC display boundary', () => {
  assert.equal(
    publicErrorMessage(new UserVisibleError('Camera unavailable')),
    'Camera unavailable',
  );
  for (const error of [
    new Error('内部中文错误'),
    new UserVisibleError('失败 token=fixture-secret'),
    new UserVisibleError('Cookie: private'),
    new UserVisibleError('失败 https://example.test/key'),
  ])
    assert.equal(publicErrorMessage(error), '操作失败，请刷新后重试。');
});
