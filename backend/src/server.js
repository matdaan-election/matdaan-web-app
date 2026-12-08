import mongoose from 'mongoose';
import {bootstrap} from './bootstrap.js';
import {connect} from './connection.js';
import {buildApp} from './app.js';
function origin(key){
  const url=new URL(process.env[key]);
  if(url.protocol!=='https:' || url.href!==url.origin+'/')throw new Error('Invalid production origin');
  return url.origin;
}
try {
  const app=buildApp({adminOrigin:origin('ADMIN_APP_URL'),clientOrigin:origin('CLIENT_APP_URL')});
  await connect();
  if(process.env.ADMIN_EMAIL || process.env.ADMIN_INITIAL_PASSWORD){
    await bootstrap(process.env.ADMIN_EMAIL,process.env.ADMIN_INITIAL_PASSWORD);
    delete process.env.ADMIN_INITIAL_PASSWORD;
  }
  const server=app.listen(Number(process.env.PORT??3000),'0.0.0.0');
  const stop=()=>{server.close(async()=>{await mongoose.disconnect();});};
  process.once('SIGTERM',stop);process.once('SIGINT',stop);
}catch{console.error('Startup failed. Check database access and HTTPS origin settings.');process.exitCode=1;}
