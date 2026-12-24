import mongoose from 'mongoose';
import {connect} from './connection.js';
import {Client} from './models.js';
import {clientCredentials,keyPattern} from './credentials.js';
try {
  await connect();
  for(const model of Object.values(mongoose.models)) await model.createIndexes();
  const existing = await Client.find({}, 'subscription_key access_token').lean();
  const pending = existing.filter(row => !keyPattern.test(row.subscription_key) || !row.access_token);
  if(existing.length > 10000 && pending.length)throw new Error('Four-digit key capacity exceeded');
  const used = new Set(existing.map(row => row.subscription_key));
  for(const row of pending){
    for(;;){
      const keys = clientCredentials(used);
      used.add(keys.subscription_key);
      try {
        await Client.updateOne({_id:row._id,subscription_key:row.subscription_key},
          {$set:keys,$inc:{session_version:1}});
        break;
      } catch(error) {
        if(error.code !== 11000)throw error;
      }
    }
  }
  console.log('Indexes and client credentials verified');
} catch (err) {console.error(JSON.stringify({event:'database_initialization_failed',type:err.name,code:Number.isInteger(err.code)?err.code:undefined})); process.exitCode=1;}
finally {await mongoose.disconnect();}
