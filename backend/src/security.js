import {randomBytes,createHash} from 'node:crypto';
export const token = () => randomBytes(32).toString('base64url');
export const digest = value => createHash('sha256').update(value).digest('hex');
export const normalize = value => value.normalize('NFC').trim().replace(/\s+/gu,' ').toLowerCase();
export function active(owner,session,now=new Date()) {
  return Boolean(owner?.is_enabled && session && session.expires_at > now &&
    owner.session_version === session.version && (!owner.expires_at || owner.expires_at > now));
}
export function partFilter(client) {
  const filter={state_id:client.state_id,city_id:client.city_id,vidhan_sabha_id:client.vidhan_sabha_id,is_active:true};
  if(client.part_access_mode!=='all') filter._id={$in:client.assigned_part_ids??[]};
  return filter;
}
