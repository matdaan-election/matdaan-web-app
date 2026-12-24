const dataRefs = [];
let stateTicket = 0;
let districtTicket = 0;
const $ = id => document.getElementById(id);

function buildDataScope() {
  dataRefs[0] = $('data-state');
  dataRefs[1] = $('data-city');
  if (!dataRefs[0] || dataRefs[0].dataset.bound) return;
  dataRefs[0].dataset.bound = '1';
  dataRefs[0].onchange = () => loadDistricts().catch(fail);
}

async function loadStates() {
  buildDataScope();
  if (!window.matdaanAdmin?.request || !dataRefs[0]) return;
  const ticket = ++stateTicket;
  dataRefs[0].replaceChildren(new Option('Select state / राज्य चुनें', ''));
  dataRefs[1].replaceChildren(new Option('Select district / जिला चुनें', ''));
  let after = null;
  do {
    const params = new URLSearchParams();
    if (after) params.set('after', after);
    const page = await window.matdaanAdmin.request('states?' + params);
    if (ticket !== stateTicket) return;
    for (const row of page.items) {
      dataRefs[0].add(new Option(row.name_hi || row.name_en, row._id));
    }
    after = page.next;
  } while (after);
  if (dataRefs[0].options.length <= 1) {
    note('No state found. Open Dashboard → expand “Add state” and create one first.');
  } else note('');
}

async function loadDistricts() {
  const state = dataRefs[0]?.value;
  const ticket = ++districtTicket;
  dataRefs[1].replaceChildren(new Option('Select district / जिला चुनें', ''));
  if (!state) return;
  let after = null;
  do {
    const params = new URLSearchParams({parent: state});
    if (after) params.set('after', after);
    const page = await window.matdaanAdmin.request('cities?' + params);
    if (ticket !== districtTicket || dataRefs[0].value !== state) return;
    for (const row of page.items) {
      dataRefs[1].add(new Option(row.name_hi || row.name_en, row._id));
    }
    after = page.next;
  } while (after);
  if (dataRefs[1].options.length === 1) {
    note('No district in this state. Dashboard → “Add district” first.');
  }
}

function note(text) { const el = $('data-status'); if (el) el.textContent = text || ''; }
function fail() { note('Could not load states or districts. Sign in again and retry.'); }

function renderSaved(items) {
  const board = $('saved-constituencies');
  if (!board) return;
  board.replaceChildren();
  if (!items.length) {
    const empty = document.createElement('p');
    empty.className = 'subtitle';
    empty.textContent = 'None yet. A saved constituency shows here, on the Dashboard, and in the Clients list.';
    board.append(empty);
    return;
  }
  for (const row of items) {
    const line = document.createElement('p');
    line.textContent = [row.name_hi || row.name_en, 'AC ' + row.ac_number, row.city, row.state, row.voters + ' voters'].filter(Boolean).join(' · ');
    const update = document.createElement('button');
    update.type = 'button';
    update.className = 'secondary';
    update.textContent = 'Update workbook';
    update.addEventListener('click', () => openRoll(row));
    line.append(' ', update);
    board.append(line);
  }
}

