import {randomBytes} from 'node:crypto';
import {digest} from './security.js';
export const keyPattern=/^[A-F0-9]{20}$/;
export function clientCredentials() {
  const key=randomBytes(10).toString('hex').toUpperCase();
  return {subscription_key:key,subscription_key_prefix:key.slice(0,4),subscription_key_hash:digest(key),password_hash:'disabled'};
}
