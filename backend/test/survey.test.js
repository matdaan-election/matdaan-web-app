import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import express from 'express';
import {Part, Survey, Voter} from '../src/models.js';
import {surveyRoutes} from '../src/surveys.js';

test('survey routes scope records to the signed-in client and active roll, and detect competing edits', async t => {
  const voterId = 'a'.repeat(24);
  const account = {survey_enabled:true, _id:'client1', state_id:'state', city_id:'city', vidhan_sabha_id:'assembly', assigned_part_ids:['part']};
  const scope = {client_id:account._id, part_id:'part', voter_key:'epic:ABC123'};
  const empty = {reported_shifted:false, reported_deceased:false, slip_printed:false};
  const answers = {...empty, reported_shifted:true};
  const query = value => ({select:() => ({lean:async () => value})});
  let active = true;
  let stored;
  t.mock.method(Voter, 'findById', id => query(id === voterId && {part_id:'part', import_id:'current', epic_no:'ABC123'}));
  t.mock.method(Part, 'exists', async ({$and}) => {
    assert.deepEqual($and, [{state_id:'state', city_id:'city', vidhan_sabha_id:'assembly', is_active:true, _id:{$in:['part']}}, {_id:'part',active_import_id:'current'}]);
    return active;
  });
  t.mock.method(Survey, 'findOne', filter => { assert.deepEqual(filter, scope); return query(stored); });
  t.mock.method(Survey, 'create', async doc => {
    assert.deepEqual(doc, {...scope, revision:1, voluntary:true, answers});
    if (stored) throw Object.assign(new Error(), {code:11000});
    stored = {revision:1, answers};
  });
  t.mock.method(Survey, 'updateOne', async (filter, operation) => {
    assert.deepEqual(filter, {...scope, revision:filter.revision});
    if (filter.revision !== stored.revision) return {matchedCount:0};
    stored = {answers:operation.$set.answers, revision:stored.revision + operation.$inc.revision};
    return {matchedCount:1};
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
  assert.deepEqual(await (await call()).json(), {revision:0, answers:empty});
  assert.equal((await call({voluntary:true, revision:0, answers:{...answers, client_id:'other'}})).status,400);
  assert.equal((await call({voluntary:true, revision:0, answers})).status,200);
  assert.equal((await call({voluntary:true, revision:0, answers})).status,409);
  assert.equal((await call({voluntary:true, revision:1, answers:empty})).status,200);
  assert.equal((await call({voluntary:true, revision:1, answers})).status,409);
  assert.deepEqual(await (await call()).json(), {revision:2, answers:empty});
  active=false;
  assert.equal((await call()).status,404);
  assert.equal((await call({voluntary:true, revision:2, answers})).status,404);
});
