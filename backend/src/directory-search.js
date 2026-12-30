import {z} from 'zod';
import {Part,Voter} from './models.js';
import {partFilter} from './security.js';

const fields = ['name_hi','name_en','relation_name_hi','relation_name_en','relation_type','address',
  'section','ward','prabhag','gat','village','colony','epic_no','house_no'];
export function words(value) {
  return String(value ?? '').normalize('NFC').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || [];
}
export function voterWords(row) {
  return [...new Set([...fields.flatMap(key => words(row[key])), ...words(row.sr_no)])];
}

// Existing rolls can already be searched while their index entries are being filled.
export async function indexExistingVoters() {
  let after;
  for (;;) {
    const filter = {search_words:{$exists:false}};
    if (after) filter._id = {$gt:after};
    const rows = await Voter.find(filter).sort({_id:1}).limit(400).select([...fields,'sr_no'].join(' ')).lean();
    if (!rows.length) return;
    await Voter.collection.bulkWrite(rows.map(row => ({updateOne:{
      filter:{_id:row._id,search_words:{$exists:false}}, update:{$set:{search_words:voterWords(row)}}
    }})),{ordered:false});
    after = rows.at(-1)._id;
    await new Promise(resolve => setTimeout(resolve,120));
  }
}

export async function assignedDirectory(scope) {
  const parts = await Part.find(scope).select('part_no active_import_id polling_station_name polling_station_address').lean();
  const byId = new Map(parts.map(p => [String(p._id),p]));
  const imports = new Map();
  for (const p of parts) if (p.active_import_id) {
    const id = String(p.active_import_id);
    if (!imports.has(id)) imports.set(id,[]);
    imports.get(id).push(p._id);
  }
  const filter = {vidhan_sabha_id:scope.vidhan_sabha_id, $or:[...imports].map(([id,ids])=>({import_id:id,part_id:{$in:ids}}))};
  return {byId,filter};
}

export async function directoryFilters(req,res) {
  const scope=partFilter(req.account);
  const {part}=z.strictObject({part:z.string().regex(/^\d{0,8}$/).default('')}).parse(req.body);
  if (part) scope.part_no=Number(part);
  const {filter}=await assignedDirectory(scope);
  if (!filter.$or.length) return res.json({sections:[],ages:[]});
  const [sections,ages]=await Promise.all(['section','age_group'].map(key=>
    Voter.distinct(key,filter).maxTimeMS(10000)));
  res.json({sections:sections.filter(Boolean).sort(),ages:ages.filter(Boolean).sort()});
}

const input = z.strictObject({
  query:z.string().trim().max(180).default(''), part:z.string().regex(/^\d{0,8}$/).default(''),
  section:z.string().max(400).default(''), ageGroup:z.string().max(100).default(''),
  gender:z.enum(['','male','female']).default(''), sort:z.enum(['sr','name']).default('sr'),
  house:z.string().max(200).optional(), offset:z.coerce.number().int().min(0).max(10000000).default(0)
});
export async function directorySearch(req,res) {
  const args = input.parse(req.body);
  const scope = partFilter(req.account);
  const pair = /^(\d+)\s*[:·/\s]\s*(\d+)$/.exec(args.query);
  if (args.part || pair) scope.part_no = Number(args.part || pair[1]);
  if (args.part && pair && Number(args.part)!==Number(pair[1])) return res.json({items:[],next:null});
  const {byId,filter} = await assignedDirectory(scope);
  if (!filter.$or.length) return res.json({items:[],next:null});
  if (args.house!==undefined) filter.house_no=args.house;
  if (args.section) filter.section=args.section;
  if (args.ageGroup) filter.age_group=args.ageGroup;
  if (args.gender) filter.gender=args.gender==='male' ? /पुरुष|^male$/i : /महिला|^female$/i;
  if (pair) filter.sr_no=Number(pair[2]);
  else if (args.query) {
    // Tokenization admits letters, combining marks and digits only. Expressions remain literal.
    const terms = [...new Set(words(args.query))];
    if (!terms.length || terms.length>12) return res.json({items:[],next:null});
    const old = terms.map(term => ({$or:[...fields.map(key=>({[key]:new RegExp(term,'i')})),
      ...(/^\d+$/.test(term) ? [{sr_no:Number(term)}] : [])]}));
    filter.$and=[{$or:[{search_words:{$all:terms.map(term=>new RegExp('^'+term))}},
      {search_words:null,$and:old}]}];
  }
  const order = args.sort==='name' ? {name_hi:1,name_en:1,_id:1} : {sr_no:1,_id:1};
  const rows = await Voter.find(filter).select([...fields,'sr_no','age','gender','age_group','page_no','part_id'].join(' '))
    .sort(order).skip(args.offset).limit(31).maxTimeMS(12000).lean();
  const items=rows.slice(0,30).map(({_id,part_id,...row})=>{
    const part=byId.get(String(part_id));
    return {...row,id:_id,part_no:part.part_no,polling_station_name:part.polling_station_name,polling_station_address:part.polling_station_address};
  });
  res.json({items,next:rows.length>30 ? args.offset+30 : null});
}
