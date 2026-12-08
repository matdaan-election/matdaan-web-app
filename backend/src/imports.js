import express from 'express';
import mongoose from 'mongoose';
import multer from 'multer';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {z} from 'zod';
import {Part,Assembly,Voter,ImportJob,Audit} from './models.js';
import {digest,normalize} from './security.js';
const worker=fileURLToPath(new URL('../workers/parse_roll.py',import.meta.url));
const id=z.string().regex(/^[a-f0-9]{24}$/);
const upload=multer({limits:{files:1,fileSize:12*1024*1024,fields:5,fieldSize:1024,parts:7}});
const bad=()=>Object.assign(new Error(),{status:422});
const objectFields=['state_id','city_id','vidhan_sabha_id','part_id'];
function scopeOf(job){return Object.fromEntries(objectFields.map(k=>[k,job[k]]));}
function report(job){return {id:job.id,status:job.status,mode:job.mode,staged:job.staged,source_count:job.source_count,part_no:job.part_no};}
async function stageRows(job,iter){
  let rows=[];
  async function flush(){
    await Voter.insertMany(rows,{ordered:true});
    job.staged+=rows.length;
    await ImportJob.updateOne({_id:job._id,status:'staging'},{$set:{staged:job.staged}});
    rows=[];
  }
  for await(const entry of iter){
    const row={...entry,...scopeOf(job),import_id:job._id};
    delete row._id;delete row.created_at;delete row.updated_at;delete row.__v;
    for(const field of ['name_hi','name_en','relation_name_hi','relation_name_en','house_no']){
      if(row[field])row[field+'_normalized']=normalize(row[field]);
    }
    rows.push(row);if(rows.length===250)await flush();
  }
  if(rows.length)await flush();
}
async function* readUpload(path,format,part){
  const proc=spawn(process.env.RENDER==='true'?fileURLToPath(new URL('../.parser/bin/python',import.meta.url)):'python3',['-I',worker,path,format,String(part)],{stdio:['ignore','pipe','ignore'],env:{PATH:process.env.PATH,LANG:'C.UTF-8'}});
  const done=once(proc,'close').catch(()=>[-1]);
  const timeout=setTimeout(()=>proc.kill('SIGKILL'),120000);
  try{
    for await(const line of createInterface({input:proc.stdout}))yield JSON.parse(line);
    if((await done)[0]!==0)throw bad();
  }finally{clearTimeout(timeout);proc.kill();await done;}
}
export function importRoutes(){
  const router=express.Router();
  let busy=false;
  router.post('/',(req,res,next)=>{
    if(busy)return res.status(429).json({error:'worker_busy'});
    busy=true;
    // The slot stays occupied until work finishes even if the browser disconnects.
    upload.single('file')(req,res,err=>{if(err){busy=false;res.status(400).json({error:'invalid_upload'});}else next();});
  },async(req,res)=>{
    let dir,job;
    try{
      const input=z.strictObject({assembly:id,part_no:z.coerce.number().int().positive(),mode:z.enum(['create','replace','append']),polling_station_name:z.string().max(200).optional(),polling_station_address:z.string().max(512).optional()}).parse(req.body);
      const fmt=extname(req.file?.originalname??'').slice(1).toLowerCase();
      if(!['xls','xlsx','csv'].includes(fmt)||!req.file?.size)throw bad();
      const assembly=await Assembly.findOne({_id:input.assembly,is_active:true}).lean();
      if(!assembly)throw bad();
      const scope={state_id:assembly.state_id,city_id:assembly.city_id,vidhan_sabha_id:assembly._id};
      const part=await Part.findOne({...scope,part_no:input.part_no}).lean();
      if(input.mode==='create'?part:!part?.is_active)throw bad();
      const match={vidhan_sabha_id:assembly._id,part_no:input.part_no,base_version:part?.data_version??0,source_digest:digest(req.file.buffer),mode:input.mode};
      const prior=await ImportJob.findOne(match);
      if(prior && prior.status!=='failed')return res.json(report(prior));
      if(prior){
        // A failed attempt owns only inactive rows. Reuse the job after cleanup.
        const claimed=await ImportJob.findOneAndUpdate({_id:prior._id,status:'failed'},{$set:{status:'staging',staged:0,source_count:0}},{new:true});
        if(!claimed)throw bad();
        job=claimed;await Voter.deleteMany({import_id:job._id,part_id:job.part_id});
      }else job=await ImportJob.create({...match,...scope,actor_id:req.account._id,part_id:part?._id??new mongoose.Types.ObjectId(),status:'staging',polling_station_name:input.polling_station_name,polling_station_address:input.polling_station_address});
      await Audit.create({action:'import.stage',actor_id:req.account._id,target_id:job._id});
      dir=await mkdtemp(join(tmpdir(),'matdaan-'));
      const path=join(dir,'upload');await writeFile(path,req.file.buffer,{mode:0o600});delete req.file.buffer;
      if(input.mode==='append' && part.active_import_id)await stageRows(job,Voter.find({...scope,part_id:part._id,import_id:part.active_import_id}).lean().cursor());
      const original=job.staged;
      await stageRows(job,readUpload(path,fmt,input.part_no));
      job.source_count=job.staged-original;
      if(!job.source_count || await Voter.countDocuments({import_id:job._id,part_id:job.part_id})!==job.staged)throw bad();
      job.status='preview';await job.save();res.status(201).json(report(job));
    }catch(e){
      if(job){await ImportJob.updateOne({_id:job._id},{$set:{status:'failed'}});await Voter.deleteMany({part_id:job.part_id,import_id:job._id});}
      throw e;
    }finally{busy=false;if(dir)await rm(dir,{recursive:true,force:true});}
  });
  router.get('/:id',async(req,res)=>{
    const job=await ImportJob.findById(id.parse(req.params.id));if(!job)throw bad();
    res.json(report(job));
  });
  router.post('/:id/confirm',async(req,res)=>{
    const result=await mongoose.connection.transaction(async session=>{
      const job=await ImportJob.findById(id.parse(req.params.id)).session(session);
      if(!job)throw bad();
      if(job.status==='active')return report(job);
      if(job.status!=='preview')throw bad();
      const meta={active_import_id:job._id,total_voters:job.staged,data_version:job.base_version+1};
      if(job.mode==='create'){
        const scope=scopeOf(job);delete scope.part_id;
        await Part.create([{...scope,...meta,_id:job.part_id,part_no:job.part_no,polling_station_name:job.polling_station_name,polling_station_address:job.polling_station_address}],{session});
      }else{
        const r=await Part.updateOne({_id:job.part_id,data_version:job.base_version,is_active:true},{$set:meta},{session});
        if(r.modifiedCount!==1)throw bad();
      }
      job.status='active';await job.save({session});
      await Audit.create([{action:'import.activate',target_id:job._id,actor_id:req.account._id}],{session});
      return report(job);
    });
    res.json(result);
  });
  return router;
}
