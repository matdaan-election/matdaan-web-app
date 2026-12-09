import sharp from 'sharp';
import {z} from 'zod';
import mongoose from 'mongoose';
import {Client,Asset,Audit} from './models.js';
const upload=z.strictObject({client_id:z.string().regex(/^[a-f0-9]{24}$/),kind:z.enum(['logo','banner']),image:z.base64().max(1400000)});
export async function saveImage(req,res){
  const {client_id,kind,image}=upload.parse(req.body);
  const source=Buffer.from(image,'base64');
  const raster=sharp(source,{limitInputPixels:8000000,failOn:'warning'});
  let bytes;
  try{
    const meta=await raster.metadata();
    if(!['png','jpeg','webp'].includes(meta.format) || (meta.pages??1)>1)throw Error();
    bytes=await raster.rotate().resize({width:kind==='logo'?384:1200,height:kind==='logo'?384:500,fit:'inside',withoutEnlargement:true}).webp({quality:80}).toBuffer();
  }catch{return res.status(422).json({error:'invalid_image'});}
  await mongoose.connection.transaction(async session=>{
    const path='/api/v1/client/media/'+kind;
    const set={[kind==='logo'?'logo_url':'adv_banner_url']:path};
    if(kind==='banner')set.adv_banner_enabled=true;
    const found=await Client.updateOne({_id:client_id},{$set:set},{session});
    if(!found.matchedCount)throw Object.assign(new Error(),{status:422});
    await Asset.updateOne({client_id,kind},{$set:{bytes}},{session,upsert:true,runValidators:true});
    await Audit.create([{action:'client.media.'+kind,actor_id:req.account._id,target_id:client_id}],{session});
  });
  res.json({updated:true});
}
export async function clientImage(req,res){
  const kind=z.enum(['logo','banner']).parse(req.params.kind);
  if(kind==='banner'&&!req.account.adv_banner_enabled)return res.sendStatus(404);
  const asset=await Asset.findOne({client_id:req.account._id,kind}).select('bytes');
  if(!asset)return res.sendStatus(404);
  res.type('image/webp').send(asset.bytes);
}
