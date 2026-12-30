import {MongoMemoryReplSet} from 'mongodb-memory-server';
import mongoose from 'mongoose';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import {buildApp} from '../src/app.js';
import {Admin,Client,Voter,Part} from '../src/models.js';
const cluster=await MongoMemoryReplSet.create({replSet:{count:1}});
let server;
try{
  await mongoose.connect(cluster.getUri('isolated_tests'));
  for(const model of Object.values(mongoose.models))await model.init();
  const origin='https://example.test';
  server=buildApp({adminOrigin:origin,clientOrigin:origin}).listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port+'/api/v1/';
  const req=async(path,body,cookie='')=>{
    const multipart=body instanceof FormData;
    const headers={origin,cookie};
    if(body&&!multipart)headers['content-type']='application/json';
    return fetch(base+path,{method:body?'POST':'GET',headers,body:multipart?body:body?JSON.stringify(body):undefined});
  };
  const password='Isolated test password only';
  await Admin.create({email:'owner@example.test',role:'owner',password_hash:await bcrypt.hash(password,4)});
  const login=await req('admin/auth/login',{email:'owner@example.test',password});
  assert.equal(login.status,200);const admin=login.headers.get('set-cookie').split(';')[0];
  const create=async(path,body)=>{const r=await req('admin/'+path,body,admin);assert.ok(r.ok,path+' '+r.status);return r.json();};
  const names={name_hi:'परीक्षण',name_en:'Test'};
  const state=await create('states',{...names,code:'X'});
  const city=await create('cities',{...names,parent:state.id});
  const assembly=await create('vidhan-sabhas',{...names,parent:city.id,ac_number:1,revision_year:2027});
  const part=await create('parts',{parent:assembly.id,part_no:1,polling_station_name:'Test',polling_station_address:'Test'});
  const client=await create('clients',{client_name:'Test',parent:assembly.id,expires_at:new Date(Date.now()+60000).toISOString()});
  assert.match(client.key,/^[0-9]{4}$/);
  assert.equal((await req('client/auth/login',{key:'12345'})).status,400);
  const login2=await req('client/auth/login',{key:client.key.toLowerCase()});
  assert.equal(login2.status,200);const cookie=login2.headers.getSetCookie().find(c=>c.startsWith('__Host-matdaan-client=')).split(';')[0];
  assert.equal((await (await req('client/parts',undefined,cookie)).json()).items.length,1);
  const stage=async(csv)=>{
    const body=new FormData();body.set('assembly',assembly.id);body.set('part_no','1');body.set('mode','replace');body.set('file',new Blob([csv],{type:'text/csv'}),'test.csv');
    return req('admin/imports',body,admin);
  };
  const csv='serial number,voter name\n1,परीक्षण\n';
  const r=await stage(csv);assert.equal(r.status,201);const job=await r.json();
  assert.equal((await Part.findById(part.id)).total_voters,0);
  await create('imports/'+job.id+'/confirm',{});
  assert.equal((await Part.findById(part.id)).total_voters,1);
  assert.equal(await Voter.countDocuments({import_id:job.id}),1);
  assert.equal((await stage(csv+'1,duplicate\n')).status,409);
  assert.equal(String((await Part.findById(part.id)).active_import_id),job.id);
  // Check both wire formats and the cursor against the same published roll.
  const seed=await Voter.findOne({import_id:job.id}).lean();
  const extra=Array.from({length:35},(_,i)=>({...seed,_id:new mongoose.Types.ObjectId(),sr_no:i+2}));
  const hidden={...seed,_id:new mongoose.Types.ObjectId(),import_id:new mongoose.Types.ObjectId()};
  await Voter.collection.insertMany([...extra,hidden]);
  const pageUrl=base+'client/directory?limit=32';
  const getPage=encoding=>fetch(pageUrl,{headers:{origin,cookie,'accept-encoding':encoding}});
  const compressed=await getPage('gzip');
  assert.equal(compressed.headers.get('content-encoding'),'gzip');
  assert.match(compressed.headers.get('vary'),/Accept-Encoding/i);
  const first=await compressed.json();
  const plain=await getPage('identity');
  assert.equal(plain.headers.get('content-encoding'),null);
  assert.deepEqual(await plain.json(),first);
  const last=await (await req('client/directory?limit=32&after='+first.next,undefined,cookie)).json();
  assert.equal(last.next,null);
  assert.deepEqual([...first.items,...last.items].map(row=>row.id),[seed,...extra].map(row=>String(row._id)));
  await Voter.deleteMany({_id:{$in:[...extra,hidden].map(row=>row._id)}});
  process.env.ASSISTED_LOOKUP_ENABLED='true';
  const voter=await Voter.findOne({import_id:job.id});
  const surveyPath = 'client/voters/' + voter._id + '/survey?client=' + client.id;
  assert.equal((await req(surveyPath, undefined, cookie)).status, 403);
  await Client.updateOne({_id:client.id}, {$set:{survey_enabled:true}});
  const initialSurvey = await (await req(surveyPath, undefined, cookie)).json();
  assert.equal(initialSurvey.history.length, 0);
  const survey = {submission_id:crypto.randomUUID(), voluntary:true, answers:{slip_printed:true}};
  assert.equal((await req(surveyPath, survey, cookie)).status, 201);
  assert.equal((await req(surveyPath, survey, cookie)).status, 200);
  assert.equal((await (await req(surveyPath, undefined, cookie)).json()).history[0].answers.slip_printed, true);
  voter.epic_no='SYNTHETIC-TEST-ONLY';await voter.save();
  const issue=await create('voters/slip-grants',{client_id:client.id,part_id:part.id,epic_no:voter.epic_no,verified_in_person:true});
  const slip=await req('client/voter-lookup',{code:issue.code},cookie);
  assert.equal(slip.status,200);assert.equal((await slip.json()).sr_no,1);
  assert.equal((await req('client/voter-lookup',{code:issue.code},cookie)).status,422);
  await create('clients/'+client.id+'/access',{action:'disable'});
  assert.equal((await req('client/parts',undefined,cookie)).status,401);
  const replacement = 'admin/imports/replacement/' + assembly.id;
  const upload = new FormData();
  upload.set('file',new Blob(['serial number,voter name\n1,First\n2,Second\n3,\n']),'fixture.csv');
  const started = await req(replacement,upload,admin);
  assert.equal(started.status,202);
  const {id:reviewId} = await started.json();
  async function waitForPhase(phase){
    for(let poll=0;poll<150;poll++){
      const response=await req(replacement,undefined,admin);
      const state=await response.json();
      assert.equal(state.id,reviewId);
      assert.notEqual(state.phase,'failed',state.error);
      if(state.phase===phase)return state;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    assert.fail('Workbook did not reach '+phase);
  }
  const ready=await waitForPhase('ready');
  assert.equal(ready.excluded,1);
  assert.equal((await Part.findById(part.id)).total_voters,1);
  const confirm={id:reviewId,replace:true,accepted_exclusions:0};
  assert.equal((await req(replacement+'/confirm',confirm,admin)).status,422);
  confirm.accepted_exclusions=1;
  assert.equal((await req(replacement+'/confirm',confirm,admin)).status,202);
  const done=await waitForPhase('done');
  assert.equal(done.voters,2);
  assert.equal(done.completed,1);
  assert.equal((await Part.findById(part.id)).total_voters,2);
  assert.equal((await req(replacement+'/confirm',confirm,admin)).status,200);
  const already = new FormData();
  already.set('apply','1');
  already.set('file',upload.get('file'));
  const again = await req(replacement,already,admin);
  assert.equal(again.status,202);
  async function completed(path){
    for(let poll=0;poll<150;poll++){
      const status=await (await req(path,undefined,admin)).json();
      assert.notEqual(status.phase,'failed',status.error);
      if(status.phase==='done')return status;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    assert.fail('Workbook did not finish');
  }
  assert.equal((await completed(replacement)).unchanged,true);
  const fresh=new FormData();
  fresh.set('file',new Blob(['serial number,voter name\n1,Example\n']),'fresh.csv');
  for(const [key,value] of Object.entries({apply:'1',cityId:city.id,nameHi:'New area',nameEn:'New area',acNumber:'22'}))fresh.set(key,value);
  const newPath='admin/imports/replacement/new';
  assert.equal((await req(newPath,fresh,admin)).status,202);
  assert.equal((await completed(newPath)).voters,1);
  console.log('Passed isolated session, hierarchy, subscription and transactional import checks');
}finally{
  if(server)await new Promise(resolve=>server.close(resolve));
  await mongoose.disconnect();await cluster.stop();
}