let selectedRoll;
let preview;
let pollTimer;
let rollView = 0;
const number = value => Number(value || 0).toLocaleString('en-IN');
const rollPath = () => 'imports/replacement/' + selectedRoll._id;
const rollErrors = {
  invalid_upload:'Choose a CSV, XLS or XLSX file up to 64 MiB.',
  worker_busy:'Another workbook is processing. Check its status before retrying.',
  workbook_unreadable:'The server could not read the workbook. Check the file format and voter columns, then choose the file again.',
  workbook_stalled:'The workbook reader stopped reporting progress. Select the file to retry.',
  database_capacity:'The database reached its storage limit. Check Atlas storage before retrying.',
  database_write_failed:'The database update stopped. Review the saved constituency totals before retrying.',
  preview_missing:'The review expired or the server restarted. Select the file again. Check the saved totals if replacement had started.'
};
function rollMessage(text) { $('roll-review').textContent = text; }
function progress(done,total) {
  const bar = $('roll-progress');
  bar.hidden = false;
  if(total > 0) { bar.max = total; bar.value = Math.min(done,total); }
  else bar.removeAttribute('value');
}
function rollControls(phase) {
  const ready = phase === 'ready';
  $('roll-file').disabled = ['uploading','reading','writing','connecting'].includes(phase);
  $('cancel-roll').disabled = phase === 'uploading';
  $('roll-replace-confirm').disabled = !ready;
  $('roll-confirm-label').hidden = !ready;
  $('roll-exclusions').hidden = !ready || !preview?.excluded;
  $('save-roll').disabled = !ready || !$('roll-replace-confirm').checked ||
    (Boolean(preview?.excluded) && !$('roll-accept').checked);
  $('roll-retry').hidden = phase !== 'disconnected';
  if(!['uploading','reading','writing'].includes(phase)) $('roll-progress').hidden = true;
}
function openRoll(row) {
  if ($('cancel-roll').disabled) return;
  clearTimeout(pollTimer);
  const view = ++rollView;
  selectedRoll = row;
  preview = null;
  $('roll-replace').reset();
  $('roll-replace').hidden = false;
  $('roll-heading').textContent = 'Update workbook · ' + [row.name_hi || row.name_en, 'AC ' + row.ac_number, row.city].join(' · ');
  rollControls('connecting');
  rollMessage('Checking for an existing update…');
  pollRoll(view,true);
}
function showRoll(status) {
  if(preview?.id !== status.id){
    $('roll-accept').checked = $('roll-replace-confirm').checked = false;
  }
  preview = status;
  rollControls(status.phase);
  switch(status.phase) {
    case 'reading':
      progress(status.read,status.total);
      rollMessage(status.sheet ? 'Reading ' + status.sheet + ' · ' + number(status.read) +
        (status.total ? ' / ' + number(status.total) : '') + ' sheet rows' : 'Upload received. Opening workbook…');
      break;
    case 'ready':
      rollMessage('Reviewed ' + status.filename + ' · ' + number(status.rows) + ' valid voters across ' + number(status.parts) + ' parts. ' +
        (status.excluded ? number(status.excluded) + ' excluded (' + Object.entries(status.issues).map(([reason,n]) => number(n) + ' ' + reason).join(', ') +
          '). Example Excel rows: ' + status.examples.join(', ') + '. ' : '') +
        'Confirm below to replace the saved roll.');
      break;
    case 'writing':
      progress(status.completed,status.parts);
      rollMessage((status.completed === status.parts ? 'Finalizing replacement' : 'Saving polling part ' + (status.part || '…')) +
        ' · ' + number(status.completed) + ' / ' + number(status.parts) + ' parts saved · ' + number(status.voters) + ' voters.');
      break;
    case 'done':
      rollMessage('Replacement complete · ' + number(status.voters) + ' voters in ' + number(status.parts) + ' parts.');
      syncAfterImport();
      break;
    case 'failed':
      $('roll-file').value = '';
      rollMessage((rollErrors[status.error] || 'The update stopped.') +
        (Number.isInteger(status.completed) ? ' Parts saved: ' + number(status.completed) + ' / ' + number(status.parts) + '.' : ''));
      syncAfterImport();
      break;
  }
}
async function pollRoll(view,initial=false,attempt=0) {
  clearTimeout(pollTimer);
  try {
    const response = await fetch('/api/v1/admin/' + rollPath(), {cache:'no-store',signal:AbortSignal.timeout(15000)});
    if (view !== rollView) return;
    if (response.status === 404) {
      rollControls('idle');
      rollMessage(initial ? 'Choose the replacement workbook to review it.' : rollErrors.preview_missing);
      if(!initial)syncAfterImport();
      return;
    }
    if (response.status === 401 || response.status === 403) {
      rollControls('idle'); rollMessage('Sign in as the owner again to check this update.'); return;
    }
    if (!response.ok) throw Error();
    const status = await response.json();
    if (view !== rollView) return;
    showRoll(status);
    if (['reading','writing'].includes(status.phase)) pollTimer=setTimeout(()=>pollRoll(view),2000);
  } catch {
    if(view !== rollView)return;
    if(attempt < 3){
      rollMessage('Connection interrupted. Reconnecting to the update…');
      pollTimer=setTimeout(()=>pollRoll(view,false,attempt+1),2500);
    }else{
      rollControls('disconnected');
      rollMessage('Status is unavailable. Check status again before sending another workbook.');
    }
  }
}
$('cancel-roll').onclick = () => {
  ++rollView; clearTimeout(pollTimer); $('roll-replace').hidden = true;
};
$('roll-retry').onclick = () => pollRoll(rollView);
for(const id of ['roll-replace-confirm','roll-accept']){
  $(id).onchange = () => rollControls(preview?.phase);
}
$('roll-file').onchange = () => {
  const file = $('roll-file').files[0];
  if (!file) return;
  const view = ++rollView;
  clearTimeout(pollTimer);
  preview = null;
  $('roll-accept').checked = $('roll-replace-confirm').checked = false;
  if(file.size > 64*1024*1024){rollControls('idle');rollMessage(rollErrors.invalid_upload);return;}
  rollControls('uploading');
  progress(0,file.size);
  rollMessage('Uploading ' + file.name + '…');
  const body = new FormData();
  body.set('file',file);
  const xhr = new XMLHttpRequest();
  xhr.open('POST','/api/v1/admin/'+rollPath());
  xhr.timeout = 15*60*1000;
  xhr.responseType = 'json';
  xhr.upload.onprogress = e => {
    if(view !== rollView || !e.lengthComputable) return;
    progress(e.loaded,e.total);
    rollMessage('Uploading ' + file.name + ' · ' + Math.floor(100*e.loaded/e.total) + '%');
  };
  xhr.onload = () => {
    if(view !== rollView)return;
    if(xhr.status===202){showRoll(xhr.response);pollRoll(view);return;}
    $('roll-file').value = '';
    rollControls('idle');
    rollMessage(rollErrors[xhr.response?.error] || (xhr.status===413 ? rollErrors.invalid_upload :
      'Upload failed (HTTP ' + xhr.status + '). Select the workbook to retry.'));
  };
  xhr.onerror = xhr.ontimeout = () => {
    if(view !== rollView)return;
    rollControls('disconnected');rollMessage('Upload connection lost. Check status to see whether the server received the file.');
  };
  xhr.send(body);
};
$('roll-replace').onsubmit = async e => {
  e.preventDefault();
  if ($('save-roll').disabled || preview?.phase !== 'ready') return;
  const view=rollView;
  rollControls('connecting');
  rollMessage('Starting replacement…');
  try {
    await window.matdaanAdmin.request(rollPath()+'/confirm',{id:preview.id,replace:true,accepted_exclusions:preview.excluded});
    if(view === rollView)pollRoll(view);
  } catch(error) {
    if(view !== rollView)return;
    if(error.status===429){showRoll(preview);rollMessage(rollErrors.worker_busy);return;}
    pollRoll(view);
  }
};

