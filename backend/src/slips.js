import mongoose from 'mongoose';
import {z} from 'zod';
import {Client,Part,Voter,SlipGrant,Audit} from './models.js';
import {digest,partFilter,token} from './security.js';
const id=z.string().regex(/^[a-f0-9]{24}$/);
const deny=()=>Object.assign(new Error(),{status:422});
export async function issueSlipCode(req,res){
  if(process.env.ASSISTED_LOOKUP_ENABLED!=='true')return res.status(403).json({error:'verification_unavailable'});
  const input=z.strictObject({client_id:id,part_id:id,epic_no:z.string().trim().min(1).max(64),verified_in_person:z.literal(true)}).parse(req.body);
  const code=token();
  await mongoose.connection.transaction(async session=>{
    const client=await Client.findOne({_id:input.client_id,is_enabled:true,expires_at:{$gt:new Date()}}).session(session);
    if(!client)throw deny();
    const part=await Part.findOne({$and:[partFilter(client),{_id:input.part_id}]}).session(session);
    if(!part?.active_import_id)throw deny();
    const voter=await Voter.findOne({part_id:part._id,import_id:part.active_import_id,vidhan_sabha_id:client.vidhan_sabha_id,epic_no:input.epic_no}).select('_id').maxTimeMS(3000).session(session);
    if(!voter)throw deny();
    await SlipGrant.create([{client_id:client._id,voter_id:voter._id,part_id:part._id,import_id:part.active_import_id,credential_hash:digest(code),version:client.session_version,expires_at:new Date(Date.now()+600000)}],{session});
    await Audit.create([{action:'slip.in_person_verification',actor_id:req.account._id,target_id:client._id}],{session});
  });
  res.json({code});
}
export async function redeemSlip(req,res){
  if(process.env.ASSISTED_LOOKUP_ENABLED!=='true')return res.status(403).json({error:'verification_unavailable'});
  const {code}=z.strictObject({code:z.string().regex(/^[\w-]{43}$/)}).parse(req.body);
  const client=req.account;
  const data=await mongoose.connection.transaction(async session=>{
    const grant=await SlipGrant.findOneAndDelete({credential_hash:digest(code),client_id:client._id,version:client.session_version,expires_at:{$gt:new Date()}}).session(session);
    if(!grant)throw deny();
    const part=await Part.findOne({$and:[partFilter(client),{_id:grant.part_id,active_import_id:grant.import_id}]}).session(session);
    if(!part)throw deny();
    const voter=await Voter.findOne({_id:grant.voter_id,part_id:part._id,import_id:part.active_import_id,vidhan_sabha_id:client.vidhan_sabha_id}).select('name_en name_hi sr_no -_id').session(session).lean();
    if(!voter)throw deny();
    return {...voter,part_no:part.part_no,polling_station_name:part.polling_station_name,polling_station_address:part.polling_station_address,helpline:client.helpline};
  });
  res.json(data);
}
