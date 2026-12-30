import {surveyFields} from './survey-fields.js';
import mongoose from 'mongoose';
const {Schema} = mongoose;
const id = Schema.Types.ObjectId;
const required = type => ({type, required:true});
const ref = name => ({type:id, ref:name, required:true});
function collection(name, fields, indexes = []) {
  const schema = new Schema(fields, {collection:name, strict:'throw', timestamps:{createdAt:'created_at',updatedAt:'updated_at'}});
  for (const [keys, options] of indexes) schema.index(keys, options);
  return mongoose.model(name, schema);
}
const unique = {unique:true};
const names = {name_hi:required(String), name_en:required(String), is_active:{type:Boolean,default:true}};
export const State = collection('states',{...names,code:required(String)},[[{code:1},unique]]);
const state = {state_id:ref('states')};
export const City = collection('cities',{...names,...state},[[{state_id:1,name_en:1},unique],[{state_id:1,name_hi:1},unique]]);
const city = {...state,city_id:ref('cities')};
const workbookReceipt = new Schema({
  file_digest: required(String), roll_version: required(String), rows: required(Number),
  parts: required(Number), excluded: required(Number)
}, {_id:false});
export const Assembly = collection('vidhan_sabhas',{...names,...city,workbook_receipt:workbookReceipt,ac_number:required(Number),revision_year:required(Number),lok_sabha:String},[[{state_id:1,ac_number:1,revision_year:1},unique]]);
const scope = {...city,vidhan_sabha_id:ref('vidhan_sabhas')};
const workbookSummary = new Schema({
  source_file:String, station:String, registered:Number, male:Number, female:Number, other:Number,
  age_18_25:Number, age_26_40:Number, age_41_60:Number, age_61_plus:Number, families:Number
}, {_id:false});
export const Part = collection('parts',{...scope,workbook_summary:workbookSummary,part_no:required(Number), polling_station_name:String,polling_station_address:String,total_voters:{type:Number,default:0},data_version:{type:Number,default:0},active_import_id:id,is_active:{type:Boolean,default:true}},[[{vidhan_sabha_id:1,part_no:1},unique]]);
export const Voter = collection('voters',{...scope,search_words:{type:[String],default:undefined},part_id:ref('parts'),import_id:ref('import_jobs'),sr_no:required(Number),epic_no:String,name_hi:String,name_en:String,name_hi_normalized:String,name_en_normalized:String,relation_type:String,relation_name_hi:String,relation_name_en:String,relation_name_hi_normalized:String,relation_name_en_normalized:String,house_no:String,house_no_normalized:String,age:Number,age_group:String,gender:String,section:String,address:String,ward:String,prabhag:String,gat:String,village:String,colony:String,page_no:Number,photo_status:String},[[{import_id:1,_id:1,part_id:1},{}],[{vidhan_sabha_id:1,search_words:1},{}],[{vidhan_sabha_id:1,sr_no:1,_id:1},{}],[{part_id:1,import_id:1,sr_no:1},unique],[{part_id:1,import_id:1,epic_no:1},{unique:true,partialFilterExpression:{epic_no:{$type:'string'}}}]]);
export const Client = collection('clients',{...scope,directory_cache_secret:{type:String,select:false},survey_enabled:{type:Boolean,default:false},survey_fields:{type:[String],default:undefined},subscription_key:required(String),subscription_key_hash:required(String),subscription_key_prefix:required(String),access_token:String,password_hash:String,is_enabled:{type:Boolean,default:false},expires_at:required(Date),part_access_mode:{type:String,enum:['assigned','all'],default:'assigned'},assigned_part_ids:[id],client_name:required(String),phone:String,notes:String,campaign_title:String,slogan:String,helpline:String,slip_footer:String,logo_url:String,adv_banner_enabled:Boolean,adv_banner_url:String,adv_banner_link:String,adv_banner_caption:String,session_version:{type:Number,default:1}},[[{subscription_key_hash:1},unique],[{subscription_key:1},unique]]);
export const Admin = collection('admins',{email:required(String),password_hash:required(String),role:{type:String,enum:['owner','operator'],required:true},is_enabled:{type:Boolean,default:true},session_version:{type:Number,default:1}},[[{email:1},unique]]);
function sessions(name, owner) {
  return collection(name,{owner_id:ref(owner),token_hash:required(String),expires_at:required(Date),version:required(Number)},[[{token_hash:1},unique],[{expires_at:1},{expireAfterSeconds:0}]]);
}
export const AdminSession=sessions('admin_sessions','admins');
export const ClientSession=sessions('client_sessions','clients');
export const Audit=collection('audit_logs',{actor_id:id,action:required(String),target_id:id},[[{created_at:-1},{}]]);
export const ImportJob=collection('import_jobs',{...scope,workbook_summary:workbookSummary,part_id:ref('parts'),actor_id:ref('admins'),part_no:required(Number),polling_station_name:String,polling_station_address:String,base_version:required(Number),mode:{type:String,enum:['replace','append','create'],required:true},status:{type:String,enum:['staging','preview','active','failed'],required:true},source_digest:required(String),staged:{type:Number,default:0},source_count:{type:Number,default:0}},[[{part_id:1,base_version:1,mode:1,source_digest:1},unique]]);
export const Asset=collection('media_assets',{client_id:ref('clients'),kind:{type:String,enum:['logo','banner'],required:true},bytes:required(Buffer)},[[{client_id:1,kind:1},unique]]);
export const SlipGrant=collection('slip_grants',{client_id:ref('clients'),voter_id:ref('voters'),part_id:ref('parts'),import_id:ref('import_jobs'),credential_hash:required(String),version:required(Number),expires_at:required(Date)},[[{credential_hash:1},unique],[{expires_at:1},{expireAfterSeconds:0}]]);

export const Survey = collection('voter_surveys', {
  client_id: ref('clients'), part_id: ref('parts'), voter_key: required(String),
  voluntary: required(Boolean), revision: {type: Number, required: true, min: 1},
  answers: {type: new Schema({
    reported_shifted: required(Boolean), reported_deceased: required(Boolean), slip_printed: required(Boolean)
  }, {_id: false, strict: 'throw'}), required: true}
}, [[{client_id: 1, part_id: 1, voter_key: 1}, unique]]);

export const SurveyEntry = collection('survey_entries', {
  client_id:ref('clients'), part_id:ref('parts'), voter_key:required(String),
  submission_id:required(String), voluntary:required(Boolean),
  answers:{type:new Schema(Object.fromEntries(surveyFields.map(field=>
    [field.name,field.type==='checkbox' ? Boolean : String])),{_id:false,strict:'throw'}),required:true}
}, [[{client_id:1,submission_id:1},unique],[{client_id:1,part_id:1,voter_key:1,created_at:-1},{}]]);

// Preserve an explicitly submitted response with every optional answer omitted.
SurveyEntry.schema.set('minimize', false);
