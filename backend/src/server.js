import {indexExistingVoters} from './directory-search.js';
import mongoose from 'mongoose';
import {bootstrap} from './bootstrap.js';
import {connect} from './connection.js';
import {buildApp} from './app.js';
function origin(key){
  const url=new URL(process.env[key]);
  const local=url.hostname==='localhost'||url.hostname==='127.0.0.1';
  if(url.href!==url.origin+'/'||(url.protocol!=='https:'&&!local))throw new Error('Invalid app origin');
  return url.origin;
}
let stage='https_origin';
try {
  const app=buildApp({adminOrigin:origin('ADMIN_APP_URL'),clientOrigin:origin('CLIENT_APP_URL')});
  stage='database_connection';
  await connect();
  if(process.env.ADMIN_EMAIL || process.env.ADMIN_INITIAL_PASSWORD){
    stage='admin_bootstrap';
    await bootstrap(process.env.ADMIN_EMAIL,process.env.ADMIN_INITIAL_PASSWORD);
    delete process.env.ADMIN_INITIAL_PASSWORD;
  }
  stage='server_listen';
  const server=app.listen(Number(process.env.PORT??3000),'0.0.0.0');
  indexExistingVoters().catch(() => console.error('Voter search indexing paused. It will resume on restart.'));
  const stop=()=>{server.close(async()=>{await mongoose.disconnect();});};
  process.once('SIGTERM',stop);process.once('SIGINT',stop);
}catch(err){
  const knownTypes=new Set(['ZodError','ValidationError','MongoServerError','MongoServerSelectionError','MongooseServerSelectionError','TypeError','Error']);
  console.error(JSON.stringify({event:'startup_failed',stage,type:knownTypes.has(err?.name)?err.name:'UnknownError',code:Number.isInteger(err?.code)?err.code:undefined}));
  if(stage==='admin_bootstrap' && err?.name==='ZodError') console.error('Admin email format is invalid.');
  if(stage==='admin_bootstrap' && (typeof process.env.ADMIN_INITIAL_PASSWORD!=='string' || process.env.ADMIN_INITIAL_PASSWORD.length<16 || Buffer.byteLength(process.env.ADMIN_INITIAL_PASSWORD)>72)) console.error('Admin bootstrap password must be at least 16 characters and at most 72 UTF-8 bytes.');
  await mongoose.disconnect().catch(()=>{});
  process.exitCode=1;
}
