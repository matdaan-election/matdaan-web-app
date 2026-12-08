const panel=document.querySelector('#controls');
const groups={dashboard:document.querySelector('#dashboard-controls'),keys:document.querySelector('#key-controls'),upload:document.querySelector('#upload-controls'),settings:document.querySelector('#settings-controls')};
function tab(name){for(const e of document.querySelectorAll('[data-panel]'))e.hidden=e.dataset.panel!==name;for(const b of document.querySelectorAll('[data-tab]'))b.setAttribute('aria-selected',String(b.dataset.tab===name));}
for(const b of document.querySelectorAll('[data-tab]'))b.onclick=()=>tab(b.dataset.tab);
function group(title){return /Subscription|Manage subscription|Branding|Client branding|Brand image/i.test(title)?(/branding|brand image/i.test(title)?groups.settings:groups.keys):/Import|Assisted voter/i.test(title)?groups.upload:groups.settings;}
const status=document.querySelector('#admin-status');
const refs={};
const paths=['states','cities','vidhan-sabhas','parts'];
const titles=['State / राज्य','District / जिला','Constituency / विधानसभा','Part / भाग'];
async function request(path,body,method){
  const multipart=body instanceof FormData;
  const response=await fetch('/api/v1/admin/'+path,{method:method??(body?'POST':'GET'),cache:'no-store',headers:body&&!multipart?{'Content-Type':'application/json'}:{},body:multipart?body:body?JSON.stringify(body):undefined});
  if(!response.ok)throw Error(String(response.status));
  return response.json();
}
function node(tag,text){const el=document.createElement(tag);if(text)el.textContent=text;return el;}
function form(title,fields,button,submit){
  const box=node('details');box.append(node('summary',title));
  const form=node('form');box.append(form);
  for(const [key,title,type='text',options] of fields){
    const label=node('label',title);const input=node(options?'select':'input');
    input.name=key;input.required=true;
    if(options)for(const [v,t] of options)input.add(new Option(t,v));
    else input.type=type;
    label.append(input);form.append(label);
  }
  form.append(node('button',button));group(title).append(box);box.open=/^Subscription|^Import|^Client branding/.test(title);if(title.startsWith('Import'))form.querySelector('[type=file]').accept='.xlsx,.xls,.csv';
  form.onsubmit=async e=>{
    e.preventDefault();status.textContent='…';const btn=form.querySelector('button');btn.disabled=true;
    try{await submit(Object.fromEntries(new FormData(form)),form);if(status.textContent==='…')status.textContent='Saved / सहेजा गया';}
    catch{status.textContent='Request failed. Check selection and values. / चयन और विवरण जाँचें।';}
    finally{btn.disabled=false;}
  };
}
async function load(i){
  if(i>=paths.length)return;
  const parent=i?refs[i-1].value:null;
  for(let j=i;j<paths.length;j++)refs[j].replaceChildren(new Option('Select / चुनें',''));
  if(i&&!parent)return;
  let after=null;
  do{
    const params=new URLSearchParams();if(parent)params.set('parent',parent);if(after)params.set('after',after);
    const data=await request(paths[i]+'?'+params);
    if(i && refs[i-1].value!==parent)return;
    for(const row of data.items)refs[i].add(new Option(row.name_hi??row.name_en??String(row.part_no),row._id));
    after=data.next;
  }while(after);
}
for(const [i,title] of titles.entries()){
  const label=node('label',title),select=node('select');refs[i]=select;
  label.append(select);document.querySelector('#scope-fields').append(label);
  select.onchange=()=>load(i+1).catch(()=>{status.textContent='Could not load locations / स्थान लोड नहीं हुए';});
}
const fields=[
  [['code','Code / कोड'],['name_en','English name'],['name_hi','हिन्दी नाम']],
  [['name_en','English name'],['name_hi','हिन्दी नाम']],
  [['name_en','English name'],['name_hi','हिन्दी नाम'],['ac_number','AC number / विधानसभा क्रमांक','number'],['revision_year','Revision year / वर्ष','number']],
  [['part_no','Part / भाग','number'],['polling_station_name','Polling station / मतदान केंद्र'],['polling_station_address','Address / पता']]
];
for(const [i,title] of titles.entries())form(title+' +',fields[i],'Save / सहेजें',async data=>{
  if(i)data.parent=refs[i-1].value;
  for(const [k,,t] of fields[i])if(t==='number')data[k]=Number(data[k]);
  await request(paths[i],data);await load(i);
});
function credential(data){
  const link=new URL('/',location.origin);link.hash=new URLSearchParams({key:data.key}).toString();
  const input=document.querySelector('#issued');input.value=link.href;
}
form('Subscription / सदस्यता',[['client_name','Client name / ग्राहक'],['expires','Expiry / समाप्ति','date'],['access','Scope / अनुमति','select',[['assigned','Selected part / चयनित भाग'],['all','All constituency parts / सभी भाग']]]],'Issue key / कुंजी जारी करें',async data=>{
  const result=await request('clients',{client_name:data.client_name,parent:refs[2].value,expires_at:new Date(data.expires+'T18:29:59.999Z').toISOString(),part_access_mode:data.access,assigned_part_ids:data.access==='all'?[]:[refs[3].value]});
  credential(result);status.textContent='Client ID · '+result.id;
});
form('Manage subscription / सदस्यता प्रबंधन',[['id','Client ID / ग्राहक आईडी'],['action','Action / कार्य','select',[['disable','Disable / बंद करें'],['rotate','Rotate key / नई कुंजी'],['enable','Enable / चालू करें']]]],'Apply / लागू करें',async data=>{
  const result=await request('clients/'+encodeURIComponent(data.id)+'/access',{action:data.action});
  if(result.key)credential(result);
});
let preview;
form('Import electoral roll / सूची आयात',[['mode','Mode / प्रकार','select',[['create','New part / नया भाग'],['replace','Replace / बदलें'],['append','Append / जोड़ें']]],['part_no','Part number / भाग संख्या','number'],['file','Workbook or CSV / फ़ाइल','file']],'Validate / जाँचें',async data=>{
  const body=new FormData();body.set('assembly',refs[2].value);
  for(const k of ['mode','part_no','file'])body.set(k,data[k]);
  const job=await request('imports',body);preview=job.id;
  document.querySelector('#preview-summary').textContent='Validated / सत्यापित · '+job.source_count+'   Total / कुल · '+job.staged;document.querySelector('#import-preview').hidden=false;status.textContent='Review counts before activation / पुष्टि से पहले कुल संख्या जाँचें';
  document.querySelector('#confirm').hidden=false;
});
document.querySelector('#confirm').onclick=async()=>{
  try{await request('imports/'+preview+'/confirm',{});status.textContent='Activated / आयात सक्रिय';document.querySelector('#confirm').hidden=true;document.querySelector('#import-preview').hidden=true;await load(3);}
  catch{status.textContent='Activation failed / आयात सक्रिय नहीं हुआ';}
};
document.querySelector('#cancel-import').onclick=()=>{preview=null;document.querySelector('#import-preview').hidden=true;document.querySelector('#confirm').hidden=true;status.textContent='Preview closed; staged data was not activated / आयात सक्रिय नहीं हुआ';};
document.querySelector('#copy').onclick=async()=>{const val=document.querySelector('#issued').value;if(val)await navigator.clipboard.writeText(val);};
document.addEventListener('matdaan-auth',()=>{load(0).catch(()=>{status.textContent='Could not load locations / स्थान लोड नहीं हुए';});});
document.addEventListener('matdaan-clear',()=>{document.querySelector('#issued').value='';status.textContent='';preview=null;document.querySelector('#import-preview').hidden=true;document.querySelector('#client-list').replaceChildren();tab('dashboard');document.querySelector('#confirm').hidden=true;panel.querySelectorAll('form').forEach(f=>f.reset());Object.values(refs).forEach(s=>s.replaceChildren());});
form('Client branding / ग्राहक ब्रांडिंग',[['id','Client ID / ग्राहक आईडी'],['campaign_title','Information header / सूचना शीर्षक'],['helpline','Helpline / हेल्पलाइन'],['banner','Banner / बैनर','select',[['off','Off / बंद'],['on','On / चालू']]]],'Save / सहेजें',async data=>{
  await request('clients/'+encodeURIComponent(data.id)+'/config',{campaign_title:data.campaign_title,helpline:data.helpline,adv_banner_enabled:data.banner==='on'});
});
form('Brand image / चित्र',[['client_id','Client ID / ग्राहक आईडी'],['kind','Type / प्रकार','select',[['logo','Logo / लोगो'],['banner','Banner / बैनर']]],['file','Image / चित्र','file']],'Upload / अपलोड करें',async data=>{
  if(data.file.size>1000000)throw Error();
  const reader=new FileReader();
  const encoded=await new Promise((resolve,reject)=>{reader.onload=()=>resolve(reader.result.split(',')[1]);reader.onerror=reject;reader.readAsDataURL(data.file);});
  await request('media',{client_id:data.client_id,kind:data.kind,image:encoded});
});
form('Assisted voter verification / मतदाता सत्यापन',[['client_id','Client ID / ग्राहक आईडी'],['epic_no','Exact EPIC / ईपिक'],['verify','Identity check / पहचान जाँच','select',[['','Select / चुनें'],['confirmed','I verified identity and authority in person / मैंने पहचान और अधिकार सत्यापित किया']]]],'Issue single-use slip code / एक बार का कोड बनाएँ',async data=>{
  if(data.verify!=='confirmed')throw Error();
  const result=await request('voters/slip-grants',{client_id:data.client_id,part_id:refs[3].value,epic_no:data.epic_no,verified_in_person:true});
  status.textContent='Single-use code (10 minutes) / एक बार का कोड · '+result.code;
});
form('Edit location / स्थान संपादन',[['level','Level / स्तर','select',paths.map((p,i)=>[p,titles[i]])],['first','English name or station name / अंग्रेजी नाम या केंद्र'],['second','Hindi name or station address / हिन्दी नाम या पता']],'Save changes / सहेजें',async data=>{
  const i=paths.indexOf(data.level);
  await request(paths[i]+'/'+refs[i].value+'/edit',i===3?{polling_station_name:data.first,polling_station_address:data.second}:{name_en:data.first,name_hi:data.second});await load(i);
});
form('Archive location / स्थान निष्क्रिय करें',[['level','Level / स्तर','select',paths.map((p,i)=>[p,titles[i]])]],'Archive selected location / चयन निष्क्रिय करें',async data=>{
  const i=paths.indexOf(data.level);await request(paths[i]+'/'+refs[i].value+'/archive',{});await load(i);
});
form('Change password / पासवर्ड बदलें',[['current','Current password / वर्तमान पासवर्ड','password'],['password','New password / नया पासवर्ड','password']],'Change password / बदलें',async(data,form)=>{
  await request('auth/password',data);form.reset();location.reload();
});
const refresh=node('button','Filter dashboard / डैशबोर्ड फ़िल्टर');refresh.type='button';groups.dashboard.append(refresh);
refresh.onclick=async()=>{
  try{
    const params=new URLSearchParams();
    ['state_id','city_id','vidhan_sabha_id'].forEach((k,i)=>{if(refs[i].value)params.set(k,refs[i].value);});
    const counts=await request('analytics?'+params);
    const list=document.getElementById('results');list.replaceChildren();
    renderMetrics(counts);
  }catch{status.textContent='Dashboard unavailable / डैशबोर्ड अनुपलब्ध';}
};
const clientsButton=node('button','List clients / ग्राहक सूची');clientsButton.type='button';groups.keys.append(clientsButton);
clientsButton.onclick=async()=>{
  try{
    const items=document.querySelector('#client-list');items.replaceChildren();
    let after=null;
    do{
      const page=await request('clients'+(after?'?after='+encodeURIComponent(after):''));
      for(const c of page.items){
        const card=node('article');card.className='client-row';
        card.append(node('strong',c.client_name),node('small',(c.is_enabled?'Enabled':'Disabled')+' · '+c.expires_at.slice(0,10)),node('small','ID: '+c._id));
        const select=node('button','Manage / प्रबंधित करें');select.type='button';
        select.onclick=()=>{for(const input of panel.querySelectorAll('input[name=id],input[name=client_id]'))input.value=c._id;status.textContent='Selected: '+c.client_name;};
        card.append(select);items.append(card);
      }
      after=page.next;
    }while(after);
    if(!items.children.length)items.append(node('p','No clients / कोई ग्राहक नहीं'));
  }catch{status.textContent='Client list unavailable / ग्राहक सूची अनुपलब्ध';}
};
const activity=node('button','Recent activity / हाल की गतिविधि');activity.type='button';groups.dashboard.append(activity);
activity.onclick=async()=>{
  try{
    const result=await request('audit');const list=node('ul');status.replaceChildren(list);
    for(const entry of result.items)list.append(node('li',entry.created_at+' · '+entry.action));
    if(!result.items.length)status.textContent='No activity / कोई गतिविधि नहीं';
  }catch{status.textContent='Activity unavailable / गतिविधि अनुपलब्ध';}
};

for(const b of document.querySelectorAll('[data-tab]'))b.addEventListener('click',()=>{if(b.dataset.tab==='keys')clientsButton.click();});
