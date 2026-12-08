import test from 'node:test';
import assert from 'node:assert/strict';
import {active,partFilter,normalize,digest,token} from '../src/security.js';
const now=new Date(100);
const owner={is_enabled:true,session_version:2,expires_at:new Date(150)};
const session={version:2,expires_at:new Date(200)};
test('requires an active owner and matching unexpired session',()=>{
  assert.ok(active(owner,session,now));
  for(const change of [{is_enabled:false},{session_version:3},{expires_at:now}]) assert.equal(active({...owner,...change},session,now),false);
  assert.equal(active(owner,{...session,expires_at:now},now),false);
  assert.equal(active(null,session,now),false);
});
test('unknown part mode fails closed and all parts remain geographically scoped',()=>{
  const client={state_id:'s',city_id:'c',vidhan_sabha_id:'a'};
  assert.deepEqual(partFilter(client)._id,{$in:[]});
  assert.deepEqual(partFilter({...client,part_access_mode:'all'}),{...client,is_active:true});
});
test('normalization preserves Hindi vowel signs',()=>{
  assert.notEqual(normalize('दिन'),normalize('दीन'));
  assert.equal(normalize('  फ़ैज़  '),normalize('फ़ैज़'));
});
test('credentials use distinct 256-bit tokens and deterministic hashes',()=>{
  const raw=token(); assert.equal(raw.length,43); assert.notEqual(raw,token());
  assert.equal(digest(raw).length,64); assert.equal(digest(raw),digest(raw));
});
