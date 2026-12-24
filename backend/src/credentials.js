import {randomInt} from 'node:crypto';
import {token,digest} from './security.js';

export const keyPattern = /^\d{4}$/;
export function unusedKey(used) {
  const occupied = new Set(used);
  const available = [];
  for (let n = 0; n < 10000; n++) {
    const key = String(n).padStart(4, '0');
    if (!occupied.has(key)) available.push(key);
  }
  if (!available.length) {
    throw Object.assign(new Error('All four-digit keys are assigned'), {status:409, publicError:'key_pool_full'});
  }
  return available[randomInt(available.length)];
}

export function clientCredentials(used) {
  const key = unusedKey(used);
  const access = token();
  return {
    subscription_key:key, subscription_key_prefix:key,
    access_token:access, subscription_key_hash:digest(access + '.' + key),
    // Older MongoDB collection validators require a string in this field.
    password_hash:'disabled'
  };
}
