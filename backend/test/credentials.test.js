import test from 'node:test';
import assert from 'node:assert/strict';
import {clientCredentials, keyPattern} from '../src/credentials.js';

test('generate distinct twenty-character subscription codes', () => {
  const codes = Array.from({length:1000}, () => clientCredentials().subscription_key);
  assert.equal(new Set(codes).size,codes.length);
  for(const code of codes) assert.match(code,keyPattern);
});
