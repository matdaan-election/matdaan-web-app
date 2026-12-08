import express from 'express';
import {issueSlipCode} from './slips.js';
import {saveImage} from './media.js';
import {importRoutes} from './imports.js';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import {z} from 'zod';
import {State,City,Assembly,Part,Client,Admin,Audit,ImportJob} from './models.js';
import {token,digest} from './security.js';
const id=z.string().regex(/^[a-f0-9]{24}$/), label=z.string().trim().min(1).max(200);
const common={name_en:label,name_hi:label};
const hierarchy=[
  ['states',State,null,null,{...common,code:label.max(16)}],
  ['cities',City,State,'state_id',common],
  ['vidhan-sabhas',Assembly,City,'city_id',{...common,ac_number:z.int().positive(),revision_year:z.int().min(1950).max(2200)}],
  ['parts',Part,Assembly,'vidhan_sabha_id',{part_no:z.int().positive(),polling_station_name:label,polling_station_address:label}]
];
function reject(){throw Object.assign(new Error(),{status:422});}
function ancestry(parent,parentKey){
  const out={};
  for(const k of ['state_id','city_id','vidhan_sabha_id'])if(parent?.[k])out[k]=parent[k];
  if(parentKey)out[parentKey]=parent._id;
  return out;
}
async function mutate(req,res,action,work){
  const result=await mongoose.connection.transaction(async session=>{
    const {target,body}=await work(session);
    await Audit.create([{actor_id:req.account._id,action,target_id:target}],{session});
    return body;
  });
  res.json(result);
}
export function management(){
  const router=express.Router();
  router.post('/auth/password',async(req,res)=>{
    const input=z.strictObject({current:z.string().max(72),password:z.string().min(16).max(72)}).parse(req.body);
    if(Buffer.byteLength(input.password)>72)reject();
    const owner=await Admin.findById(req.account._id);
    if(!await bcrypt.compare(input.current,owner.password_hash))return res.sendStatus(403);
    const password_hash=await bcrypt.hash(input.password,12);
    await mutate(req,res,'admin.password.changed',async session=>{
      const result=await Admin.updateOne({_id:owner._id,session_version:owner.session_version},{$set:{password_hash},$inc:{session_version:1}},{session});
      if(result.modifiedCount!==1)reject();
      return {target:owner._id,body:{updated:true}};
    });
  });
  router.use((req,res,next)=>req.account.role==='owner'?next():res.sendStatus(403));
  router.post('/voters/slip-grants',issueSlipCode);
  router.post('/media',express.json({limit:'1500kb'}),saveImage);
  router.get('/clients',async(req,res)=>{
    const {after}=z.strictObject({after:id.optional()}).parse(req.query);
    const rows=await Client.find(after?{_id:{$gt:after}}:{}).select('client_name is_enabled expires_at subscription_key_prefix vidhan_sabha_id').sort({_id:1}).limit(101).lean();
    res.json({items:rows.slice(0,100),next:rows.length>100?rows[99]._id:null});
  });
  router.get('/audit',async(req,res)=>{
    const {before}=z.strictObject({before:id.optional()}).parse(req.query);
    const rows=await Audit.find(before?{_id:{$lt:before}}:{}).sort({_id:-1}).limit(50).lean();
    res.json({items:rows});
  });
  router.post('/clients/:id/config',async(req,res)=>{
    const clientId=id.parse(req.params.id);
    const data=z.strictObject({campaign_title:label.optional(),slogan:z.string().max(200).optional(),helpline:z.string().max(40).optional(),slip_footer:z.string().max(160).optional(),adv_banner_caption:z.string().max(200).optional(),adv_banner_enabled:z.boolean().optional(),phone:z.string().max(40).optional(),notes:z.string().max(1000).optional(),expires_at:z.iso.datetime().optional()}).parse(req.body);
    await mutate(req,res,'client.config',async session=>{
      const result=await Client.updateOne({_id:clientId},{$set:data,$inc:{session_version:1}},{session});
      if(!result.matchedCount)reject();
      return {target:clientId,body:{updated:true}};
    });
  });
  router.use('/imports',importRoutes());
  for(const [path,Model,Parent,parentKey,fields] of hierarchy){
    router.get('/'+path,async(req,res)=>{
      const input=z.strictObject({...(Parent?{parent:id}:{}),after:id.optional()}).parse(req.query);
      const where=Parent?{[parentKey]:input.parent}:{};
      if(input.after)where._id={$gt:input.after};
      const rows=await Model.find(where).sort({_id:1}).limit(101).lean();
      res.json({items:rows.slice(0,100),next:rows.length>100?rows[99]._id:null});
    });
    router.post('/'+path+'/:id/edit',async(req,res)=>{
      const target=id.parse(req.params.id);
      const editable=path==='parts'?{polling_station_name:label,polling_station_address:label}:{name_hi:label,name_en:label};
      const data=z.strictObject(editable).partial().parse(req.body);
      if(!Object.keys(data).length)reject();
      await mutate(req,res,path+'.edit',async session=>{
        const result=await Model.updateOne({_id:target},{$set:data},{session,runValidators:true});
        if(!result.matchedCount)reject();return {target,body:{updated:true}};
      });
    });
    router.post('/'+path+'/:id/archive',async(req,res)=>{
      const target=id.parse(req.params.id);
      await mutate(req,res,path+'.archive',async session=>{
        const child=hierarchy.find(item=>item[2]===Model);
        if(child && await child[1].exists({[child[3]]:target}).session(session))reject();
        if(path==='vidhan-sabhas' && await Client.exists({vidhan_sabha_id:target}).session(session))reject();
        if(path==='parts' && (await Client.exists({assigned_part_ids:target}).session(session) || await ImportJob.exists({part_id:target}).session(session)))reject();
        const result=await Model.updateOne({_id:target},{$set:{is_active:false}},{session});
        if(!result.matchedCount)reject();return {target,body:{archived:true}};
      });
    });
    router.post('/'+path,async(req,res)=>{
      const {parent,...data}=z.strictObject({...fields,...(Parent?{parent:id}:{})}).parse(req.body);
      await mutate(req,res,path+'.create',async session=>{
        const location=Parent?await Parent.findOneAndUpdate({_id:parent,is_active:true},{$inc:{__v:1}},{session,new:true}):null;
        if(Parent&&!location)reject();
        const [doc]=await Model.create([{...data,...ancestry(location,parentKey)}],{session});
        return {target:doc._id,body:{id:doc._id}};
      });
    });
  }
  router.post('/clients',async(req,res)=>{
    const {parent,...data}=z.strictObject({parent:id,client_name:label,expires_at:z.iso.datetime(),part_access_mode:z.enum(['assigned','all']),assigned_part_ids:z.array(id).max(500),helpline:z.string().max(40).optional()}).parse(req.body);
    if(new Date(data.expires_at)<=new Date() || (data.part_access_mode==='all'&&data.assigned_part_ids.length))reject();
    const key=token();
    await mutate(req,res,'client.create',async session=>{
      const assembly=await Assembly.findOneAndUpdate({_id:parent,is_active:true},{$inc:{__v:1}},{session,new:true});
      if(!assembly)reject();
      const scope=ancestry(assembly,'vidhan_sabha_id');
      const count=await Part.countDocuments({...scope,is_active:true,_id:{$in:data.assigned_part_ids}}).session(session);
      if(count!==data.assigned_part_ids.length)reject();
      const [doc]=await Client.create([{...scope,...data,is_enabled:true,subscription_key_prefix:key.slice(0,8),subscription_key_hash:digest(key)}],{session});
      return {target:doc._id,body:{id:doc._id,key}};
    });
  });
  router.post('/clients/:id/access',async(req,res)=>{
    const clientId=id.parse(req.params.id);
    const {action}=z.strictObject({action:z.enum(['rotate','disable','enable'])}).parse(req.body);
    const key=action==='rotate'?token():null;
    await mutate(req,res,'client.'+action,async session=>{
      const update=key?{subscription_key_hash:digest(key),subscription_key_prefix:key.slice(0,8)}:{is_enabled:action==='enable'};
      const result=await Client.updateOne({_id:clientId},{$set:update,$inc:{session_version:1}},{session});
      if(!result.matchedCount)reject();
      return {target:clientId,body:key?{key}:{updated:true}};
    });
  });
  return router;
}
