import mongoose from 'mongoose';
import {connect} from './connection.js';
import './models.js';
try{
  await connect();
  for(const model of Object.values(mongoose.models)){
    const schema=model.schema.toJSONSchema({useBsonType:true});
    // Mongoose stores numeric values as the narrowest compatible BSON type.
    for(const field of Object.values(schema.properties)){
      if(field.bsonType==='number')field.bsonType=['int','long','double','decimal'];
    }
    await mongoose.connection.db.command({collMod:model.collection.collectionName,validator:{$jsonSchema:schema},validationLevel:'strict',validationAction:'error'});
  }
  console.log('Collection validators applied');
}catch{console.error('Validation setup requires a dedicated migration credential with collMod on matdaan');process.exitCode=1;}
finally{await mongoose.disconnect();}
