import mongoose from 'mongoose';
import {connect} from './connection.js';
import './models.js';
try {
  await connect();
  for(const model of Object.values(mongoose.models)) await model.createIndexes();
  console.log('Indexes verified');
} catch (err) {console.error(JSON.stringify({event:'database_initialization_failed',type:err.name,code:Number.isInteger(err.code)?err.code:undefined})); process.exitCode=1;}
finally {await mongoose.disconnect();}
