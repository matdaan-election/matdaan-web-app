import test from 'node:test';
import assert from 'node:assert/strict';
import {letters, stamp, subscriptionKey, keyPattern} from '../src/credentials.js';
test('subscription key uses constituency, ist date and client name', () => {
  const date = new Date('2026-12-08T06:30:00.000Z');
  assert.equal(stamp(date, 1), '01081226');
  assert.equal(subscriptionKey('Maharajpur', 'Satish Kumar', date, 1), 'MAH-01081226-SAT');
  assert.equal(letters('सतीश'), 'STS');
  assert.match(subscriptionKey('Maharajpur', 'Satish', date, 1), keyPattern);
});
