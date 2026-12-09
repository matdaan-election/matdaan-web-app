import mongoose from 'mongoose';
import {connect} from './connection.js';
import {bootstrap} from './bootstrap.js';
try {
  await connect();
  const created=await bootstrap(process.env.ADMIN_EMAIL,process.env.ADMIN_INITIAL_PASSWORD);
  console.log(created?'Initial administrator created':'Initial administrator already exists');
}catch{console.error('Administrator provisioning failed');process.exitCode=1;}
finally{await mongoose.disconnect();}
