import {MongoMemoryReplSet} from 'mongodb-memory-server';
import mongoose from 'mongoose';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import {buildApp} from '../src/app.js';
import {Admin,Voter,Part} from '../src/models.js';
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
  const client=await create('clients',{client_name:'Test',parent:assembly.id,part_access_mode:'assigned',assigned_part_ids:[part.id],expires_at:new Date(Date.now()+60000).toISOString()});
  const login2=await req('client/auth/login',{key:client.key});
  assert.equal(login2.status,200);const cookie=login2.headers.get('set-cookie').split(';')[0];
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
  await create('clients/'+client.id+'/access',{action:'disable'});
  assert.equal((await req('client/parts',undefined,cookie)).status,401);
  console.log('Passed isolated session, hierarchy, subscription and transactional import checks');
}finally{
  if(server)await new Promise(resolve=>server.close(resolve));
  await mongoose.disconnect();await cluster.stop();
}
