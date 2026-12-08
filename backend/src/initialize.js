import mongoose from 'mongoose';
import {connect} from './connection.js';
import './models.js';
try {
  await connect();
  for(const model of Object.values(mongoose.models)) await model.createIndexes();
  console.log('Indexes verified');
} catch {console.error('Index initialization failed'); process.exitCode=1;}
finally {await mongoose.disconnect();}
