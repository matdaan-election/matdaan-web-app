import test from 'node:test';
import assert from 'node:assert/strict';
import {unusedKey, keyPattern} from '../src/credentials.js';

test('allocate a free four-digit string, including leading zeros', () => {
  const keys = Array.from({length:10000}, (_, n) => String(n).padStart(4, '0'));
  assert.match(unusedKey([]), keyPattern);
  assert.equal(unusedKey(keys.slice(1)), '0000');
  assert.throws(() => unusedKey(keys), {publicError:'key_pool_full'});
});