async function refreshSaved() {
  if (!window.matdaanAdmin?.request) return;
  const data = await window.matdaanAdmin.request('constituencies');
  renderSaved(data.items || []);
}

function syncEnglish() {
  const hi = $('data-name-hi').value.trim();
  if (!$('data-name-en').value.trim() && hi) $('data-name-en').value = hi;
}

async function initDataTab() {
  if (!window.matdaanAdmin?.request) return;
  buildDataScope();
  if (!dataRefs[0] || dataRefs[0].options.length <= 1) await loadStates();
  await refreshSaved();
}

function syncAfterImport() {
  refreshSaved().catch(() => {});
  if (window.matdaanClients?.reloadConstituencies) window.matdaanClients.reloadConstituencies();
  if (window.matdaanAdmin?.reloadDashboardScope) window.matdaanAdmin.reloadDashboardScope();
}

$('data-name-hi')?.addEventListener('input', syncEnglish);

$('data-file')?.addEventListener('change', async () => {
  const file = $('data-file').files[0];
  $('accept-exclusions').checked = false;
  $('accept-exclusions').value = '';
  $('excluded-label').hidden = true;
  $('data-preview').hidden = true;
  $('data-save').disabled = true;
  if (!file) { note(''); return; }
  $('data-file').disabled = true;
  $('data-progress').hidden = false;
  note('Uploading workbook for review…');
  try {
    const body = new FormData();
    body.set('file', file);
    const summary = await window.matdaanAdmin.request('imports/inspect', body);
    if ($('data-file').files[0] !== file) return;
    $('excluded-label').hidden = !summary.excluded;
    $('accept-exclusions').value = String(summary.excluded || 0);
    if (summary.constituency && !$('data-name-hi').value) $('data-name-hi').value = summary.constituency;
    if (summary.ac_number && !$('data-ac').value) $('data-ac').value = summary.ac_number;
    syncEnglish();
    $('data-preview-text').textContent = [
      summary.rows + ' valid voters',
      summary.excluded ? summary.excluded + ' excluded (' + Object.entries(summary.issues).map(([k,v])=>v+' '+k).join(', ')+'). Example Excel rows: '+summary.example_rows.join(', ') : '',
      (summary.parts?.length || 0) + ' parts',
      summary.state,
      summary.existing_id ? 'Will update existing records' : 'New import'
    ].filter(Boolean).join(' · ');
    $('data-preview').hidden = false;
    note(dataRefs[0]?.value ? '' : 'Choose state and district above, then save.');
  } catch {
    $('data-preview').hidden = true;
    note('Could not read this workbook. Choose a file to retry.');
  } finally {
    $('data-progress').hidden = true;
    $('data-file').disabled = false;
    $('data-save').disabled = $('data-preview').hidden;
  }
});

