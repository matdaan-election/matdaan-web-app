import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import {z} from 'zod';
import {Admin} from './models.js';
export async function bootstrap(emailInput,password){
  const email=z.email().max(254).parse(emailInput).toLowerCase();
  if(typeof password!=='string' || password.length<16 || Buffer.byteLength(password)>72)throw new Error('Invalid bootstrap settings');
  const result=await Admin.updateOne({_id:new mongoose.Types.ObjectId('000000000000000000000001')},{$setOnInsert:{email,password_hash:await bcrypt.hash(password,12),role:'owner',is_enabled:true,session_version:1}},{upsert:true,runValidators:true,timestamps:false});
  return result.upsertedCount===1;
}
