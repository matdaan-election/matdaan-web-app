import mongoose from 'mongoose';
import {connect} from './connection.js';
import './models.js';
function normalizeNumbers(field){
  const types = [field.bsonType].flat();
  if(types.includes('number'))field.bsonType=types.flatMap(type=>type==='number'?['int','long','double','decimal']:type);
  for(const child of Object.values(field.properties??{}))normalizeNumbers(child);
}
try{
  await connect();
  for(const model of Object.values(mongoose.models)){
    const schema=model.schema.toJSONSchema({useBsonType:true});
    // Mongoose stores numeric values as the narrowest compatible BSON type.
    normalizeNumbers(schema);
    await mongoose.connection.db.command({collMod:model.collection.collectionName,validator:{$jsonSchema:schema},validationLevel:'strict',validationAction:'error'});
  }
  console.log('Collection validators applied');
}catch{console.error('Validation setup requires a dedicated migration credential with collMod on matdaan');process.exitCode=1;}
finally{await mongoose.disconnect();}
