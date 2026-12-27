import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import express from 'express';
import {Part, Survey, SurveyEntry, Voter} from '../src/models.js';
import {surveyRoutes} from '../src/surveys.js';

test('survey routes scope records to the signed-in client and active roll, and append voluntary responses idempotently', async t => {
  const voterId = 'a'.repeat(24);
  const account = {survey_enabled:true, _id:'client1', state_id:'state', city_id:'city', vidhan_sabha_id:'assembly', assigned_part_ids:['part']};
  const scope = {client_id:account._id, part_id:'part', voter_key:'epic:ABC123'};
  const answers = {reported_shifted:true};
  const query = value => ({select:() => ({lean:async () => value})});
  let active = true;
  const entries = new Map();
  t.mock.method(Voter, 'findById', id => query(id === voterId && {part_id:'part', import_id:'current', epic_no:'ABC123'}));
  t.mock.method(Part, 'exists', async ({$and}) => {
    assert.deepEqual($and, [{state_id:'state', city_id:'city', vidhan_sabha_id:'assembly', is_active:true, _id:{$in:['part']}}, {_id:'part',active_import_id:'current'}]);
    return active;
  });
  t.mock.method(Survey, 'findOne', filter => { assert.deepEqual(filter, scope); return query(null); });
  t.mock.method(SurveyEntry, 'find', filter => {
    assert.deepEqual(filter,scope);
    return {select:()=>({sort:()=>({limit:()=>({lean:async()=>Array.from(entries.values()).reverse()})})})};
  });
  t.mock.method(SurveyEntry, 'findOne', filter => query(entries.get(filter.submission_id)));
  t.mock.method(SurveyEntry, 'create', async doc => {
    assert.equal(doc.client_id, scope.client_id);
    assert.equal(doc.voter_key, scope.voter_key);
    if(entries.has(doc.submission_id))throw Object.assign(new Error(), {code:11000});
    entries.set(doc.submission_id,{answers:doc.answers,created_at:new Date()});
  });
  const app = express();
  app.use(express.json(), (req, _res, next) => {req.account=account;next();}, surveyRoutes());
  app.use((err,_req,res,_next) => res.sendStatus(err.name === 'ZodError' ? 400 : 500));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const address = 'http://127.0.0.1:' + server.address().port + '/voters/' + voterId + '/survey';
  const call = (body, client='client1') => fetch(address + '?client=' + client, body &&
    {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(body)});
  account.survey_enabled=false;
  assert.equal((await call()).status,403);
  account.survey_enabled=true;
  assert.equal((await call({revision:0, answers})).status,400);
  assert.equal((await call(undefined, 'other')).status, 403);
  assert.deepEqual((await (await call()).json()).history, []);
  const first={submission_id:crypto.randomUUID(),voluntary:true,answers};
  assert.equal((await call({...first,answers:{mobile:'9999999999'}})).status,400);
  assert.equal((await call(first)).status,201);
  assert.equal((await call(first)).status,200);
  assert.equal((await call({...first,answers:{slip_printed:true}})).status,409);
  account.survey_fields=['mobile','reported_shifted'];
  assert.equal((await call({...first,submission_id:crypto.randomUUID(),answers:{mobile:'9999999999'}})).status,201);
  assert.equal((await (await call()).json()).history.length,2);
  account.survey_fields=['reported_shifted'];
  assert.equal((await (await call()).json()).history.length,1);
  const empty={...first,submission_id:crypto.randomUUID(),answers:{}};
  assert.equal((await call(empty)).status,201);
  assert.equal((await call(empty)).status,200);
  assert.deepEqual((await (await call()).json()).history[0].answers,{});
  const doc=new SurveyEntry({...scope,...empty});
  assert.deepEqual(doc.toBSON().answers,{});
  active=false;
  assert.equal((await call()).status,404);
  assert.equal((await call({voluntary:true, revision:2, answers})).status,404);
});
