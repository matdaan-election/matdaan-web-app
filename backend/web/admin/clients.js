(() => {
const $ = id => document.getElementById(id);
const editor = $('client-editor');
const known = new Map();
let constituencyTicket = 0;

async function request(path, body) {
  return window.matdaanAdmin.request(path, body);
}

function note(text) { $('client-status').textContent = text || ''; }

function endOfDay(value) { return new Date(value + 'T18:29:59.999Z').toISOString(); }

function defaultExpiry() {
  const date = new Date();
  date.setFullYear(date.getFullYear() + 1);
  return date.toISOString().slice(0, 10);
}

async function loadConstituencies() {
  const ticket = ++constituencyTicket;
  const select = $('constituency');
  const current = select.value;
  select.replaceChildren(new Option('Select constituency / विधानसभा चुनें', ''));
  const data = await request('constituencies');
  if (ticket !== constituencyTicket) return;
  for (const row of data.items) {
    const voters = Number(row.voters) || 0;
    const option = new Option(`${row.name_hi || row.name_en} · AC ${row.ac_number} · ${voters} voters`, row._id);
    option.dataset.name = row.name_en || row.name_hi;
    select.add(option);
  }
  if (current) select.value = current;
}

async function loadClients() {
  const list = $('client-list');
  list.replaceChildren();
  known.clear();
  let after = null;
  do {
    const page = await request('clients' + (after ? '?after=' + encodeURIComponent(after) : ''));
    for (const client of page.items) {
      known.set(client._id, client);
      list.append(card(client));
    }
    after = page.next;
  } while (after);
  if (!list.children.length) {
    const empty = document.createElement('p');
    empty.className = 'subtitle';
    empty.textContent = 'No clients yet.';
    list.append(empty);
  }
}

function card(client) {
  const article = document.createElement('article');
  article.className = 'client-row';
  article.append(
    Object.assign(document.createElement('strong'), {textContent: client.client_name}),
    Object.assign(document.createElement('small'), {
      textContent: [(client.is_enabled ? 'Active' : 'Disabled'), client.expires_at.slice(0, 10), client.constituency?.name_hi || client.constituency?.name_en || '—'].join(' · ')
    }),
    Object.assign(document.createElement('code'), {className: 'key-chip', textContent: client.subscription_key || '—'})
  );
  const actions = document.createElement('div');
  actions.className = 'client-actions';
  actions.append(
    button(client.is_enabled ? 'Disable' : 'Enable', client.is_enabled ? 'ghost' : '', () => setEnabled(client)),
    button('Edit', 'secondary', () => openEditor('edit', client)),
    button('Clone', 'secondary', () => openEditor('clone', client)),
    button('Delete', 'ghost', () => removeClient(client))
  );
  if (client.access_url) actions.append(button('Copy private link', 'secondary', () => navigator.clipboard.writeText(client.access_url)));
  if (client.subscription_key) actions.append(button('Copy key', 'secondary', () => navigator.clipboard.writeText(client.subscription_key)));
  article.append(actions);
  return article;
}

function button(text, kind, run) {
  const el = document.createElement('button');
  el.type = 'button';
  el.textContent = text;
  if (kind) el.className = kind;
  el.onclick = async () => { try { await run(); } catch { fail(); } };
  return el;
}

function fail() { note('Request failed. Check the form and try again.'); }

async function setEnabled(client) {
  await request('clients/' + client._id + '/access', {action: client.is_enabled ? 'disable' : 'enable'});
  await loadClients();
}

async function removeClient(client) {
  const name = client.client_name || 'this client';
  if (!confirm('Delete ' + name + '? The constituency and its voter roll stay. Only this client login is removed.')) return;
  await request('clients/' + client._id + '/delete', {});
  if (editor.dataset.id === client._id) editor.hidden = true;
  note(name + ' deleted. Constituency data was kept.');
  await loadClients();
}

let surveyTicket=0;
async function showSurveyFields(client) {
  const ticket=++surveyTicket;
  const panel=$('survey-choices');
  panel.hidden=!$('client-survey').checked;
  const box=panel.querySelector('div');
  box.replaceChildren();
  if(panel.hidden)return;
  try {
    const fields=await request('survey-fields');
    if(ticket!==surveyTicket)return;
    const selected=client?.survey_fields ?? ['reported_shifted','reported_deceased','slip_printed'];
    for(const field of fields){
      const input=document.createElement('input');
      input.type='checkbox';input.value=field.name;input.checked=selected.includes(field.name);
      const label=document.createElement('label');
      label.className='check';label.append(input,document.createTextNode(field.label));box.append(label);
    }
  } catch {if(ticket===surveyTicket)note('Could not load survey fields. Reopen the client editor to try again.');}
}
function openEditor(mode, client) {
  editor.hidden = false;
  editor.dataset.mode = mode;
  editor.dataset.id = client?._id || '';
  editor.dataset.constituency = client?.constituency?.name_en || client?.constituency?.name_hi || '';
  $('client-form').reset();
  $('banner-preview').hidden = true;
  $('credential-tools').hidden = mode !== 'edit';
  $('client-expiry').value = client?.expires_at?.slice(0, 10) || defaultExpiry();
  $('client-survey').checked = mode === 'edit' && client?.survey_enabled === true;
  $('client-survey').onchange=()=>showSurveyFields(client);
  showSurveyFields(client);
  $('client-name').value = client?.client_name || '';
  $('client-header').value = client?.campaign_title || '';
  $('client-helpline').value = client?.helpline || '';
  $('constituency').required = mode !== 'clone';
  $('constituency').closest('label').hidden = mode === 'clone';
  $('locked-constituency').hidden = mode !== 'clone';
  $('locked-constituency').textContent = mode === 'clone' ? 'Same constituency: ' + editor.dataset.constituency : '';
  $('editor-title').textContent = mode === 'edit' ? 'Edit client' : mode === 'clone' ? 'Clone client' : 'Add client';
  if (client?.vidhan_sabha_id) $('constituency').value = client.vidhan_sabha_id;
  if (mode === 'edit') {
    $('client-key').value = client.subscription_key || '';
    if (client.adv_banner_enabled) {
      $('banner-preview').hidden = false;
      $('banner-preview').src = '/api/v1/admin/clients/' + client._id + '/media/banner';
    }
  }
  note('');
  editor.scrollIntoView({behavior: 'smooth', block: 'start'});
  $('client-key').placeholder = 'Assigned when saved';
  editor.dataset.rotate = '';
}

async function uploadBanner(clientId, file) {
  const encoded = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
  await request('media', {client_id: clientId, kind: 'banner', image: encoded});
}

$('add-client').onclick = () => openEditor('add');
$('cancel-client').onclick = () => { editor.hidden = true; note(''); };
for (const [control, source] of [['copy-result', 'result-link'], ['copy-key', 'result-key']]) {
  $(control).onclick = async () => {
    try { await navigator.clipboard.writeText($(source).textContent); }
    catch { alert('Select and copy the value above.'); }
  };
}
$('regen-key').onclick = () => {
  editor.dataset.rotate = 'yes';
  $('client-key').value = '';
  note('Save to issue a new four-digit key.');
};
$('banner-file').onchange = () => {
  const file = $('banner-file').files[0];
  const img = $('banner-preview');
  if (!file) { img.hidden = true; return; }
  img.src = URL.createObjectURL(file);
  img.hidden = false;
};

$('client-form').onsubmit = async e => {
  e.preventDefault();
  const save = $('save-client');
  if (save.disabled) return;
  save.disabled = true;
  note('Saving…');
  try {
    const mode = editor.dataset.mode || 'add';
    const parent = $('constituency').value;
    if (mode !== 'clone' && !parent) throw new Error('422');
    const payload = {
      survey_enabled: $('client-survey').checked,
      client_name: $('client-name').value.trim(),
      expires_at: endOfDay($('client-expiry').value),
      campaign_title: $('client-header').value.trim(),
      helpline: $('client-helpline').value.trim()
    };
    if(payload.survey_enabled){
      payload.survey_fields=[...$('survey-choices').querySelectorAll('input:checked')].map(input=>input.value);
      if(!payload.survey_fields.length){note('Select at least one survey field.');return;}
    }
    const original = known.get(editor.dataset.id);
    let result;
    if (mode === 'edit') {
      if (editor.dataset.rotate) payload.rotate_key = true;
      if (parent && String(original?.vidhan_sabha_id || '') !== String(parent)) payload.parent = parent;
      result = await request('clients/' + editor.dataset.id + '/profile', payload);
    } else if (mode === 'clone') {
      result = await request('clients/' + editor.dataset.id + '/clone', payload);
    } else {
      result = await request('clients', {...payload, parent});
    }
    const clientId = result.id || editor.dataset.id;
    if ($('banner-file').files[0]) await uploadBanner(clientId, $('banner-file').files[0]);
    if (result.key) {
      $('client-result').hidden = false;
      $('result-key').textContent = result.key;
      $('result-link').textContent = result.access_url;
    }
    editor.hidden = true;
    note('');
    await loadClients();
  } catch (error) {
    note(error.payload?.error === 'key_pool_full' ? 'All 10,000 four-digit keys are assigned.' : 'Request failed. Check the form and try again.');
  } finally {
    save.disabled = false;
  }
};

window.matdaanClients = {
  refresh: () => loadClients().catch(() => note('Could not load clients.')),
  reloadConstituencies: loadConstituencies
};

document.addEventListener('matdaan-auth', () => {
  loadConstituencies().catch(() => {});
  loadClients().catch(() => {});
});
document.addEventListener('matdaan-clear', () => {
  editor.hidden = true;
  $('client-result').hidden = true;
  known.clear();
});
})();
