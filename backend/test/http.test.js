import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {buildApp} from '../src/app.js';
let server,url;
before(async()=>{
  server=buildApp({adminOrigin:'https://admin.test',clientOrigin:'https://client.test'}).listen(0,'127.0.0.1');
  await once(server,'listening');url='http://127.0.0.1:'+server.address().port;
});
after(()=>new Promise(resolve=>server.close(resolve)));
test('readiness fails without a database while liveness remains available',async()=>{
  assert.equal((await fetch(url+'/health/live')).status,200);
  assert.equal((await fetch(url+'/health/ready')).status,503);
});
test('no session cannot read admin metrics or client parts',async()=>{
  for(const path of ['admin/analytics','client/parts']){
    const r=await fetch(url+'/api/v1/'+path);assert.equal(r.status,401);assert.equal(r.headers.get('cache-control'),'no-store');
  }
});
test('admin login rejects client origin and client login rejects non-scalar credentials',async()=>{
  const headers={origin:'https://client.test','content-type':'application/json'};
  const opts={method:'POST',headers,body:JSON.stringify({key:{$ne:null}})};
  assert.equal((await fetch(url+'/api/v1/admin/auth/login',opts)).status,403);
  assert.equal((await fetch(url+'/api/v1/client/auth/login',opts)).status,400);
});
