import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import {z} from 'zod';
import {connect} from './connection.js';
import {Admin} from './models.js';
try {
  const email=z.email().max(254).parse(process.env.ADMIN_EMAIL).toLowerCase();
  const password=z.string().min(16).parse(process.env.ADMIN_INITIAL_PASSWORD);
  if(Buffer.byteLength(password)>72)throw new Error();
  await connect();
  const result=await Admin.updateOne({_id:new mongoose.Types.ObjectId('000000000000000000000001')},{$setOnInsert:{email,password_hash:await bcrypt.hash(password,12),role:'owner',is_enabled:true,session_version:1}},{upsert:true,runValidators:true});
  console.log(result.upsertedCount?'Initial administrator created':'Initial administrator already exists');
}catch{console.error('Administrator provisioning failed');process.exitCode=1;}
finally{await mongoose.disconnect();}
