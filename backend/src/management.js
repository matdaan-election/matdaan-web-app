import {surveyFields} from './survey-fields.js';
import express from 'express';
import {issueSlipCode} from './slips.js';
import {saveImage} from './media.js';
import {importRoutes} from './imports.js';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import {z} from 'zod';
import {State,City,Assembly,Part,Client,Admin,Audit,ImportJob,Survey,SurveyEntry,Asset,ClientSession,SlipGrant} from './models.js';
import {clientCredentials} from './credentials.js';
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
  for(let attempt=0; ; attempt++){
    try {
      const result=await mongoose.connection.transaction(async session=>{
        const {target,body}=await work(session);
        await Audit.create([{actor_id:req.account._id,action,target_id:target}],{session});
        return body;
      });
      return res.json(result);
    } catch(error) {
      const keyConflict = error.code===11000 && (error.keyPattern?.subscription_key || error.keyPattern?.subscription_key_hash);
      if(!keyConflict || attempt>=4)throw error;
    }
  }
}
export function management(clientOrigin){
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
  const accessUrl = access => clientOrigin + '/#access=' + access;
  async function issueKey(session) {
    const used = await Client.distinct('subscription_key', {}, {session});
    return clientCredentials(used);
  }
  function future(value){
    const date=new Date(value);
    if(Number.isNaN(date.getTime())||date<=new Date())reject();
    return date;
  }
  const selectedFields=z.array(z.enum(surveyFields.map(f=>f.name))).min(1).max(surveyFields.length);
  router.get('/survey-fields',(_req,res)=>res.json(surveyFields));
  const details={survey_fields:selectedFields.optional(),survey_enabled:z.boolean().optional(),client_name:label,expires_at:z.iso.datetime(),campaign_title:z.string().trim().max(200).optional(),helpline:z.string().trim().max(40).optional()};
  async function buildClient(session,assembly,input){
    const keys = await issueKey(session);
    const [doc] = await Client.create([{
      ...ancestry(assembly,'vidhan_sabha_id'), ...keys,
      survey_fields:input.survey_fields,survey_enabled:input.survey_enabled===true,client_name:input.client_name, expires_at:future(input.expires_at),
      campaign_title:input.campaign_title||'', helpline:input.helpline||'',
      part_access_mode:'all', assigned_part_ids:[], is_enabled:true
    }],{session});
    return {doc,key:keys.subscription_key,access_url:accessUrl(keys.access_token)};
  }
  router.get('/constituencies',async(req,res)=>{
    const rows=await Assembly.find({is_active:true}).select('name_en name_hi ac_number state_id city_id').sort({name_en:1}).limit(500).lean();
    const states=await State.find({_id:{$in:rows.map(row=>row.state_id)}}).select('name_en name_hi').lean();
    const cities=await City.find({_id:{$in:rows.map(row=>row.city_id)}}).select('name_en name_hi').lean();
    const stateName=new Map(states.map(state=>[String(state._id),state.name_hi||state.name_en]));
    const cityName=new Map(cities.map(city=>[String(city._id),city.name_hi||city.name_en]));
    const totals=rows.length?await Part.aggregate([{$match:{is_active:true,vidhan_sabha_id:{$in:rows.map(row=>row._id)}}},{$group:{_id:'$vidhan_sabha_id',parts:{$sum:1},voters:{$sum:'$total_voters'}}}]).option({maxTimeMS:3000}):[];
    const stats=new Map(totals.map(row=>[String(row._id),row]));
    res.json({items:rows.map(row=>{
      const stat=stats.get(String(row._id));
      return {_id:row._id,name_en:row.name_en,name_hi:row.name_hi,ac_number:row.ac_number,state:stateName.get(String(row.state_id))||'',city:cityName.get(String(row.city_id))||'',parts:stat?.parts??0,voters:stat?.voters??0};
    })});
  });
  router.get('/clients',async(req,res)=>{
    const {after}=z.strictObject({after:id.optional()}).parse(req.query);
    const rows=await Client.find(after?{_id:{$gt:after}}:{}).select('survey_fields survey_enabled client_name is_enabled expires_at subscription_key access_token vidhan_sabha_id campaign_title helpline adv_banner_enabled').sort({_id:1}).limit(101).lean();
    const assemblies=await Assembly.find({_id:{$in:rows.map(row=>row.vidhan_sabha_id)}}).select('name_en name_hi ac_number').lean();
    const byId=new Map(assemblies.map(row=>[String(row._id),row]));
    res.json({items:rows.slice(0,100).map(({access_token,...row})=>({...row,access_url:access_token?accessUrl(access_token):null,constituency:byId.get(String(row.vidhan_sabha_id))||null})),next:rows.length>100?rows[99]._id:null});
  });
  router.get('/clients/:id/media/:kind',async(req,res)=>{
    const clientId=id.parse(req.params.id);
    const kind=z.enum(['logo','banner']).parse(req.params.kind);
    const asset=await Asset.findOne({client_id:clientId,kind}).select('bytes');
    if(!asset)return res.sendStatus(404);
    res.type('image/webp').send(asset.bytes);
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
    const {parent,...data}=z.strictObject({parent:id,...details}).parse(req.body);
    await mutate(req,res,'client.create',async session=>{
      const assembly=await Assembly.findOne({_id:parent,is_active:true}).session(session);
      if(!assembly)reject();
      const {doc,key,access_url}=await buildClient(session,assembly,data);
      return {target:doc._id,body:{id:doc._id,key,access_url}};
    });
  });
  router.post('/clients/:id/profile',async(req,res)=>{
    const clientId=id.parse(req.params.id);
    const input=z.strictObject({survey_fields:selectedFields.optional(),survey_enabled:z.boolean().optional(),client_name:label.optional(),campaign_title:z.string().trim().max(200).optional(),helpline:z.string().trim().max(40).optional(),expires_at:z.iso.datetime().optional(),rotate_key:z.boolean().optional(),parent:id.optional()}).parse(req.body);
    if(input.expires_at)future(input.expires_at);
    await mutate(req,res,'client.profile',async session=>{
      const $set={};
      for(const field of ['client_name','campaign_title','helpline','survey_enabled','survey_fields'])if(input[field]!==undefined)$set[field]=input[field];
      if(input.expires_at)$set.expires_at=new Date(input.expires_at);
      if(input.rotate_key)Object.assign($set,await issueKey(session));
      if(input.parent){
        const assembly=await Assembly.findOne({_id:input.parent,is_active:true}).session(session);
        if(!assembly)reject();
        Object.assign($set,ancestry(assembly,'vidhan_sabha_id'),{part_access_mode:'all',assigned_part_ids:[]});
      }
      if(!Object.keys($set).length)reject();
      const update={$set};
      if(input.rotate_key||input.parent)update.$inc={session_version:1};
      const result=await Client.updateOne({_id:clientId},update,{session});
      if(!result.matchedCount)reject();
      return {target:clientId,body:{updated:true,id:clientId,...(input.rotate_key?{key:$set.subscription_key,access_url:accessUrl($set.access_token)}:{})}};
    });
  });
  router.post('/clients/:id/clone',async(req,res)=>{
    const sourceId=id.parse(req.params.id);
    const input=z.strictObject(details).parse(req.body);
    await mutate(req,res,'client.clone',async session=>{
      const source=await Client.findById(sourceId).session(session);
      const assembly=source?await Assembly.findById(source.vidhan_sabha_id).session(session):null;
      if(!assembly)reject();
      const {doc,key,access_url}=await buildClient(session,assembly,input);
      const assets=await Asset.find({client_id:source._id}).session(session);
      if(assets.length)await Asset.create(assets.map(asset=>({client_id:doc._id,kind:asset.kind,bytes:asset.bytes})),{session});
      if(source.adv_banner_url||source.logo_url)await Client.updateOne({_id:doc._id},{$set:{adv_banner_enabled:Boolean(source.adv_banner_enabled),adv_banner_url:source.adv_banner_url,logo_url:source.logo_url}},{session});
      return {target:doc._id,body:{id:doc._id,key,access_url}};
    });
  });
  router.post('/clients/:id/access',async(req,res)=>{
    const clientId=id.parse(req.params.id);
    const {action}=z.strictObject({action:z.enum(['rotate','disable','enable'])}).parse(req.body);
    await mutate(req,res,'client.'+action,async session=>{
      const update=action==='rotate'?await issueKey(session):{is_enabled:action==='enable'};
      const result=await Client.updateOne({_id:clientId},{$set:update,$inc:{session_version:1}},{session});
      if(!result.matchedCount)reject();
      return {target:clientId,body:action==='rotate'?{key:update.subscription_key,access_url:accessUrl(update.access_token)}:{updated:true}};
    });
  });
  router.post('/clients/:id/delete',async(req,res)=>{
    const clientId=id.parse(req.params.id);
    z.strictObject({}).parse(req.body??{});
    await mutate(req,res,'client.delete',async session=>{
      const client=await Client.findById(clientId).session(session);
      if(!client)reject();
      await SurveyEntry.deleteMany({client_id:clientId}).session(session);
      await Survey.deleteMany({client_id:clientId}).session(session);
      await SlipGrant.deleteMany({client_id:clientId}).session(session);
      await ClientSession.deleteMany({owner_id:clientId}).session(session);
      await Asset.deleteMany({client_id:clientId}).session(session);
      await Client.deleteOne({_id:clientId}).session(session);
      return {target:clientId,body:{deleted:true,id:clientId}};
    });
  });
  return router;
}
