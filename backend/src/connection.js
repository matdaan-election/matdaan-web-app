import mongoose from 'mongoose';
export async function connect() {
  const uri=process.env.MONGODB_URI;
  if(!uri?.startsWith('mongodb+srv://')) throw new Error('An Atlas SRV URI is required');
  await mongoose.connect(uri,{dbName:'matdaan',tls:true,autoIndex:false,autoCreate:false,maxPoolSize:10,serverSelectionTimeoutMS:8000});
}
