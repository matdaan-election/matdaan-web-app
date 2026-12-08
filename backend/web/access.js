const query=new URL(location.href);
const supplied=query.searchParams.get('key');
if(query.search || query.hash)history.replaceState(null,'',location.pathname);
const admin=location.pathname.startsWith('/admin');
const base='/api/v1/'+(admin?'admin':'client');
const el=id=>document.getElementById(id);
const language=el('language');
const tr=(en,hi)=>language.value==='hi'?hi:en;
let version=0,timer,events;
function reset(){
  document.dispatchEvent(new Event('matdaan-clear'));version++;clearTimeout(timer);events?.close();events=null;
  el('branding')?.replaceChildren();el('results').replaceChildren();el('private').hidden=true;el('gate').hidden=false;
  el('gate').reset();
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
  document.dispatchEvent(new Event('matdaan-auth'));el('private').hidden=false;el('gate').hidden=true;el('gate').reset();el('results').replaceChildren();
  const rows=admin?Object.entries(data).map(([k,v])=>k+' · '+v):data.items.map(p=>[p.part_no,p.polling_station_name,p.polling_station_address].filter(Boolean).join(' · '));
  if(config){
    const box=el('branding');box.replaceChildren();
    for(const value of [config.campaign_title||config.client_name,config.slogan,config.helpline]){
      if(value){const p=document.createElement('p');p.textContent=value;box.append(p);}
    }
    for(const path of [config.logo_url,config.adv_banner_enabled&&config.adv_banner_url]){
      if(path){const img=document.createElement('img');img.src=path;img.alt=path.endsWith('logo')?'Logo':config.adv_banner_caption||'Banner';img.style.maxWidth='100%';box.append(img);}
    }
  }
  for(const value of rows){const li=document.createElement('li');li.textContent=value;el('results').append(li);}
  if(!rows.length)message('No polling stations assigned.','कोई मतदान केंद्र आवंटित नहीं है।');else el('status').textContent='';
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
if(supplied&&!admin)login({key:supplied});else show().catch(reset);
