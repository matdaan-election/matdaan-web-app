const $ = id => document.getElementById(id);
let pack = null;
let records = [];
let matches = [];
let shown = 0;
let events;
let onlineSession = false;
let activeRow = null;
let genderFilter = '';
const pageSize = 30;

function db() {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('matdaan-directory', 2);
    open.onupgradeneeded = () => {
      for (const name of ['pack', 'surveyDrafts']) {
        if (!open.result.objectStoreNames.contains(name)) open.result.createObjectStore(name);
      }
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
}
async function withStore(mode, work) {
  const database = await db();
  try {
    return await new Promise((resolve, reject) => {
      const tx = database.transaction('pack', mode);
      const result = work(tx.objectStore('pack'));
      tx.oncomplete = () => resolve(result?.result);
      tx.onerror = () => reject(tx.error);
    });
  } finally { database.close(); }
}
async function directoryMeta(signal) {
  const meta = await api('/directory/meta?cache=sealed-v1', undefined, signal);
  const {cache, ...publicMeta} = meta;
  if (cache) {
    publicMeta.revision = cache.revision;
    const bytes = Uint8Array.from(atob(cache.key), c => c.charCodeAt(0));
    publicMeta.unlockKey = await crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
  }
  return publicMeta;
}

async function readPack(unlockKey) {
  const meta = await withStore('readonly', store => store.get('meta'));
  if (!meta || (meta.locked && !unlockKey)) return null;
  const dbKey = unlockKey || (meta.sealed && await withStore('readonly', store => store.get('unlock')));
  if (meta.sealed && !dbKey) return null;
  // Reading all encrypted buffers at once can exhaust memory on phones with large rolls.
  const database = await db();
  function read(operation) {
    return new Promise((resolve, reject) => {
      const request = operation(database.transaction('pack').objectStore('pack'));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  try {
    const keys = await read(store => store.getAllKeys(IDBKeyRange.bound('chunk-', 'chunk-\uffff')));
    const records = [];
    const decoder = new TextDecoder();
    for (const key of keys) {
      const chunk = await read(store => store.get(key));
      if (!chunk) return null;
      const rows = meta.sealed ? JSON.parse(decoder.decode(await crypto.subtle.decrypt(
        {name:'AES-GCM', iv:chunk.iv}, dbKey, chunk.bytes))) : chunk;
      records.push(...rows);
    }
    const current = await read(store => store.get('meta'));
    if (!current || current.client_id !== meta.client_id || current.savedAt !== meta.savedAt ||
        (!unlockKey && current.locked)) return null;
    return {...current, records};
  } finally { database.close(); }
}

async function savePack(meta, rows, signal) {
  const {unlockKey, voters, ...rest} = meta;
  const chunks = [];
  for (let i = 0; i < rows.length; i += 2000) {
    signal.throwIfAborted();
    const batch = rows.slice(i, i + 2000);
    if (!unlockKey) { chunks.push(batch); continue; }
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const bytes = await crypto.subtle.encrypt({name:'AES-GCM', iv}, unlockKey, new TextEncoder().encode(JSON.stringify(batch)));
    chunks.push({iv, bytes});
  }
  signal.throwIfAborted();
  await withStore('readwrite', store => {
    signal.throwIfAborted();
    store.clear();
    store.put({...rest, sealed: Boolean(unlockKey), total:voters, rowCount:rows.length, savedAt:new Date().toISOString()}, 'meta');
    if (unlockKey) store.put(unlockKey, 'unlock');
    chunks.forEach((chunk, i) => store.put(chunk, 'chunk-' + String(i).padStart(6,'0')));
  });
}

// A signed-out device may retain ciphertext. Discard its usable key and survey drafts.
async function lockPack() {
  const database = await db();
  try {
    await new Promise((resolve, reject) => {
      const tx = database.transaction(['pack','surveyDrafts'], 'readwrite');
      const store = tx.objectStore('pack');
      tx.objectStore('surveyDrafts').clear();
      store.delete('unlock');
      const request = store.get('meta');
      request.onsuccess = () => {
        if (request.result?.sealed) store.put({...request.result, locked:true}, 'meta');
        else store.clear();
      };
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
  } finally { database.close(); }
  pack = null;
  records = [];
}

async function openVerifiedDirectory(meta, generation) {
  const {unlockKey, ...fresh} = meta;
  const saved = await withStore('readonly', store => store.get('meta')).catch(() => null);
  if (generation !== sessionGeneration) return;
  const reusable = saved?.sealed && unlockKey && saved.revision === fresh.revision &&
    String(saved.client_id) === String(fresh.client_id) && saved.rowCount === fresh.voters;
  if (saved && String(saved.client_id) !== String(fresh.client_id)) await clearPack();
  else if (saved && !reusable) await withStore('readwrite', store => store.clear());
  if (generation !== sessionGeneration) return;
  if (reusable) {
    await withStore('readwrite', store => {
      store.put({...saved,...fresh,locked:false},'meta');
      store.put(unlockKey,'unlock');
    });
  }
  if (generation !== sessionGeneration) return;
  directoryPending = false;
  const live = {...fresh, remote:true, offlineSaved:Boolean(reusable), records:[]};
  if (reusable && fresh.banner && fresh.banner_version === saved.banner_version) live.bannerUrl=saved.bannerUrl;
  showDirectory(live);
  activity();
  if (fresh.banner && !live.bannerUrl) fetchBanner(fresh).then(url => {
    if (pack===live && url) { live.bannerUrl=url; setBanner(live); }
  }).catch(()=>{});

}
async function clearPack() {
  const database = await db();
  try {
    await new Promise((resolve, reject) => {
      const tx = database.transaction(['pack', 'surveyDrafts'], 'readwrite');
      tx.objectStore('pack').clear();
      tx.objectStore('surveyDrafts').clear();
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
  } finally { database.close(); }
  pack = null;
  records = [];
}
async function api(path, body, signal) {
  const timeout = AbortSignal.timeout?.(90000);
  if (timeout) signal = signal && AbortSignal.any ? AbortSignal.any([signal, timeout]) : signal || timeout;
  const response = await fetch('/api/v1/client' + path, {
    credentials: 'same-origin', cache: 'no-store', signal,
    ...(body === undefined ? {} : {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)})
  });
  if (!response.ok) throw Object.assign(new Error(String(response.status)), {status: response.status});
  return response.status === 204 ? null : response.json();
}
function message(text) { $('status').textContent = text || ''; }
function usable(saved) { return saved && new Date(saved.expires_at) > new Date(); }
function norm(value) { return String(value || '').normalize('NFC').trim().toLowerCase(); }
function isMale(row) { return /पुरुष|^male$/i.test(row.gender || ''); }
function isFemale(row) { return /महिला|^female$/i.test(row.gender || ''); }
function genderLabel(row) {
  if (isMale(row)) return 'पुरुष';
  if (isFemale(row)) return 'महिला';
  return row.gender || '';
}
function relationLine(row) {
  const name = row.relation_name_hi || row.relation_name_en;
  if (!name) return '';
  const kind = row.relation_type || 'संबंधी';
  return kind + ': ' + name + (row.relation_name_en && row.relation_name_hi ? ' (' + row.relation_name_en + ')' : '');
}
function constituencyLine(saved) {
  const ac = saved.ac_number ? String(saved.ac_number) : '';
  const name = saved.constituency || saved.constituency_en || '';
  return [ac && name ? ac + ' - ' + name : name || ac, saved.constituency_en && name !== saved.constituency_en ? '(' + saved.constituency_en + ')' : ''].filter(Boolean).join(' ');
}
function partLine(saved) {
  const parts = saved.parts || [];
  if (!parts.length) return '';
  if (parts.length === 1) return 'भाग सं. ' + parts[0].part_no;
  return parts.length + ' polling parts';
}
function showGate(text) {
  stopSearchWorker();
  document.dispatchEvent(new Event('matdaan-close'));
  document.body.classList.remove('portal-active');
  $('app').hidden = true;
  $('gate').hidden = false;
  $('logout').hidden = true;
  $('site-header').classList.remove('dashboard-header');
  $('dashboard-banner').hidden=true;
  $('portal-brand').hidden = true;
  $('gate-brand').hidden = false;
  $('worker-badge').hidden = true;
  $('offline-entry').hidden = !usable(pack);
  message(text || '');
}
function setBanner(saved) {
  const image = $('banner');
  const fallback = $('banner-fallback');
  if (saved.bannerUrl) {
    image.src = saved.bannerUrl;
    image.hidden = false;
    fallback.hidden = true;
  } else {
    image.hidden = true;
    image.removeAttribute('src');
    fallback.hidden = false;
    $('banner-headline').textContent = saved.campaign_title || 'आपका मत, आपका अधिकार';
    $('banner-subline').textContent = saved.slogan || saved.adv_banner_caption || 'लोकतंत्र के महापर्व में अवश्य मतदान करें';
    const helpline = $('banner-helpline');
    if (saved.helpline) {
      helpline.textContent = 'हेल्पलाइन: ' + saved.helpline;
      helpline.hidden = false;
    } else helpline.hidden = true;
  }
}
function fillSectionFilter() {
  const select = $('filter-section');
  const current = select.value;
  const sections = [...new Set(records.map(row => row.section).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'hi'));
  select.replaceChildren(new Option(sections.length ? 'सभी अनुभाग (All Sections - ' + sections.length + ')' : 'सभी अनुभाग (All Sections)', ''));
  for (const section of sections) select.add(new Option(section, section));
  select.value = sections.includes(current) ? current : '';
}
function fillAgeFilter() {
  const select = $('filter-age');
  const current = select.value;
  const groups = [...new Set(records.map(row => row.age_group).filter(Boolean))];
  select.replaceChildren(new Option('सभी आयु वर्ग (All Ages)', ''));
  for (const group of groups.sort((a, b) => a.localeCompare(b, 'hi'))) select.add(new Option(group, group));
  select.value = groups.includes(current) ? current : '';
}
function showDirectory(saved) {
  pack = saved;
  const nextRows = saved.records || [];
  if (directoryPending || saved.remote) stopSearchWorker();
  else if (records !== nextRows || !searchWorker) startSearchWorker(nextRows);
  records = nextRows;
  document.body.classList.add('portal-active');
  $('gate').hidden = true;
  $('app').hidden = false;
  $('logout').hidden = false;
  $('gate-brand').hidden = true;
  $('portal-brand').hidden = false;
  $('worker-badge').hidden = false;
  $('worker-badge').textContent = saved.client_name || 'Booth Worker';
  const ac = saved.ac_number ? String(saved.ac_number) : '';
  const place = saved.constituency || saved.constituency_en;
  $('portal-title').textContent = 'मतदाता खोज पोर्टल' + (ac || place ? ' - ' + [ac, place].filter(Boolean).join(' ') : '');
  $('portal-sub').textContent = [constituencyLine(saved), partLine(saved)].filter(Boolean).join(' · ');
  setBanner(saved);
  fillSectionFilter();
  fillAgeFilter();
  network();
  message('');
  document.dispatchEvent(new Event('matdaan-directory'));
  runSearch();
}
async function dataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}
async function fetchBanner(meta, signal) {
  if (!meta.banner) return null;
  const response = await fetch('/api/v1/client/media/banner', {credentials:'same-origin', cache:'no-store', signal});
  return response.ok ? dataUrl(await response.blob()) : null;
}
let syncFlight;
let sessionGeneration = 0;
let directoryPending = false;

function activity(text = '', count, total, retry = false) {
  $('directory-activity').hidden = !text;
  $('sync').textContent = text;
  $('sync-progress').hidden = !text || retry || count === undefined;
  $('sync').classList.toggle('loading-line', Boolean(text) && !retry);
  $('sync-retry').hidden = !retry;
  if (total > 0) {
    $('sync-progress').max = total;
    $('sync-progress').value = count ?? 0;
  } else $('sync-progress').removeAttribute('value');
}

function cancelDirectory() {
  sessionGeneration++;
  syncFlight?.controller.abort();
  syncFlight = null;
  directoryPending = false;
  $('refresh-data').disabled = false;
  activity();
}

function syncDirectory(meta) {
  if (syncFlight) return syncFlight.promise;
  const controller = new AbortController();
  const signal = controller.signal;
  $('refresh-data').disabled = true;
  activity('Opening your directory / सूची खुल रही है…');
  async function download() {
    meta ??= await directoryMeta(signal);
    signal.throwIfAborted();
    if (!meta.unlockKey) throw new Error('Offline storage needs a verified key');
    const banner = fetchBanner(meta, signal).catch(() => null);
    const rows = [];
    let after = null;
    do {
      const count = rows.length.toLocaleString('en-IN');
      const total = Number(meta.voters || 0).toLocaleString('en-IN');
      activity('Loading voters / मतदाता सूची · ' + count + ' / ' + total, rows.length, meta.voters);
      const page = await api('/directory?limit=2000' + (after ? '&after=' + encodeURIComponent(after) : ''), undefined, signal);
      rows.push(...page.items);
      after = page.next;
    } while (after);
    activity('Preparing your directory for offline use…', rows.length, meta.voters);
    const latest = await directoryMeta(signal);
    if (latest.revision !== meta.revision || latest.client_id !== meta.client_id || rows.length !== meta.voters)
      throw new Error('Directory changed while saving');
    meta.bannerUrl = await banner;
    signal.throwIfAborted();
    let stored = true;
    try { await savePack(meta, rows, signal); } catch { stored = false; }
    signal.throwIfAborted();
    directoryPending = false;
    showDirectory({...meta, records:rows, total:meta.voters, offlineSaved:stored});
    activity(stored ? '' : 'Directory ready. Offline saving failed. Check the free space on this device.', undefined, undefined, !stored);
  }
  const promise = download().catch(error => {
    if (signal.aborted) return;
    if (!$('app').hidden) activity('Directory could not be loaded. Check your connection and try again.', undefined, undefined, true);
    throw error;
  }).finally(() => {
    if (syncFlight?.controller === controller) {
      syncFlight = null;
      $('refresh-data').disabled = false;
    }
  });
  syncFlight = {controller, promise};
  return promise;
}
function watchSession() {
  events?.close();
  events = new EventSource('/api/v1/client/session/events');
  events.addEventListener('revoked', async () => {
    events.close();
    cancelDirectory();
    onlineSession = false;
    await clearPack();
    showGate('This subscription is no longer active.');
  });
  events.onerror = () => events.close();
}
function buildSearch(input) {
  const query = norm(input);
  if (!query) return () => true;
  const pair = /^(\d+)\s*[:·/]\s*(\d+)$/.exec(query) || /^(\d+)\s+(\d+)$/.exec(query);
  if (pair) return row => Number(row.part_no) === Number(pair[1]) && Number(row.sr_no) === Number(pair[2]);
  const words = query.split(/\s+/u);
  return row => {
    const voter = norm([row.name_hi, row.name_en].join(' '));
    const relative = norm([row.relation_name_hi, row.relation_name_en].join(' '));
    const address = norm([row.house_no,row.address,row.section,row.colony,row.village,row.ward,row.prabhag,row.gat].join(' '));
    if (words.every(word => voter.includes(word) || relative.includes(word) || address.includes(word))) return true;
    return [row.epic_no, row.house_no, row.sr_no, row.relation_type].some(value => norm(value).includes(query));
  };
}
function activeFilters() {
  return {
    part: $('filter-part').value,
    section: $('filter-section').value,
    gender: genderFilter,
    ageGroup: $('filter-age').value,
    sort: $('filter-sort').value
  };
}
let onlineSearch, nextOffset=null;
let searchWorker, searchTimer, searchRevision=0;
function stopSearchWorker() {
  onlineSearch?.abort();
  clearTimeout(searchTimer);
  searchRevision++;
  searchWorker?.terminate();
  searchWorker=null;
  matches=[];
}
function startSearchWorker(directory) {
  stopSearchWorker();
  let offset=0;
  try {
    const worker=new Worker('/client/search-worker.js');
    searchWorker=worker;
    function nextBatch() {
      if(worker!==searchWorker)return;
      if(offset===directory.length){worker.postMessage({end:true});return;}
      const batch=directory.slice(offset,offset+1000);
      offset+=batch.length;
      worker.postMessage({batch});
    }
    worker.onmessage=({data})=>{
      if(worker!==searchWorker)return;
      if(data.next)nextBatch();
      else if(data.revision===searchRevision)displayMatches(data.matches);
    };
    worker.onerror=()=>{
      if(worker===searchWorker){stopSearchWorker();runSearch();}
    };
    nextBatch();
  } catch {stopSearchWorker();}
}
async function fallbackSearch(request) {
  const predicate=buildSearch(request.query), f=request.filters, result=[];
  for(let start=0;start<records.length;start+=1500){
    await new Promise(resolve=>setTimeout(resolve,0));
    if(request.revision!==searchRevision)return;
    for(let i=start;i<Math.min(start+1500,records.length);i++){
      const row=records[i];
      if ((!f.part || String(row.part_no)===f.part) && (!f.section || row.section===f.section) &&
          (!f.ageGroup || row.age_group===f.ageGroup) && (!f.gender || (f.gender==='male' ? isMale(row) : isFemale(row))) &&
          predicate(row))result.push(i);
    }
  }
  const collator=new Intl.Collator('hi');
  result.sort(f.sort==='name' ? (a,b)=>collator.compare(records[a].name_hi||records[a].name_en,records[b].name_hi||records[b].name_en) :
    (a,b)=>(records[a].sr_no??0)-(records[b].sr_no??0));
  if(request.revision===searchRevision)displayMatches(result);
}
async function onlinePage(request, append=false) {
  onlineSearch?.abort();
  const controller = new AbortController();
  onlineSearch = controller;
  $('more').disabled=true;
  try {
    const page = await api('/directory/search',{...request.filters, query:request.query,
      offset:append ? nextOffset : 0},controller.signal);
    if (controller.signal.aborted || request.revision!==searchRevision || !pack?.remote) return;
    if (!append) { records=[]; $('results').replaceChildren(); }
    const cards=document.createDocumentFragment();
    for (const row of page.items) cards.append(voterCard(row));
    records.push(...page.items);
    $('results').append(cards);
    nextOffset=page.next;
    $('more').hidden=nextOffset===null;
    $('result-count').textContent=records.length.toLocaleString('en-IN')+' shown / दिखाए गए';
    $('search-feedback').hidden=records.length>0;
    $('search-feedback').textContent='No matching voters. Try another name, relative or address.';
  } catch (error) {
    if (controller.signal.aborted || request.revision!==searchRevision) return;
    $('search-feedback').hidden=false;
    $('search-feedback').textContent=error.status===401 ? 'Your session has expired. Sign in again.' :
      'Search could not finish. Check your connection or narrow your search to one polling part.';
    $('more').hidden=false;
    if (!append) nextOffset=0;
  } finally {
    if (onlineSearch===controller) {
      $('more').disabled=false;
      $('results').setAttribute('aria-busy','false');
      $('search-feedback').classList.remove('loading-line');
    }
  }
}
function runSearch(delay=0) {
  clearTimeout(searchTimer);
  if (directoryPending) {
    $('results').replaceChildren();
    $('result-count').textContent = '';
    $('more').hidden = true;
    $('search-feedback').hidden = false;
    $('search-feedback').textContent = 'Search will be ready when the directory finishes loading.';
    return;
  }
  $('search-feedback').hidden = true;
  if (pack?.remote) {
    onlineSearch?.abort();
    nextOffset=null;
    $('results').replaceChildren();
    records=[];
    $('more').hidden=true;
    $('result-count').textContent='';
    if ($('view-search').hidden) return;
  }
  const filters=activeFilters();
  const request={revision:++searchRevision,query:$('query').value,filters};
  $('filter-count').textContent=String([filters.part,filters.section,filters.gender,filters.ageGroup,filters.sort!=='sr'].filter(Boolean).length || '');
  $('results').setAttribute('aria-busy','true');
  searchTimer=setTimeout(()=>{
    $('search-feedback').hidden = false;
    $('search-feedback').classList.add('loading-line');
    $('search-feedback').textContent = 'Searching / खोज जारी…';
    if(pack?.remote)onlinePage(request);
    else if(searchWorker)searchWorker.postMessage(request);
    else fallbackSearch(request);
  },delay===80 ? (pack?.remote ? 300 : 80) : 0);
}
function displayMatches(indices) {
  $('search-feedback').classList.remove('loading-line');
  $('search-feedback').hidden = indices.length > 0;
  $('search-feedback').textContent = records.length ? 'No matching voters. Try a different name or reset your filters.' : 'No voters in your assigned directory.';
  matches=indices;
  shown=0;
  $('results').replaceChildren();
  $('results').setAttribute('aria-busy','false');
  $('result-count').textContent='कुल परिणाम: '+matches.length.toLocaleString('en-IN')+' / '+records.length.toLocaleString('en-IN')+' मतदाता';
  reveal();
}
function reveal() {
  const slice = matches.slice(shown, shown + pageSize);
  const cards=document.createDocumentFragment();
  for (const index of slice) cards.append(voterCard(records[index]));
  $('results').append(cards);
  shown += slice.length;
  $('more').hidden = shown >= matches.length;
}
function actionIcon(name) {
  const icon = document.createElement('i');
  icon.className = 'fa-regular fa-' + name;
  icon.setAttribute('aria-hidden','true');
  return icon;
}
function voterCard(row) {
  const card = document.createElement('article');
  card.className = 'voter-card';
  const top = document.createElement('div');
  top.className = 'voter-card__top';
  const left = document.createElement('div');
  const sr = document.createElement('div');
  sr.className = 'voter-card__sr';
  sr.textContent = '#' + row.sr_no;
  const epic = document.createElement('div');
  epic.className = 'voter-card__epic';
  epic.textContent = row.epic_no || '';
  epic.hidden = !row.epic_no;
  left.append(sr, epic);
  const badge = document.createElement('span');
  badge.className = 'voter-card__badge';
  badge.textContent = [genderLabel(row), row.age ? row.age + ' वर्ष' : ''].filter(Boolean).join(' • ');
  badge.hidden = !badge.textContent;
  top.append(left, badge);
  const name = document.createElement('div');
  name.className = 'voter-card__name';
  name.append(document.createTextNode(row.name_hi || row.name_en || '—'));
  if (row.name_en && row.name_hi && row.name_en !== row.name_hi) {
    const en = document.createElement('small');
    en.textContent = row.name_en;
    name.append(en);
  }
  const meta = document.createElement('p');
  meta.className = 'voter-card__meta';
  const relative = document.createElement('div');
  relative.className = 'relative-name';
  relative.textContent = relationLine(row);
  if (relative.textContent) relative.prepend(actionIcon('user'));
  relative.hidden = !relative.textContent;
  meta.textContent = [row.house_no ? 'मकान सं.: ' + row.house_no : '', row.section ? 'अनुभाग: ' + row.section : ''].filter(Boolean).join('  ');
  const actions = document.createElement('div');
  actions.className = 'voter-card__actions';
  const details = document.createElement('button');
  details.type = 'button';
  details.className = 'secondary';
  details.textContent = 'विवरण / Details';
  details.prepend(actionIcon('address-card'));
  details.onclick = () => openDetail(row);
  const slip = document.createElement('button');
  slip.type = 'button';
  slip.className = 'green';
  slip.textContent = 'मतदाता पर्ची / Slip';
  slip.prepend(actionIcon('file-lines'));
  slip.onclick = () => openSlip(row);
  actions.append(details, slip);
  card.append(top, name, relative, meta, actions);
  return card;
}
function familyMembers(row) {
  if (!row.house_no) return [];
  return records.filter(other => String(other.part_no) === String(row.part_no) && other.house_no === row.house_no && String(other.id || other.sr_no) !== String(row.id || row.sr_no)).sort((a, b) => (a.sr_no ?? 0) - (b.sr_no ?? 0));
}
function detailRow(label, value, className = '') {
  if (!value) return null;
  const tr = document.createElement('tr');
  tr.className = className;
  const th = document.createElement('th');
  th.textContent = label;
  const td = document.createElement('td');
  td.textContent = value;
  tr.append(th, td);
  return tr;
}
function openDetail(row) {
  activeRow = row;
  $('detail-name').textContent = [row.name_hi, row.name_en].filter(Boolean).join(' / ') || 'Voter Details';
  $('detail-kicker').textContent = 'क्र.सं. #' + row.sr_no + (row.epic_no ? ' • EPIC: ' + row.epic_no : '');
  const table = document.createElement('table');
  table.className = 'detail-table';
  const body = document.createElement('tbody');
  for (const item of [
    detailRow('मतदाता नाम / Voter Name', [row.name_hi, row.name_en].filter(Boolean).join(' / ')),
    detailRow(row.relation_type || 'Relative / संबंधी', [row.relation_name_hi, row.relation_name_en].filter(Boolean).join(' / '), 'relative-row'),
    detailRow('EPIC', row.epic_no),
    detailRow('क्र.सं. / पृष्ठ', '#' + row.sr_no + (row.page_no ? ' / पृष्ठ ' + row.page_no : '')),
    detailRow('आयु / लिंग', [row.age ? row.age + ' वर्ष' : '', genderLabel(row)].filter(Boolean).join(' / ')),
    detailRow('मकान संख्या', row.house_no),
    detailRow('अनुभाग', row.section),
    detailRow('पता / Address', row.address),
    detailRow('Ward / वार्ड', row.ward),
    detailRow('Prabhag / प्रभाग', row.prabhag),
    detailRow('Gat / गट', row.gat),
    detailRow('Village / गाँव', row.village),
    detailRow('Colony / कॉलोनी', row.colony),
    detailRow('विधानसभा', constituencyLine(pack || {})),
    detailRow('भाग संख्या', row.part_no ? String(row.part_no) : ''),
    detailRow('मतदान केंद्र', [row.polling_station_name, row.polling_station_address].filter(Boolean).join(', ')),
    detailRow('मतदान समय', 'मतदान तिथि: शीघ्र घोषित / 2027 • 7:00 AM – 6:00 PM'),
    detailRow('हेल्पलाइन', pack?.helpline)
  ]) if (item) body.append(item);
  table.append(body);
  const wrap = $('detail-body');
  wrap.replaceChildren(table);
  if (row.id && pack?.client_id && pack.survey_enabled === true) {
    wrap.prepend(voterSurvey(row.id, pack.client_id, pack.survey_fields));
  } else {
    const notice = document.createElement('section');
    notice.className = 'survey-panel';
    const title = document.createElement('h3');
    title.textContent = 'Survey / सर्वेक्षण';
    const note = document.createElement('p');
    note.textContent = 'Ask your administrator to enable field surveys for this subscription, then refresh the directory.';
    notice.append(title, note);
    wrap.prepend(notice);
  }
  wrap.scrollTop = 0;
  const survey=wrap.querySelector('.survey-panel');
  const record=document.createElement('section');
  record.append(table);
  wrap.append(record);
  function showSurvey(show){
    survey.hidden=!show;
    record.hidden=show;
    $('show-survey').setAttribute('aria-pressed',String(show));
    $('show-record').setAttribute('aria-pressed',String(!show));
    wrap.scrollTop=0;
  }
  $('show-record').onclick=()=>showSurvey(false);
  $('show-survey').onclick=()=>showSurvey(true);
  showSurvey(false);
  function appendFamily(family) {
    if (!family.length) return;
    const block = document.createElement('div');
    block.className = 'family-block';
    const title = document.createElement('h3');
    title.textContent = 'एक ही मकान / Same house · ' + row.house_no + ' (' + family.length + ')';
    block.append(title);
    for (const member of family) {
      const line = document.createElement('div');
      line.className = 'family-row';
      const text = document.createElement('div');
      text.textContent = [member.name_hi || member.name_en, genderLabel(member), member.age ? member.age + ' वर्ष' : '', member.epic_no].filter(Boolean).join(' · ');
      const actions = document.createElement('div');
      const view = document.createElement('button');
      view.type = 'button';
      view.className = 'secondary';
      view.textContent = 'देखें';
      view.onclick = () => openDetail(member);
      const slip = document.createElement('button');
      slip.type = 'button';
      slip.className = 'green';
      slip.textContent = 'पर्ची';
      slip.onclick = () => openSlip(member);
      actions.append(view, slip);
      line.append(text, actions);
      block.append(line);
    }
    record.append(block);
  }
  if (pack?.remote && row.house_no) {
    const household=document.createElement('button');
    household.className='secondary';
    household.textContent='View others in this house / इसी मकान के अन्य मतदाता';
    let offset=0;
    const generation=sessionGeneration;
    household.onclick=async()=>{
      household.disabled=true;
      try {
        const page=await api('/directory/search',{part:String(row.part_no),house:row.house_no,offset});
        if (generation!==sessionGeneration || !record.isConnected) return;
        const others=page.items.filter(member=>member.id!==row.id);
        appendFamily(others);
        offset=page.next;
        if (offset===null) {
          household.textContent=record.querySelector('.family-block') ? 'Household shown' : 'No other voters in this house';
          return;
        }
        household.textContent='Show more members';
      } catch { household.textContent='Retry household lookup'; }
      household.disabled=false;
    };
    record.append(household);
  } else appendFamily(familyMembers(row));
  $('detail-slip').onclick = () => { $('detail-dialog').close(); openSlip(row); };
  $('detail-dialog').showModal();
}
function slipFooter() {
  return (pack?.helpline ? 'हेल्पलाइन ' + pack.helpline + ' · ' : '') + 'मतदान अवश्य करें';
}
function slipHtml(row) {
  const wrap = document.createElement('div');
  wrap.className = 'slip-sheet';
  wrap.innerHTML = '<div class="slip-sheet__hero">आपका मत, आपका अधिकार</div><div class="slip-sheet__title">मतदाता सूचना पर्ची | VOTER INFORMATION SLIP</div><div class="slip-sheet__bar"><span></span><span></span></div><div class="slip-sheet__body"></div><div class="slip-sheet__station"></div><div class="slip-sheet__foot"></div>';
  const [areaLabel, partLabel] = wrap.querySelectorAll('.slip-sheet__bar span');
  areaLabel.textContent = 'विधानसभा: ' + constituencyLine(pack || {});
  partLabel.textContent = 'भाग सं.: ' + (row.part_no || '—');
  wrap.querySelector('.slip-sheet__foot').textContent = slipFooter();
  const body = wrap.querySelector('.slip-sheet__body');
  for (const [label, value] of [
    ['क्र. सं.', '#' + row.sr_no],
    ['EPIC', row.epic_no],
    ['नाम', [row.name_hi, row.name_en].filter(Boolean).join(' / ')],
    [row.relation_type || 'संबंधी', [row.relation_name_hi, row.relation_name_en].filter(Boolean).join(' / ')],
    ['आयु / लिंग', [row.age ? row.age + ' yrs' : '', genderLabel(row)].filter(Boolean).join(' / ')],
    ['मकान सं.', row.house_no],
    ['अनुभाग', row.section]
  ]) {
    if (!value) continue;
    const line = document.createElement('div');
    line.className = label === (row.relation_type || 'संबंधी') ? 'slip-sheet__row relative-row' : 'slip-sheet__row';
    const caption = document.createElement('span');
    caption.textContent = label;
    const content = document.createElement('strong');
    content.textContent = value;
    line.append(caption, content);
    body.append(line);
  }
  wrap.querySelector('.slip-sheet__station').textContent = 'मतदान केंद्र: ' + [row.polling_station_name, row.polling_station_address].filter(Boolean).join(', ');
  return wrap;
}
function openSlip(row) {
  $('slip-status').textContent = '';
  activeRow = row;
  $('slip-preview').replaceChildren(slipHtml(row));
  $('slip-dialog').showModal();
}
async function slipBlob() {
  const row = activeRow;
  if (!row) throw new Error('No voter selected');
  await document.fonts.ready;
  const canvas = document.createElement('canvas');
  canvas.width = 720;
  const ctx = canvas.getContext('2d');
  const inset = 32;
  const font = '"Noto Sans Devanagari", system-ui, sans-serif';
  const items = [];
  let y = 50;
  function add(text, size, weight = 400) {
    if (!text) return;
    const style = weight + ' ' + size + 'px ' + font;
    ctx.font = style;
    let line = '';
    function emit() {
      items.push({line, style, y});
      y += Math.ceil(size * 1.6);
      line = '';
    }
    for (const word of String(text).split(/\s+/u)) {
      const trial = line ? line + ' ' + word : word;
      if (line && ctx.measureText(trial).width > canvas.width - 2 * inset) emit();
      if (line) line += ' ';
      for (const char of word) {
        if (line && ctx.measureText(line + char).width > canvas.width - 2 * inset) emit();
        line += char;
      }
    }
    if (line) emit();
  }
  add('मतदाता पर्ची / Voter slip', 25, 600);
  add(constituencyLine(pack || {}), 18);
  const divider = y - 12;
  y += 20;
  add([row.name_hi,row.name_en].filter(Boolean).join(' / '), 25, 600);
  const relative = relationLine(row);
  if (relative) add(relative, 19);
  if (row.epic_no) add('EPIC   ' + row.epic_no, 19);
  add('भाग / Part ' + (row.part_no ?? '—') + '    ·    क्रम / Serial ' + (row.sr_no ?? '—'), 19);
  add([row.house_no,row.address || row.section].filter(Boolean).join(' · '), 18);
  y += 14;
  add('मतदान केंद्र / Polling station', 18, 600);
  add([row.polling_station_name,row.polling_station_address].filter(Boolean).join(', ') || '—', 19);
  if (pack?.helpline) add('Helpline   ' + pack.helpline, 17);
  if (pack?.slip_footer) add(pack.slip_footer, 16);
  canvas.height = y + 16;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#aaa';
  ctx.fillRect(inset, divider, canvas.width - 2 * inset, 1);
  ctx.fillStyle = '#202623';
  for (const item of items) { ctx.font = item.style; ctx.fillText(item.line, inset, item.y); }
  return new Promise((resolve,reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('PNG unavailable')), 'image/png'));
}
async function downloadSlip() {
  const blob = await slipBlob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'matdaan-slip-' + (activeRow?.sr_no || 'voter') + '.png';
  link.click();
  URL.revokeObjectURL(url);
}
function slipText(row) {
  return [
    'मतदाता पर्ची · Matdaan',
    (row.name_hi || row.name_en) + (row.name_en && row.name_hi ? ' / ' + row.name_en : ''),
    'EPIC: ' + (row.epic_no || '—'),
    'क्र.सं.: ' + row.sr_no,
    constituencyLine(pack || {}),
    'भाग: ' + (row.part_no || '—'),
    [row.polling_station_name, row.polling_station_address].filter(Boolean).join(', ')
  ].filter(Boolean).join('\n');
}
function whatsappNumber() {
  const digits = String($('slip-phone').value || '').replace(/\D/g, '');
  return digits.length === 10 ? '91' + digits : '';
}
async function loadFilterOptions() {
  const current=pack, part=$('filter-part').value;
  try {
    const options=await api('/directory/filters',{part});
    if (pack!==current || $('filter-part').value!==part) return;
    for (const [id,values] of [['filter-section',options.sections],['filter-age',options.ages]]) {
      const select=$(id), previous=select.value;
      select.replaceChildren(select.options[0],...values.map(value=>new Option(value,value)));
      select.value=values.includes(previous) ? previous : '';
    }
    $('filter-status').textContent='';
  } catch {
    if (pack===current) $('filter-status').textContent='Could not load section and age choices. Reopen Filters to retry.';
  }
}
$('filter-toggle').onclick = () => {
  const panel = $('filter-panel');
  if (panel.hidden && pack?.remote) loadFilterOptions();
  panel.hidden = !panel.hidden;
  $('filter-toggle').setAttribute('aria-expanded', String(!panel.hidden));
};
$('query').addEventListener('input', event => {if(!event.isComposing)runSearch(80);});
$('query').addEventListener('compositionend', () => runSearch(80));
$('filter-part').onchange = () => {
  if (pack?.remote) {
    $('filter-section').value='';
    $('filter-age').value='';
    loadFilterOptions();
  }
  runSearch();
};
$('filter-section').onchange = runSearch;
$('filter-age').onchange = runSearch;
$('filter-sort').onchange = runSearch;
for (const button of $('gender-toggle').querySelectorAll('button')) {
  button.onclick = () => {
    for (const peer of $('gender-toggle').querySelectorAll('button')) peer.classList.remove('active');
    button.classList.add('active');
    genderFilter = button.dataset.gender || '';
    runSearch();
  };
}
$('reset-filters').onclick = () => {
  $('query').value = '';
  $('filter-part').value = '';
  $('filter-section').value = '';
  $('filter-age').value = '';
  $('filter-sort').value = 'sr';
  genderFilter = '';
  for (const button of $('gender-toggle').querySelectorAll('button')) button.classList.toggle('active', !button.dataset.gender);
  runSearch();
};
$('more').onclick = () => {
  if (!pack?.remote) return reveal();
  if (nextOffset===null) return;
  onlinePage({revision:searchRevision,query:$('query').value,filters:activeFilters()},nextOffset>0);
};
let retryOffline=false;
$('save-offline').onclick = async () => {
  $('settings-dialog').close();
  retryOffline=true;
  try { await syncDirectory(); } catch { /* activity offers retry */ }
};
$('sync-retry').onclick = () => $(retryOffline ? 'save-offline' : 'refresh-data').click();
$('refresh-data').onclick = async () => {
  retryOffline=false;
  if (!navigator.onLine) {
    activity('Connect to the internet to refresh your directory.', undefined, undefined, true);
    return;
  }
  if (syncFlight) return;
  const generation = sessionGeneration;
  $('refresh-data').disabled = true;
  activity('Checking for directory updates…');
  try { await openVerifiedDirectory(await directoryMeta(), generation); }
  catch {
    if (generation === sessionGeneration) activity('Directory could not be refreshed. Check your connection and try again.', undefined, undefined, true);
  } finally {
    if (generation === sessionGeneration) $('refresh-data').disabled = false;
  }
};
for (const dialog of document.querySelectorAll('.portal-dialog')) {
  dialog.addEventListener('click', event => {
    if (event.target === dialog) dialog.close();
  });
  for (const close of dialog.querySelectorAll('[data-close]')) close.onclick = () => dialog.close();
}
$('slip-download').onclick = async () => {
  $('slip-download').disabled = true;
  const status = $('slip-status');
  status.textContent = 'Preparing slip / पर्ची बन रही है…';
  status.classList.add('loading-line');
  try { await downloadSlip(); status.textContent = 'Download started / डाउनलोड शुरू हुआ'; }
  catch { status.textContent = 'The slip could not be created. Please try again.'; }
  finally { status.classList.remove('loading-line'); $('slip-download').disabled = false; }
};
$('slip-print').onclick = () => window.print();
$('slip-text').onclick = () => {
  if (!activeRow) return;
  const url = 'https://wa.me/?text=' + encodeURIComponent(slipText(activeRow));
  window.open(url, '_blank', 'noopener');
};
$('slip-whatsapp').onclick = async () => {
  if (!activeRow) return;
  try {
    const blob = await slipBlob();
    const file = new File([blob], 'matdaan-slip.png', {type: 'image/png'});
    if (navigator.share && navigator.canShare?.({files: [file]})) {
      await navigator.share({files: [file], title: 'Matdaan slip', text: slipText(activeRow)});
      return;
    }
  } catch { /* fall back to text */ }
  const phone = whatsappNumber();
  const url = 'https://wa.me/' + (phone ? phone + '?' : '?') + 'text=' + encodeURIComponent(slipText(activeRow) + '\n\n(Image: use Download PNG and attach manually)');
  window.open(url, '_blank', 'noopener');
};
$('logout').onclick = async () => {
  cancelDirectory();
  $('logout').disabled = true;
  events?.close();
  try { localStorage.setItem('matdaan-signed-out', '1'); } catch {}
  activity('Signing out / लॉगआउट…');
  try { await api('/auth/logout', {}); } catch { /* local cleanup still runs */ }
  events?.close();
  onlineSession = false;
  await lockPack();
  activeRow = null;
  $('results').replaceChildren();
  $('detail-body').replaceChildren();
  $('slip-preview').replaceChildren();
  $('gate').reset();
  $('enter').disabled = false;
  $('logout').disabled = false;
  activity();
  showGate('Signed out. Sign in to open your directory.');
};
$('offline-entry').onclick = () => { if (usable(pack)) showDirectory({...pack, records}); };
$('gate').onsubmit = async event => {
  event.preventDefault();
  if (invalidLink) { message(linkHelp); return; }
  const button = event.target.querySelector('button');
  if (button.disabled) return;
  const generation = ++sessionGeneration;
  button.disabled = true;
  $('gate').setAttribute('aria-busy', 'true');
  $('gate-progress').textContent = 'Checking your key / कुंजी की जाँच…';
  $('gate-progress').hidden = false;
  message('');
  try {
    await api('/auth/login', {key: $('key').value.trim(), ...(accessLink ? {access:accessLink} : {})});
    accessLink = null;
    try { localStorage.removeItem('matdaan-signed-out'); } catch {}
    onlineSession = true;
    watchSession();
    $('gate-progress').textContent = 'Opening dashboard / डैशबोर्ड खुल रहा है…';
    try {
      const meta = await directoryMeta();
      if (generation !== sessionGeneration) return;
      await openVerifiedDirectory(meta, generation);
    } catch {
      if (generation !== sessionGeneration) return;
      if ($('app').hidden) {
        directoryPending = true;
        showDirectory({records: [], parts: []});
      }
      activity('Signed in. The directory could not be loaded. Try again to open it.', undefined, undefined, true);
    }
    $('gate').reset();
  } catch (error) {
    message(error.status === 401 || error.status === 400 ? 'Open your private client link and enter its four-digit key.' : 'Sign-in could not be completed. Try again.');
  } finally {
    button.disabled = false;
    $('gate').removeAttribute('aria-busy');
    $('gate-progress').hidden = true;
  }
};
function network() {
  $('net').textContent = navigator.onLine ? 'Online' : 'Offline';
  $('net').className = navigator.onLine ? 'net-pill' : 'net-pill offline';
  if (pack?.remote) $('offline-note').textContent = pack.offlineSaved ? 'Online search · offline copy saved' : 'Online search · save an offline copy in Settings';
  else if (pack) $('offline-note').textContent = directoryPending ? '' : pack.offlineSaved === false ? 'Available for this session.' : navigator.onLine ? 'डेटा इस डिवाइस पर सहेजा गया है · offline उपलब्ध' : 'ऑफ़लाइन मोड · सहेजी गई सूची';
}
window.addEventListener('online', network);
window.addEventListener('offline', async () => {
  network();
  const current=pack;
  if (!current?.remote || !current.offlineSaved) return;
  const saved=await readPack().catch(()=>null);
  if (pack===current && !navigator.onLine && usable(saved) && saved.revision===current.revision) showDirectory(saved);
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
// Pasting a private link into an already-open portal can be a hash-only navigation.
window.addEventListener('hashchange', () => {
  if (new URLSearchParams(location.hash.slice(1)).has('access')) location.reload();
});
const incoming = new URL(location.href);
const accessValues = new URLSearchParams(incoming.hash.slice(1)).getAll('access');
// Older admin panels copied a URL and a labelled key together.
let accessLink = accessValues.length === 1
  ? /^([A-Za-z0-9_-]{43})(?:\s*Key:\s*[0-9]{4})?$/i.exec(accessValues[0].trim())?.[1]
  : null;
const invalidLink = accessValues.length > 0 && !accessLink;
const linkHelp = 'This private link is incomplete. Copy the private link again from your administrator.';
if (incoming.search || incoming.hash) history.replaceState(null, '', location.pathname);
network();
window.addEventListener('storage', event => {
  if (event.key === 'matdaan-signed-out' && event.newValue === '1') {
    events?.close();
    cancelDirectory();
    location.reload();
  }
});
let signedOut = false;
try { signedOut = localStorage.getItem('matdaan-signed-out') === '1'; } catch {}
const startupGeneration = sessionGeneration;
if (!invalidLink && !accessLink) {
  $('gate-progress').textContent = 'Opening workspace / पोर्टल खुल रहा है…';
  $('gate-progress').hidden = false;
}
async function restoreSession() {
  if (invalidLink || accessLink || signedOut) {
    showGate(invalidLink ? linkHelp : '');
    return;
  }
  try {
    await api('/session');
    if (startupGeneration !== sessionGeneration) return;
    onlineSession = true;
    watchSession();
    await openVerifiedDirectory(await directoryMeta(), startupGeneration);
  } catch (error) {
    if (startupGeneration !== sessionGeneration) return;
    if ([401, 403].includes(error.status)) {
      await lockPack().catch(() => {});
      showGate();
      return;
    }
    // An unlocked, unexpired pack remains usable when the network is unavailable.
    const saved = await readPack().catch(() => null);
    if (startupGeneration !== sessionGeneration) return;
    if (usable(saved)) showDirectory(saved);
    else if ($('app').hidden) showGate('Connect to open your directory.');
  }
}
restoreSession().finally(() => {
  if (startupGeneration === sessionGeneration) $('gate-progress').hidden = true;
});
