// Index only directory fields. Responses carry row positions in the current directory.
const rows = [];
const orders = new Map();
const collator = new Intl.Collator('hi');
const norm = value => String(value ?? '').normalize('NFC').trim().toLowerCase();
let latest;
let ready = false;

function append(batch) {
  for (const r of batch) {
    rows.push({
      voter:norm([r.name_hi,r.name_en].join(' ')), relative:norm([r.relation_name_hi,r.relation_name_en].join(' ')),
      label:r.name_hi || r.name_en, part:String(r.part_no), serial:r.sr_no ?? 0,
      address:norm([r.house_no,r.address,r.section,r.colony,r.village,r.ward,r.prabhag,r.gat].join(' ')),
      other:[r.epic_no,r.house_no,r.sr_no,r.relation_type].map(norm).join('\0'),
      gender:/पुरुष|^male$/i.test(r.gender) ? 'male' : /महिला|^female$/i.test(r.gender) ? 'female' : '',
      section:r.section, ageGroup:r.age_group
    });
  }
}
function order(sort) {
  if (!orders.has(sort)) {
    const indices = Uint32Array.from(rows, (_, i) => i);
    indices.sort(sort === 'name' ? (a,b)=>collator.compare(rows[a].label,rows[b].label) :
      (a,b)=>rows[a].serial-rows[b].serial);
    orders.set(sort,indices);
  }
  return orders.get(sort);
}
async function search(request) {
  const {filters, revision} = request;
  const query = norm(request.query);
  const pair = /^(\d+)\s*[:·/]\s*(\d+)$/.exec(query) || /^(\d+)\s+(\d+)$/.exec(query);
  const words = query.split(/\s+/u);
  const result = [];
  const indices = order(filters.sort);
  for (let start=0; start<indices.length; start+=8192) {
    if (start) {
      await new Promise(resolve=>setTimeout(resolve,0));
      if (request !== latest) return;
    }
    for(let pos=start; pos<Math.min(start+8192,indices.length); pos++) {
      const i=indices[pos], r=rows[i];
      if ((filters.part && r.part!==filters.part) || (filters.section && r.section!==filters.section) ||
          (filters.gender && r.gender!==filters.gender) || (filters.ageGroup && r.ageGroup!==filters.ageGroup)) continue;
      if (pair) {
        if (+r.part!==+pair[1] || +r.serial!==+pair[2]) continue;
      } else if (query && !r.other.includes(query) &&
          !words.every(w => r.voter.includes(w) || r.relative.includes(w) || r.address.includes(w))) continue;
      result.push(i);
    }
  }
  const matches=Uint32Array.from(result);
  postMessage({revision,matches},[matches.buffer]);
}
self.onmessage = ({data}) => {
  if (data.batch) {
    append(data.batch);
    postMessage({next:true});
  } else if (data.end) {
    ready=true;
    if (latest) search(latest);
  } else {
    latest=data;
    if (ready) search(data);
  }
};
