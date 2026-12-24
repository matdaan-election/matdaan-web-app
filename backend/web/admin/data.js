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
let reviewedFile;
let excludedRows = 0;
function openRoll(row) {
  if (!$('roll-progress').hidden) return;
  selectedRoll = row;
  reviewedFile = null;
  excludedRows = 0;
  $('roll-replace').reset();
  $('roll-replace').hidden = false;
  $('roll-exclusions').hidden = true;
  $('roll-review').textContent = '';
  $('roll-heading').textContent = 'Update workbook · ' + [row.name_hi || row.name_en, 'AC ' + row.ac_number, row.city].join(' · ');
  $('save-roll').disabled = true;
  $('roll-file').focus();
}
function rollBusy(busy) {
  $('roll-progress').hidden = !busy;
  $('roll-file').disabled = $('cancel-roll').disabled = busy;
  $('save-roll').disabled = busy || !reviewedFile;
}
$('cancel-roll').onclick = () => { $('roll-replace').hidden = true; };
$('roll-file').onchange = async () => {
  reviewedFile = null;
  $('roll-review').textContent = '';
  $('roll-exclusions').hidden = true;
  $('roll-accept').checked = $('roll-replace-confirm').checked = false;
  const file = $('roll-file').files[0];
  rollBusy(Boolean(file));
  if (!file) return;
  try {
    const body = new FormData();
    body.set('file', file);
    $('roll-review').textContent = 'Checking workbook…';
    const result = await window.matdaanAdmin.request('imports/inspect', body);
    reviewedFile = file;
    excludedRows = result.excluded || 0;
    $('roll-review').textContent = result.rows + ' valid voters · ' + result.parts.length + ' parts' +
      (excludedRows ? ' · ' + excludedRows + ' excluded. Example Excel rows: ' + result.example_rows.join(', ') : '');
    $('roll-exclusions').hidden = !excludedRows;
  } catch {
    $('roll-review').textContent = 'Could not read this workbook. Choose the file again.';
  } finally { rollBusy(false); }
};
$('roll-replace').onsubmit = async e => {
  e.preventDefault();
  if ($('save-roll').disabled || !selectedRoll || reviewedFile !== $('roll-file').files[0]) return;
  if (!$('roll-replace-confirm').checked || (excludedRows && !$('roll-accept').checked)) {
    $('roll-review').textContent = 'Confirm the replacement and accept any listed exclusions.';
    return;
  }
  rollBusy(true);
  try {
    const body = new FormData();
    body.set('file', reviewedFile);
    body.set('constituency_id', selectedRoll._id);
    body.set('replace_roll', '1');
    if (excludedRows) body.set('accepted_exclusions', String(excludedRows));
    $('roll-review').textContent = 'Replacing constituency roll…';
    const saved = await window.matdaanAdmin.request('imports/workbook', body);
    reviewedFile = null;
    $('roll-replace').reset();
    $('roll-exclusions').hidden = true;
    $('roll-review').textContent = 'Updated ' + saved.voters + ' voters across ' + saved.parts + ' parts.';
    syncAfterImport();
  } catch {
    $('roll-review').textContent = 'Replacement did not finish. Review the constituency totals before retrying.';
    syncAfterImport();
  } finally { rollBusy(false); }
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