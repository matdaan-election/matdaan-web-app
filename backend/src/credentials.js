import {randomInt} from 'node:crypto';
import {digest} from './security.js';
export const keyPattern=/^[0-9]{4}$/;
export function clientCredentials(taken=[]) {
  const used=new Set(taken);
  const available=[];
  for(let n=0;n<10000;n++){
    const code=String(n).padStart(4,'0');
    if(!used.has(code)) available.push(code);
  }
  if(!available.length) throw Object.assign(new Error('Code pool full'),{status:409,publicError:'key_pool_full'});
  const key=available[randomInt(available.length)];
  return {subscription_key:key,subscription_key_prefix:key,subscription_key_hash:digest(key),password_hash:'disabled'};
}