$('data-form')?.addEventListener('submit', async e => {
  e.preventDefault();
  const btn = $('data-save');
  if (btn.disabled) return;
  btn.disabled = true;
  $('data-file').disabled = true;
  $('data-progress').hidden = false;
  note('Saving constituency and importing voters…');
  try {
    buildDataScope();
    const city = dataRefs[1]?.value;
    const state = dataRefs[0]?.value;
    const hi = $('data-name-hi').value.trim();
    const en = $('data-name-en').value.trim() || hi;
    const file = $('data-file').files[0];
    if (!state) throw Object.assign(new Error('state'), {reason: 'state'});
    if (!city) throw Object.assign(new Error('city'), {reason: 'city'});
    if (!hi || !file) throw Object.assign(new Error('form'), {reason: 'form'});
    const body = new FormData();
    body.set('file', file);
    if (!$('excluded-label').hidden && !$('accept-exclusions').checked) {
      note('Review the excluded rows before importing.');return;
    }
    if ($('accept-exclusions').checked) body.set('accepted_exclusions', $('accept-exclusions').value);
    body.set('city_id', city);
    body.set('constituency_name', hi);
    body.set('name_hi', hi);
    body.set('name_en', en);
    if ($('data-ac').value) body.set('ac_number', $('data-ac').value.trim());
    const saved = await window.matdaanAdmin.request('imports/workbook', body);
    $('data-form').reset();
    $('data-preview').hidden = true;
    await loadStates();
    syncAfterImport();
    note('Saved · ' + saved.voters + ' voters · ' + saved.parts + ' parts · ' + (saved.name_hi || saved.name_en));
  } catch (error) {
    syncAfterImport();
    const reason = error?.reason;
    if (error?.payload?.constituency_id) {
      note('Constituency saved. It is on the Dashboard and in Clients. The Excel file was not imported — use columns for serial number and voter name.');
    } else {
      note(reason === 'state' ? 'Select a state / राज्य चुनें' : reason === 'city' ? 'Select a district / जिला चुनें' : 'Import failed. Check location, names and the Excel file.');
    }
  } finally {
    $('data-progress').hidden = true;
    $('data-file').disabled = false;
    btn.disabled = false;
  }
});

window.matdaanData = {init: initDataTab};
document.addEventListener('matdaan-auth', () => initDataTab().catch(fail));