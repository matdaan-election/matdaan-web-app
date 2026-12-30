import test from 'node:test';
import assert from 'node:assert/strict';
import {clientCredentials, keyPattern} from '../src/credentials.js';

test('allocate a unique four-digit code including leading zeroes',()=>{
  const occupied=Array.from({length:10000},(_,i)=>String(i).padStart(4,'0'));
  assert.match(clientCredentials().subscription_key,keyPattern);
  assert.equal(clientCredentials(occupied.slice(1)).subscription_key,'0000');
  assert.throws(()=>clientCredentials(occupied));
});
