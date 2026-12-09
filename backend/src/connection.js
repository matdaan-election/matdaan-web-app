import {existsSync,readFileSync} from 'node:fs';
import mongoose from 'mongoose';
import {fileURLToPath} from 'node:url';
function loadEnv(name,override){
  const path=fileURLToPath(new URL('../'+name,import.meta.url));
  if(!existsSync(path))return;
  for(const line of readFileSync(path,'utf8').split('\n')){
    const trimmed=line.trim();
    if(!trimmed||trimmed.startsWith('#'))continue;
    const split=trimmed.indexOf('=');
    if(split<1)continue;
    const key=trimmed.slice(0,split).trim();
    let value=trimmed.slice(split+1).trim();
    if(value.length>1&&(value.startsWith('"')&&value.endsWith('"')||value.startsWith("'")&&value.endsWith("'")))value=value.slice(1,-1);
    if(override||process.env[key]===undefined)process.env[key]=value;
  }
}
loadEnv('.env',false);
loadEnv('.env.local',true);
export async function connect() {
  const uri=process.env.MONGODB_URI;
  if(!uri?.startsWith('mongodb+srv://')) throw new Error('An Atlas SRV URI is required');
  await mongoose.connect(uri,{dbName:'matdaan',tls:true,autoIndex:false,autoCreate:false,maxPoolSize:10,serverSelectionTimeoutMS:8000});
}
