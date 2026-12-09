// Run only via a protected operator process with database access.
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import {connect} from './connection.js';
import {Admin,Audit} from './models.js';
try{
  const password=process.env.ADMIN_INITIAL_PASSWORD;
  if(!password || password.length<16 || Buffer.byteLength(password)>72)throw Error();
  await connect();
  const hash=await bcrypt.hash(password,12);
  await mongoose.connection.transaction(async session=>{
    const admin=await Admin.findOneAndUpdate({_id:'000000000000000000000001',role:'owner',email:process.env.ADMIN_EMAIL?.trim().toLowerCase()},{$set:{password_hash:hash},$inc:{session_version:1}},{session});
    if(!admin)throw Error();
    await Audit.create([{action:'admin.recovered',actor_id:admin._id}],{session});
  });
  console.log('Owner password updated and sessions revoked');
}catch{console.error('Owner recovery failed');process.exitCode=1;}
finally{await mongoose.disconnect();}
