import {gzip,createGzip} from 'node:zlib';
import {pipeline} from 'node:stream/promises';
import {promisify} from 'node:util';
import {assignedDirectory,directorySearch,directoryFilters} from './directory-search.js';
import {createHmac} from 'node:crypto';
import {assignedFields} from './survey-fields.js';
import {surveyRoutes} from './surveys.js';
import express from 'express';
import {redeemSlip} from './slips.js';
import {fileURLToPath} from 'node:url';
import {clientImage} from './media.js';
import {management} from './management.js';
import mongoose from 'mongoose';
import helmet from 'helmet';
import {rateLimit} from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import {z} from 'zod';
import {Admin,Client,AdminSession,ClientSession,Audit,ImportJob,Part,State,City,Assembly,Voter} from './models.js';
import {active,digest,token,partFilter} from './security.js';
const gzipPage = promisify(gzip);
const roles={
  admin:{owner:Admin,sessions:AdminSession},client:{owner:Client,sessions:ClientSession}
};
const loginAdmin=z.strictObject({email:z.email().max(254),password:z.string().min(1).max(72)});
const loginClient=z.strictObject({key:z.string().regex(/^[0-9]{4}$/)});
const denial=res=>res.status(401).json({error:'access_denied'});
export function buildApp({adminOrigin,clientOrigin}){
  const localDev=/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(clientOrigin);
  const cookieName=kind=>(localDev?'matdaan-':'__Host-matdaan-')+kind;
  const cookieOptions={httpOnly:true,secure:!localDev,sameSite:'strict',path:'/'};
  function readCookie(req,kind){
    const prefix=cookieName(kind)+'=';
    const value=req.headers.cookie?.split(/;\s*/).find(c=>c.startsWith(prefix))?.slice(prefix.length);
    return /^[\w-]{43}$/.test(value??'')?value:null;
  }
  async function identity(req,kind){
    const raw=readCookie(req,kind);
    if(!raw)return null;
    const {owner,sessions}=roles[kind];
    const session=await sessions.findOne({token_hash:digest(raw),expires_at:{$gt:new Date()}}).lean();
    if(!session)return null;
    const account=await owner.findById(session.owner_id).select('-password_hash -subscription_key_hash -access_token').lean();
    return active(account,session)?account:null;
  }
  const app=express();
  const origins={admin:adminOrigin,client:clientOrigin};
  if(process.env.RENDER==='true') app.set('trust proxy',1);
  app.disable('x-powered-by');
  app.use(helmet({referrerPolicy:{policy:'no-referrer'}}));
  app.use((req,res,next)=>{res.set('Cache-Control','no-store');next();});
  for(const [route,file] of [['/','client/index.html'],['/admin','admin/index.html'],['/admin/manage.js','admin/manage.js'],['/admin/clients.js','admin/clients.js'],['/admin/constituency.js','admin/data.js'],['/assets/access.js','access.js'],['/assets/matdaan.css','matdaan.css'],['/client/app.js','client/app.js'],['/client/workspace.js','client/workspace.js'],['/client/survey.js','client/survey.js'],['/client/search-worker.js','client/search-worker.js'],['/client/workspace.css','client/workspace.css'],['/sw.js','sw.js'],['/manifest.webmanifest','manifest.webmanifest']]){
    app.get(route,(_req,res)=>res.sendFile(fileURLToPath(new URL('../web/'+file,import.meta.url))));
  }
  for (const asset of ['css/fontawesome.min.css','css/solid.min.css','webfonts/fa-solid-900.woff2','css/regular.min.css','webfonts/fa-regular-400.woff2']) {
    const file = fileURLToPath(new URL('../node_modules/@fortawesome/fontawesome-free/'+asset,import.meta.url));
    app.get('/assets/fa/'+asset, (_req,res)=>res.sendFile(file));
  }
  app.get('/downloads/Matdaan.apk',(_req,res)=>{
    res.type('application/vnd.android.package-archive').download(fileURLToPath(new URL('../web/downloads/Matdaan.apk',import.meta.url)),'Matdaan.apk');
  });
  app.get('/health/live',(_req,res)=>res.json({live:true}));
  app.get('/health/ready',async(_req,res)=>{
    if(mongoose.connection.readyState!==1)return res.status(503).json({ready:false});
    await mongoose.connection.db.command({ping:1},{timeoutMS:2000});
    res.json({ready:true});
  });
  const fallbackHash=bcrypt.hashSync(token(),12);
  for(const [kind,{owner,sessions}] of Object.entries(roles)){
    const router=express.Router();
    app.use('/api/v1/'+kind,router);
    router.use((req,res,next)=>{
      const origin=req.get('origin');
      if(origin && origin!==origins[kind])return res.sendStatus(403);
      if(origin)res.vary('Origin').set({'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Credentials':'true'});
      if(req.method==='OPTIONS')return res.set({'Access-Control-Allow-Methods':'GET,POST','Access-Control-Allow-Headers':'Content-Type'}).sendStatus(204);
      if(req.method!=='GET' && (origin!==origins[kind] || !(req.is('application/json') || (kind==='admin' && req.path.startsWith('/imports') && req.is('multipart/form-data')))))return res.sendStatus(403);
      next();
    });
    router.use((req,res,next)=>{
      if(kind==='admin' && req.path==='/media')return next();
      express.json({limit:'16kb'})(req,res,next);
    });
    router.post('/auth/login',rateLimit({windowMs:900000,limit:20,standardHeaders:'draft-8',legacyHeaders:false}),async(req,res)=>{
      let account;
      if(kind==='admin'){
        const {email,password}=loginAdmin.parse(req.body);
        account=await owner.findOne({email:email.trim().toLowerCase()});
        const ok=await bcrypt.compare(password,account?.password_hash??fallbackHash);
        if(!ok || !account?.is_enabled){await Audit.create({action:'admin.login.denied'});return denial(res);}
      }else{
        const {key}=loginClient.parse(req.body);
        account=await owner.findOne({subscription_key_hash:digest(key),is_enabled:true,expires_at:{$gt:new Date()}});
        if(!account)return denial(res);

      }
      const raw=token();
      const expiry=new Date(Math.min(Date.now()+8*3600000,account.expires_at?.getTime()??Infinity));
      if(kind==='admin')await Audit.create({actor_id:account._id,action:'admin.login'});
      await sessions.create({owner_id:account._id,token_hash:digest(raw),version:account.session_version,expires_at:expiry});
      res.cookie(cookieName(kind),raw,{...cookieOptions,expires:expiry}).json({authenticated:true});
    });
    router.use(async(req,res,next)=>{
      req.account=await identity(req,kind);
      if(!req.account)return denial(res);
      next();
    });
    router.get('/session',(_req,res)=>res.json({authenticated:true}));
    router.post('/auth/logout',async(req,res)=>{
      await sessions.deleteOne({token_hash:digest(readCookie(req,kind))});
      if(kind==='client')res.clearCookie(cookieName('device'),cookieOptions);
      res.clearCookie(cookieName(kind),cookieOptions).sendStatus(204);
    });
    if(kind==='client'){
      router.get('/session/events',async(req,res)=>{
        res.type('text/event-stream').set('X-Accel-Buffering','no').flushHeaders();
        let stopped=false,timer;
        res.on('close',()=>{stopped=true;clearTimeout(timer);});
        const poll=async()=>{
          try{
            const account=await identity(req,kind);
            if(stopped)return;
            if(!account){res.end('event: revoked\ndata: {}\n\n');return;}
            res.write(': active\n\n');
            timer=setTimeout(poll,3000);
          }catch{res.end();}
        };
        await poll();
      });
      router.post('/voter-lookup',rateLimit({limit:12,windowMs:60000,keyGenerator:req=>String(req.account._id)}),redeemSlip);
      router.use(surveyRoutes());
      router.get('/media/:kind',clientImage);
      router.get('/config',(req,res)=>{
        const {client_name,helpline,logo_url,campaign_title,slogan,adv_banner_enabled,adv_banner_url,adv_banner_caption}=req.account;
        res.json({assisted_lookup:process.env.ASSISTED_LOOKUP_ENABLED==='true',client_name,helpline,logo_url,campaign_title,slogan,adv_banner_enabled,adv_banner_url,adv_banner_caption});
      });
      router.get('/directory/meta',async(req,res)=>{
        const parts=await Part.find(partFilter(req.account)).select('part_no polling_station_name polling_station_address total_voters data_version active_import_id workbook_summary').sort({part_no:1}).limit(2000).lean();
        const assembly=await Assembly.findById(req.account.vidhan_sabha_id).select('name_en name_hi ac_number').lean();
        let cache;
        if (req.query.cache === 'sealed-v1') {
          // Every assignment and active import participates, even for equal-sized rolls.
          const revision = digest(JSON.stringify([req.account.vidhan_sabha_id, parts.map(p =>
            [p._id, p.part_no, p.active_import_id, p.data_version, p.total_voters])]));
          const id = req.account._id;
          let owner = await Client.findById(id).select('+directory_cache_secret').lean();
          if (!owner?.directory_cache_secret) {
            await Client.updateOne({_id:id, directory_cache_secret:{$exists:false}}, {$set:{directory_cache_secret:token()}});
            owner = await Client.findById(id).select('+directory_cache_secret').lean();
          }
          const key = createHmac('sha256', owner.directory_cache_secret).update('directory-v1/' + id + '/' + revision).digest('base64');
          cache = {revision, key};
        }
        res.json({
          cache,client_id:req.account._id,survey_enabled:req.account.survey_enabled === true,survey_fields:assignedFields(req.account),client_name:req.account.client_name,campaign_title:req.account.campaign_title||'',slogan:req.account.slogan||'',helpline:req.account.helpline||'',adv_banner_caption:req.account.adv_banner_caption||'',
          expires_at:req.account.expires_at,banner:Boolean(req.account.adv_banner_enabled),banner_version:req.account.updated_at,
          constituency:assembly?.name_hi||assembly?.name_en||'',constituency_en:assembly?.name_en||'',ac_number:assembly?.ac_number??null,
          version:parts.reduce((sum,part)=>sum+(part.data_version||0)*100000+(part.total_voters||0),0),
          voters:parts.reduce((sum,part)=>sum+(part.total_voters||0),0),
          parts:parts.map(part=>({workbook_summary:part.workbook_summary && Object.fromEntries(Object.entries(part.workbook_summary).filter(([,value])=>typeof value==='number')),part_no:part.part_no,polling_station_name:part.polling_station_name||'',polling_station_address:part.polling_station_address||'',total_voters:part.total_voters||0}))
        });
      });
      router.post('/directory/filters',directoryFilters);
      router.post('/directory/search',directorySearch);
      router.get('/directory',async(req,res)=>{
        const {after,limit}=z.strictObject({limit:z.coerce.number().int().min(1).max(20000).default(500),after:z.string().regex(/^[a-f0-9]{24}$/).optional()}).parse(req.query);
        const {byId:partById,filter}=await assignedDirectory(partFilter(req.account));
        if(!filter.$or.length)return res.json({items:[],next:null});
        if(after)filter._id={$gt:new mongoose.Types.ObjectId(after)};
        const query=Voter.find(filter).sort({_id:1}).limit(limit+1).maxTimeMS(8000).select('sr_no epic_no name_hi name_en relation_type relation_name_hi relation_name_en house_no age age_group gender section address ward prabhag gat village colony page_no part_id').lean();
        function directoryRow(row){
          const part=partById.get(String(row.part_id));
          return {id:row._id,sr_no:row.sr_no,epic_no:row.epic_no||'',name_hi:row.name_hi||'',name_en:row.name_en||'',relation_type:row.relation_type||'',relation_name_hi:row.relation_name_hi||'',relation_name_en:row.relation_name_en||'',house_no:row.house_no||'',age:row.age??null,age_group:row.age_group||'',gender:row.gender||'',section:row.section||'',address:row.address||'',ward:row.ward||'',prabhag:row.prabhag||'',gat:row.gat||'',village:row.village||'',colony:row.colony||'',page_no:row.page_no??null,part_no:part?.part_no??null,polling_station_name:part?.polling_station_name||'',polling_station_address:part?.polling_station_address||''};
        }
        if(limit>2000){
          // Serialize one small block at a time even when several phones sync together.
          const cursor=query.cursor({batchSize:500});
          async function* chunks(){
            let block='{"items":[', count=0, lastId=null, next=null;
            try {
              for await(const row of cursor){
                if(count===limit){next=lastId;break;}
                block+=(count?',':'')+JSON.stringify(directoryRow(row));
                lastId=row._id;
                count++;
                if(count%128===0){yield block;block='';}
              }
              yield block+'],"next":'+JSON.stringify(next)+'}';
            } finally {await cursor.close();}
          }
          res.vary('Accept-Encoding').type('application/json');
          if(req.acceptsEncodings('gzip','identity')==='gzip'){
            res.set('Content-Encoding','gzip');
            return pipeline(chunks(),createGzip({level:1}),res);
          }
          return pipeline(chunks(),res);
        }
        const rows=await query;
        const items=rows.slice(0,limit).map(directoryRow);
        const page={items,next:rows.length>limit?rows[limit-1]._id:null};
        res.vary('Accept-Encoding');
        if(items.length<32 || req.acceptsEncodings('gzip','identity')!=='gzip')return res.json(page);
        const compressed=await gzipPage(JSON.stringify(page),{level:1});
        res.set('Content-Encoding','gzip').type('application/json').send(compressed);
      });
      router.get('/parts',async(req,res)=>{
        const {after}=z.strictObject({after:z.string().regex(/^[a-f0-9]{24}$/).optional()}).parse(req.query);
        const filter=partFilter(req.account);
        if(after)filter._id={...filter._id,$gt:new mongoose.Types.ObjectId(after)};
        const rows=await Part.find(filter).select('part_no polling_station_name polling_station_address').sort({_id:1}).limit(51).maxTimeMS(3000).lean();
        res.json({items:rows.slice(0,50),next:rows.length>50?rows[49]._id:null});
      });
    }else{
      router.use(management(clientOrigin));
      router.get('/analytics',async(req,res)=>{
        const objectId=z.string().regex(/^[a-f0-9]{24}$/).transform(v=>new mongoose.Types.ObjectId(v));
        const input=z.strictObject({state_id:objectId.optional(),city_id:objectId.optional(),vidhan_sabha_id:objectId.optional()}).parse(req.query);
        const {state_id,city_id,vidhan_sabha_id}=input;
        const stateFilter=state_id?{_id:state_id}:{};
        const cityFilter={...(state_id?{state_id}:{}),...(city_id?{_id:city_id}:{})};
        const assemblyFilter={...(state_id?{state_id}:{}),...(city_id?{city_id}:{}),...(vidhan_sabha_id?{_id:vidhan_sabha_id}:{})};
        const now=new Date();
        const counters={
          states:State.countDocuments(stateFilter),cities:City.countDocuments(cityFilter),constituencies:Assembly.countDocuments(assemblyFilter),
          parts:Part.countDocuments(input),clients:Client.countDocuments(input),
          active:Client.countDocuments({...input,is_enabled:true,expires_at:{$gt:now}}),
          disabled:Client.countDocuments({...input,is_enabled:false}),expired:Client.countDocuments({...input,expires_at:{$lte:now}}),
          pending_imports:ImportJob.countDocuments({...input,status:{$in:['preview','staging']}}),
          failed_imports:ImportJob.countDocuments({...input,status:'failed'})
        };
        const counts=await Promise.all(Object.entries(counters).map(async([name,query])=>[name,await query.maxTimeMS(3000)]));
        const totals=await Part.aggregate([{$match:input},{$group:{_id:null,total:{$sum:'$total_voters'}}}]).option({maxTimeMS:3000});
        res.json({...Object.fromEntries(counts),imported_records:totals[0]?.total??0});
      });
    }
  }
  app.use((_req,res)=>res.status(404).json({error:'not_found'}));
  app.use((err,_req,res,next)=>{
    if(res.headersSent || res.destroyed)return next(err);
    const invalid=err instanceof z.ZodError || err.type==='entity.parse.failed';
    if(err.publicError==='key_pool_full')return res.status(409).json({error:'key_pool_full'});
    if(err.code===11000)return res.status(409).json({error:'duplicate'});
    if(err.status===422)return res.status(422).json({error:err.publicError||'invalid_reference_or_value'});
    res.status(invalid?400:err.type==='entity.too.large'?413:503).json({error:invalid?'invalid_request':'request_unavailable'});
  });
  return app;
}
