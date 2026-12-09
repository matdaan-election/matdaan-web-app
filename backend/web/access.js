const query=new URL(location.href);
const supplied=new URLSearchParams(query.hash.slice(1)).get('key')??query.searchParams.get('key');
if(query.search || query.hash)history.replaceState(null,'',location.pathname);
const admin=location.pathname.startsWith('/admin');
const base='/api/v1/'+(admin?'admin':'client');
const el=id=>document.getElementById(id);
const language=el('language');
const tr=(en,hi)=>language.value==='hi'?hi:en;
let version=0,timer,events,nextStation=null;
const metricLabels={imported_records:'Imported records / आयातित रिकॉर्ड',states:'States / राज्य',cities:'Districts / जिले',constituencies:'Constituencies / विधानसभा',parts:'Polling parts / भाग',clients:'Clients / ग्राहक',active:'Active keys / सक्रिय',disabled:'Disabled keys / निष्क्रिय',expired:'Expired keys / समाप्त',pending_imports:'Pending imports / लंबित',failed_imports:'Failed imports / असफल'};
function renderMetrics(data){const list=el('results');list.replaceChildren();for(const k of Object.keys(metricLabels)){if(!(k in data))continue;const li=document.createElement('li'),label=document.createElement('span'),value=document.createElement('strong');label.className='metric-label';value.className='metric-value';label.textContent=metricLabels[k];value.textContent=String(data[k]);li.append(label,value);list.append(li);}}
function renderStations(data){nextStation=data.next;el('more-stations').hidden=!nextStation;for(const p of data.items){const li=document.createElement('li');li.textContent=[p.part_no,p.polling_station_name,p.polling_station_address].filter(Boolean).join(' · ');el('results').append(li);}filterStations();}
function filterStations(){if(admin)return;const q=el('station-search').value.trim().toLowerCase();let shown=0;for(const li of el('results').children){li.hidden=!li.textContent.toLowerCase().includes(q);if(!li.hidden)shown++;}el('station-empty').hidden=shown>0;}
function reset(){
  document.dispatchEvent(new Event('matdaan-clear'));version++;clearTimeout(timer);events?.close();events=null;
  el('branding')?.replaceChildren();el('results').replaceChildren();el('private').hidden=true;el('gate').hidden=false;
  el('gate').reset();nextStation=null;if(!admin){el('station-search').value='';el('more-stations').hidden=true;}
}
function message(en,hi){el('status').textContent=tr(en,hi);}
async function api(path,body){
  const res=await fetch(base+path,{credentials:'same-origin',cache:'no-store',referrerPolicy:'no-referrer',
    ...(body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
  if(!res.ok){if(res.status===401)reset();throw Error();}
  return res.status===204?null:res.json();
}
async function show(){
  const current=++version;
  const data=await api(admin?'/analytics':'/parts');
  const config=admin?null:await api('/config');
  if(version!==current)return;
  el('private').hidden=false;el('gate').hidden=true;el('gate').reset();el('results').replaceChildren();
  document.dispatchEvent(new Event('matdaan-auth'));
  if(admin)renderMetrics(data);else renderStations(data);
  if(config){
    el('lookup-panel').hidden=!config.assisted_lookup;
    const box=el('branding');box.replaceChildren();
    for(const value of [config.campaign_title||config.client_name,config.slogan,config.helpline]){
      if(value){const p=document.createElement('p');p.textContent=value;box.append(p);}
    }
    for(const path of [config.logo_url,config.adv_banner_enabled&&config.adv_banner_url]){
      if(path){const img=document.createElement('img');img.src=path;img.alt=path.endsWith('logo')?'Logo':config.adv_banner_caption||'Banner';box.append(img);}
    }
  }
  el('status').textContent='';
  if(!admin && !events){
    events=new EventSource(base+'/session/events');
    events.addEventListener('revoked',()=>{reset();message('Access ended.','प्रवेश समाप्त हो गया।');});
    events.onerror=()=>{reset();message('Reconnect to verify access.','प्रवेश की पुष्टि के लिए फिर से जुड़ें।');};
  }
}
async function login(body){
  try{await api('/auth/login',body);await show();}
  catch{reset();message('Access could not be verified.','प्रवेश की पुष्टि नहीं हो सकी।');}
}
el('gate').onsubmit=e=>{e.preventDefault();login(Object.fromEntries(new FormData(e.target)));};
el('logout').onclick=async()=>{try{await api('/auth/logout',{});reset();el('status').textContent='';}catch{reset();message('Could not confirm logout.','लॉगआउट की पुष्टि नहीं हो सकी।');}};
language.onchange=()=>{document.documentElement.lang=language.value;
  for(const n of document.querySelectorAll('[data-en]'))n.textContent=n.dataset[language.value];el('status').textContent='';};
window.addEventListener('pagehide',reset);
window.addEventListener('pageshow',e=>{if(e.persisted)show().catch(reset);});
if(!admin){
  el('station-search').oninput=filterStations;
  el('more-stations').onclick=async()=>{if(!nextStation)return;const current=version;const btn=el('more-stations');btn.disabled=true;try{const data=await api('/parts?after='+encodeURIComponent(nextStation));if(current===version)renderStations(data);}catch{message('Could not load additional stations.','अधिक केंद्र उपलब्ध नहीं हैं।');}finally{btn.disabled=false;}};
  let lines=[];
  const clear=()=>{lines=[];el('slip').replaceChildren();el('slip-actions').hidden=true;el('lookup').reset();};
  document.addEventListener('matdaan-clear',clear);
  el('lookup').onsubmit=async e=>{
    e.preventDefault();const current=version;
    const code=new FormData(e.target).get('code');clear();
    try{
      const v=await api('/voter-lookup',{code});if(current!==version)return;
      lines=[tr('Voter information slip','मतदाता सूचना पर्ची'),tr('Unofficial · For information only','अनौपचारिक · केवल जानकारी के लिए'),v.name_hi||v.name_en,tr('Serial','क्रमांक')+' · '+v.sr_no,tr('Part','भाग')+' · '+v.part_no,v.polling_station_name,v.polling_station_address,v.helpline].filter(Boolean);
      for(const line of lines){const p=document.createElement('p');p.textContent=line;el('slip').append(p);}
      el('slip-actions').hidden=false;
    }catch{message('Code unavailable or expired.','कोड अनुपलब्ध या समाप्त है।');}
  };
  async function png(){
    await document.fonts.ready;
    if(!lines.length)throw Error();
    const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');canvas.width=1600;
    ctx.font='40px sans-serif';const wrapped=[];
    for(const field of lines){
      let row='';for(const word of String(field).split(/\s+/)){
        if(row && ctx.measureText(row+' '+word).width>1460){wrapped.push(row);row=word;}else row=row?row+' '+word:word;
      }wrapped.push(row);
    }
    canvas.height=120+wrapped.length*85;ctx.fillStyle='white';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.fillStyle='#17283e';ctx.font='40px sans-serif';
    wrapped.forEach((line,i)=>ctx.fillText(line,65,95+i*85,1470));
    return new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(Error()),'image/png'));
  }
  const download=blob=>{const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='matdaan-slip.png';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);};
  el('print').onclick=()=>window.print();
  el('save').onclick=async()=>download(await png());
  el('share').onclick=async()=>{try{const blob=await png(),file=new File([blob],'matdaan-slip.png',{type:'image/png'});if(navigator.canShare?.({files:[file]}))await navigator.share({files:[file]});else download(blob);}catch(e){if(e.name!=='AbortError')message('Sharing unavailable.','साझा करना उपलब्ध नहीं है।');}};
}
if(supplied&&!admin)login({key:supplied});else show().catch(reset);
