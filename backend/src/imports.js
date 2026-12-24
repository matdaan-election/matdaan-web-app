import express from 'express';
import mongoose from 'mongoose';
import multer from 'multer';
import {existsSync,createReadStream} from 'node:fs';
import {mkdtemp,rm,writeFile,rename} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {z} from 'zod';
import {Part,Assembly,Voter,ImportJob,Audit,State,City} from './models.js';
import {digest,normalize,token} from './security.js';
const worker=fileURLToPath(new URL('../workers/parse_roll.py',import.meta.url));
const bundledPython=fileURLToPath(new URL('../.parser/bin/python',import.meta.url));
function pythonBin(){return existsSync(bundledPython)?bundledPython:'python3';}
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
    for(const extra of ['constituency','state','lok_sabha','polling_station_name','polling_station_address'])delete row[extra];
    rows.push(row);if(rows.length===250)await flush();
  }
  if(rows.length)await flush();
}
async function* readUpload(path,format,part){
  const proc=spawn(pythonBin(),['-I',worker,path,format,String(part)],{stdio:['ignore','pipe','ignore'],env:{PATH:process.env.PATH,LANG:'C.UTF-8'}});
  const done=once(proc,'close').catch(()=>[-1]);
  const timeout=setTimeout(()=>proc.kill('SIGKILL'),600000);
  try{
    for await(const line of createInterface({input:proc.stdout}))yield JSON.parse(line);
    if((await done)[0]!==0)throw Object.assign(bad(),{publicError:'workbook_unreadable'});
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
  const workbookUpload=multer({dest:tmpdir(),limits:{files:1,fileSize:64*1024*1024,fields:8,fieldSize:1024,parts:10}});
  function sameName(value){return {$regex:'^'+value.trim().replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'$',$options:'i'};}
  async function inspectFile(path,fmt,mode='inspect',progress){
    const proc=spawn(pythonBin(),['-I',worker,path,fmt,mode,...(progress?['--progress']:[])],{stdio:['ignore','pipe',progress?'pipe':'ignore'],env:{PATH:process.env.PATH,LANG:'C.UTF-8'}});
    const done=once(proc,'close').catch(()=>[-1]);
    let stalled=false;
    const timeout=setTimeout(()=>{stalled=true;proc.kill('SIGKILL');},600000);
    if(progress){
      createInterface({input:proc.stderr}).on('line',line=>{
        try {
          const row=JSON.parse(line);
          if(typeof row.sheet==='string' && Number.isSafeInteger(row.read)){
            timeout.refresh();
            progress(row);
          }
        } catch { /* Only structured progress goes to the browser. */ }
      });
    }
    let out='';
    try{
      for await(const chunk of proc.stdout){out+=chunk;if(out.length>1000000)throw bad();}
      if((await done)[0]!==0)throw Object.assign(bad(),{publicError:stalled?'workbook_stalled':'workbook_unreadable'});
      try{return JSON.parse(out);}catch{throw bad();}
    }finally{clearTimeout(timeout);proc.kill();await done;}
  }
  async function storedFile(req){
    const fmt=extname(req.file?.originalname??'').slice(1).toLowerCase();
    if(!['xls','xlsx','csv'].includes(fmt)||!req.file?.size){
      if(req.file?.path)await rm(req.file.path,{force:true});
      throw bad();
    }
    const dir=await mkdtemp(join(tmpdir(),'matdaan-'));
    const path=join(dir,'upload');
    try{await rename(req.file.path,path);}
    catch(error){await rm(req.file.path,{force:true});await rm(dir,{recursive:true,force:true});throw error;}
    return {dir,path,fmt};
  }
  // The service has one parser slot and one temporary replacement preview.
  let replacement;
  function discard(job){
    clearTimeout(job.timer);
    if(replacement===job)replacement=null;
    return rm(job.dir,{recursive:true,force:true});
  }
  function expire(job){
    job.timer=setTimeout(()=>discard(job).catch(()=>{}),30*60*1000);
    job.timer.unref();
  }
  function current(req){
    return replacement?.owner===String(req.account._id) && replacement.target===req.params.target
      ? replacement : null;
  }
  const route='/replacement/:target';
  router.get(route,(req,res)=>{
    const job=current(req);
    return job?res.json(job.status):res.status(404).json({error:'preview_missing'});
  });
  router.post(route,(req,res,next)=>{
    if(!id.safeParse(req.params.target).success)return res.sendStatus(400);
    if(busy)return res.status(429).json({error:'worker_busy'});
    busy=true;
    workbookUpload.single('file')(req,res,err=>{
      if(err){busy=false;return res.status(400).json({error:'invalid_upload'});}
      next();
    });
  },async(req,res)=>{
    let stored,job;
    try{
      stored=await storedFile(req);
      if(replacement)await discard(replacement);
      job={owner:String(req.account._id),target:req.params.target,dir:stored.dir,
        status:{id:token(),filename:req.file.originalname.slice(0,200),phase:'reading',started:Date.now()}};
      replacement=job;
      res.status(202).json(job.status);
      const summary=await inspectFile(stored.path,stored.fmt,'partition',row=>Object.assign(job.status,row));
      await rm(stored.path,{force:true});
      job.summary=summary;
      Object.assign(job.status,{phase:'ready',rows:summary.rows,parts:summary.parts.length,
        excluded:summary.excluded,examples:summary.example_rows,issues:summary.issues});
    }catch(error){
      if(!job)throw error;
      Object.assign(job.status,{phase:'failed',error:error.publicError||'workbook_unreadable'});
      await rm(job.dir,{recursive:true,force:true});
    }finally{
      busy=false;
      if(job)expire(job);
      else if(stored)await rm(stored.dir,{recursive:true,force:true});
    }
  });
  router.post(route+'/confirm',async(req,res)=>{
    const job=current(req);
    if(!job || req.body.id!==job.status.id)return res.status(410).json({error:'preview_missing'});
    if(['writing','done'].includes(job.status.phase))return res.json(job.status);
    if(busy)return res.status(429).json({error:'worker_busy'});
    if(job.status.phase!=='ready' || req.body.replace!==true ||
        (job.summary.excluded && req.body.accepted_exclusions!==job.summary.excluded))throw bad();
    busy=true;
    clearTimeout(job.timer);
    Object.assign(job.status,{phase:'writing',completed:0,voters:0});
    res.status(202).json(job.status);
    try{
      const assembly=await Assembly.findOne({_id:job.target,is_active:true});
      if(!assembly)throw bad();
      const result=await writeWorkbook(req,assembly,job.dir,job.summary,true,step=>Object.assign(job.status,step));
      Object.assign(job.status,{phase:'done',voters:result.voters});
    }catch(error){
      const quota = error.code===8000 && /quota|space/i.test(error.message||'');
      Object.assign(job.status,{phase:'failed',error:quota?'database_capacity':'database_write_failed'});
    }finally{
      busy=false;
      expire(job);
      await rm(job.dir,{recursive:true,force:true});
    }
  });
  router.post('/inspect',(req,res,next)=>{
    if(busy)return res.status(429).json({error:'worker_busy'});
    busy=true;
    workbookUpload.single('file')(req,res,err=>{if(err){busy=false;res.status(400).json({error:'invalid_upload'});}else next();});
  },async(req,res)=>{
    let dir;
    try{
      const stored=await storedFile(req);dir=stored.dir;
      const summary=await inspectFile(stored.path,stored.fmt);
      const name=String(summary.constituency||'').trim();
      const existing=name?await Assembly.findOne({is_active:true,$or:[{name_en:sameName(name)},{name_hi:sameName(name)}]}).lean():null;
      res.json({...summary,existing_id:existing?._id??null,existing_name:existing?(existing.name_hi||existing.name_en):''});
    }finally{busy=false;if(dir)await rm(dir,{recursive:true,force:true});}
  });
  router.post('/workbook',(req,res,next)=>{
    if(busy)return res.status(429).json({error:'worker_busy'});
    busy=true;
    workbookUpload.single('file')(req,res,err=>{if(err){busy=false;res.status(400).json({error:'invalid_upload'});}else next();});
  },async(req,res)=>{
    let dir;
    try{
      const stored=await storedFile(req);dir=stored.dir;
      const requested=String(req.body?.constituency_id??'');
      const constituencyId=/^[a-f0-9]{24}$/.test(requested)?requested:undefined;
      if(req.body?.replace_roll==='1' && !constituencyId)throw bad();
      const cityId=/^[a-f0-9]{24}$/.test(String(req.body?.city_id??''))?req.body.city_id:undefined;
      let assembly=null;
      const summary=await inspectFile(stored.path,stored.fmt,'partition');
      if(summary.excluded && req.body?.accepted_exclusions!==String(summary.excluded)){
        return res.status(422).json({error:'review_excluded_rows',excluded:summary.excluded,issues:summary.issues,example_rows:summary.example_rows});
      }
      const name=String(req.body?.constituency_name||summary.constituency||'').trim();
      if(!assembly){
        if(!constituencyId && !name && !cityId)throw bad();
        assembly=await mongoose.connection.transaction(session=>ensureAssembly(session,{constituencyId,cityId,name,nameEn:req.body?.name_en,nameHi:req.body?.name_hi,acNumber:req.body?.ac_number,summary}));
      }
      try{
        const result=await writeWorkbook(req,assembly,dir,summary,req.body?.replace_roll==='1');
        res.status(201).json(result);
      }catch(error){
        if(assembly && !res.headersSent)return res.status(422).json({error:'voters_not_imported',constituency_id:assembly._id,name_hi:assembly.name_hi,name_en:assembly.name_en});
        throw error;
      }
    }finally{busy=false;if(dir)await rm(dir,{recursive:true,force:true});}
  });
  async function writeWorkbook(req,assembly,dir,summary,replace,progress){
    let voters=0;
    let completed=0;
    for(const group of summary.parts){
      const partNo=group.part_no;
      const station={
        polling_station_name:group.name||group.workbook_summary?.station||(summary.parts.length===1 && summary.polling_station_name)||('Part '+partNo),
        polling_station_address:group.address||(summary.parts.length===1 && summary.polling_station_address)||''
      };
      const source=join(dir,'part-'+group.source_part+'.jsonl');
      progress?.({part:partNo,completed,voters});
      voters+=await stagePart(req,assembly,partNo,source,group,station);
      progress?.({part:partNo,completed:++completed,voters});
    }
    if(replace && summary.parts.length)await purgeReplaced(assembly._id,summary.parts.map(item=>item.part_no));
    return {constituency_id:assembly._id,name_en:assembly.name_en,name_hi:assembly.name_hi,parts:summary.parts.length,voters};
  }
  async function ensureAssembly(session,{constituencyId,cityId,name,nameEn,nameHi,acNumber,summary}){
    if(constituencyId){
      const chosen=await Assembly.findById(constituencyId).session(session);
      if(!chosen)throw bad();
      if(!chosen.is_active)await Assembly.updateOne({_id:chosen._id},{$set:{is_active:true}},{session});
      return chosen;
    }
    if(cityId){
      const city=await City.findOne({_id:cityId,is_active:true}).session(session);
      if(!city)throw bad();
      const en=String(nameEn||name||'').trim();
      const hi=String(nameHi||name||en).trim();
      if(!en&&!hi)throw bad();
      const matches=await Assembly.find({city_id:cityId,$or:[{name_en:sameName(en)},{name_hi:sameName(hi)}]}).session(session);
      if(matches.length){
        const chosen=matches.find(item=>item.is_active)||matches[0];
        if(!chosen.is_active)await Assembly.updateOne({_id:chosen._id},{$set:{is_active:true}},{session});
        return chosen;
      }
      const year=Number(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kolkata',year:'numeric'}).format(new Date()));
      let ac=Number(acNumber||summary.ac_number)||0;
      if(!ac){const latest=await Assembly.find({state_id:city.state_id}).sort({ac_number:-1}).limit(1).session(session);ac=(latest[0]?.ac_number||0)+1;}
      while(await Assembly.exists({state_id:city.state_id,ac_number:ac,revision_year:year}).session(session))ac+=1;
      const [created]=await Assembly.create([{name_en:en,name_hi:hi,state_id:city.state_id,city_id:city._id,ac_number:ac,revision_year:year,lok_sabha:summary.lok_sabha||undefined}],{session});
      return created;
    }
    const label=name.trim();
    if(!label)throw bad();
    const matches=await Assembly.find({$or:[{name_en:sameName(label)},{name_hi:sameName(label)}]}).session(session);
    if(matches.length){
      const chosen=matches.find(item=>item.is_active)||matches[0];
      if(!chosen.is_active)await Assembly.updateOne({_id:chosen._id},{$set:{is_active:true}},{session});
      return chosen;
    }
    const stateName=String(summary.state||'General').trim()||'General';
    const state=await namedPlace(session,State,{name_en:stateName,name_hi:stateName,code:(stateName.normalize('NFKD').replace(/[^A-Za-z0-9]/g,'').toUpperCase().slice(0,8)||'ST')+String(Date.now()).slice(-4)});
    const district=String(summary.district||'General').trim()||'General';
    const city=await namedPlace(session,City,{name_en:district,name_hi:district,state_id:state._id},state._id);
    const year=Number(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kolkata',year:'numeric'}).format(new Date()));
    let ac=Number(summary.ac_number)||0;
    if(!ac){const latest=await Assembly.find({state_id:state._id}).sort({ac_number:-1}).limit(1).session(session);ac=(latest[0]?.ac_number||0)+1;}
    while(await Assembly.exists({state_id:state._id,ac_number:ac,revision_year:year}).session(session))ac+=1;
    const [created]=await Assembly.create([{name_en:label,name_hi:label,state_id:state._id,city_id:city._id,ac_number:ac,revision_year:year,lok_sabha:summary.lok_sabha||undefined}],{session});
    return created;
  }
  async function namedPlace(session,Model,doc,stateId){
    const filter=stateId?{state_id:stateId,$or:[{name_en:sameName(doc.name_en)},{name_hi:sameName(doc.name_hi)}]}:{$or:[{name_en:sameName(doc.name_en)},{name_hi:sameName(doc.name_hi)}]};
    const found=await Model.findOne(filter).session(session);
    if(found){if(found.is_active===false)await Model.updateOne({_id:found._id},{$set:{is_active:true}},{session});return found;}
    if(doc.code)doc.code=doc.code.slice(0,16);
    const [created]=await Model.create([doc],{session});
    return created;
  }
  async function purgeReplaced(assemblyId,partNos){
    const keep=new Set(partNos.map(Number));
    const parts=await Part.find({vidhan_sabha_id:assemblyId});
    for(const part of parts){
      if(!keep.has(part.part_no)){
        await Voter.deleteMany({part_id:part._id});
        await ImportJob.deleteMany({part_id:part._id});
        await Part.deleteOne({_id:part._id});
      }else if(part.active_import_id){
        await Voter.deleteMany({part_id:part._id,import_id:{$ne:part.active_import_id}});
        await ImportJob.deleteMany({part_id:part._id,_id:{$ne:part.active_import_id}});
      }
    }
  }
  async function stagePart(req,assembly,partNo,source,group,station){
    const scope={state_id:assembly.state_id,city_id:assembly.city_id,vidhan_sabha_id:assembly._id};
    const part=await Part.findOne({...scope,part_no:partNo}).lean();
    if(part && part.is_active===false)throw bad();
    const mode=part?'replace':'create';
    const match={vidhan_sabha_id:assembly._id,part_no:partNo,base_version:part?.data_version??0,source_digest:group.digest,mode};
    const prior=await ImportJob.findOne(match);
    if(prior?.status==='active')return prior.staged;
    let job=prior;
    if(prior?.status==='failed'){
      job=await ImportJob.findOneAndUpdate({_id:prior._id,status:'failed'},{$set:{status:'staging',staged:0,source_count:0,workbook_summary:group.workbook_summary,polling_station_name:station.polling_station_name,polling_station_address:station.polling_station_address}},{new:true});
      if(!job)throw bad();
      await Voter.deleteMany({import_id:job._id,part_id:job.part_id});
    }else if(prior?.status==='preview'){
      return activateStaged(req,prior);
    }else if(prior)throw bad();
    else job=await ImportJob.create({...match,...scope,actor_id:req.account._id,part_id:part?._id??new mongoose.Types.ObjectId(),status:'staging',workbook_summary:group.workbook_summary,polling_station_name:station.polling_station_name,polling_station_address:station.polling_station_address});
    try{
      const stream=createReadStream(source,{encoding:'utf8'});
      try{
        const lines=createInterface({input:stream,crlfDelay:Infinity});
        await stageRows(job,(async function*(){for await(const line of lines)yield JSON.parse(line);})());
      }finally{stream.destroy();}
      job.source_count=group.count;
      if(job.source_count!==job.staged)throw bad();
      if(await Voter.countDocuments({import_id:job._id,part_id:job.part_id})!==job.staged)throw bad();
      job.status='preview';await job.save();
      return activateStaged(req,job);
    }catch(error){
      await ImportJob.updateOne({_id:job._id},{$set:{status:'failed'}});
      await Voter.deleteMany({part_id:job.part_id,import_id:job._id});
      throw error;
    }
  }
  async function activateStaged(req,job){
    return mongoose.connection.transaction(async session=>{
      const current=await ImportJob.findById(job._id).session(session);
      if(!current)throw bad();
      if(current.status==='active')return current.staged;
      if(current.status!=='preview')throw bad();
      const meta={workbook_summary:current.workbook_summary??null,active_import_id:current._id,total_voters:current.staged,data_version:current.base_version+1,is_active:true,polling_station_name:current.polling_station_name,polling_station_address:current.polling_station_address};
      if(current.mode==='create'){
        const location=scopeOf(current);delete location.part_id;
        await Part.create([{...location,...meta,_id:current.part_id,part_no:current.part_no}],{session});
      }else{
        const updated=await Part.updateOne({_id:current.part_id,data_version:current.base_version},{$set:meta},{session});
        if(updated.modifiedCount!==1)throw bad();
      }
      current.status='active';await current.save({session});
      await Audit.create([{action:'import.activate',target_id:current._id,actor_id:req.account._id}],{session});
      return current.staged;
    });
  }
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
      const meta={workbook_summary:null,active_import_id:job._id,total_voters:job.staged,data_version:job.base_version+1};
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
