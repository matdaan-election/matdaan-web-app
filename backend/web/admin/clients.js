const $ = id => document.getElementById(id);
const editor = $('client-editor');
const known = new Map();
let suggestTimer = 0;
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
    button('Clone', 'secondary', () => openEditor('clone', client))
  );
  article.append(actions);
  return article;
}

function button(text, kind, run) {
  const el = document.createElement('button');
  el.type = 'button';
  el.textContent = text;
  if (kind) el.className = kind;
  el.onclick = () => run().catch(fail);
  return el;
}

function fail() { note('Request failed. Check the form and try again.'); }

async function setEnabled(client) {
  await request('clients/' + client._id + '/access', {action: client.is_enabled ? 'disable' : 'enable'});
  await loadClients();
}

async function generateSecrets() {
  const constituency = editor.dataset.mode === 'clone'
    ? editor.dataset.constituency
  : $('constituency').selectedOptions[0]?.dataset.name;
  const clientName = $('client-name').value.trim();
  if (!constituency || !clientName) return;
  const suggestion = await request('keys/suggest', {constituency, client_name: clientName});
  $('client-key').value = suggestion.key;
  if (editor.dataset.mode === 'add' || editor.dataset.mode === 'clone') $('client-password').value = suggestion.password;
}

function scheduleSecrets() {
  clearTimeout(suggestTimer);
  suggestTimer = setTimeout(() => generateSecrets().catch(() => {}), 300);
}

function openEditor(mode, client) {
  editor.hidden = false;
  editor.dataset.mode = mode;
  editor.dataset.id = client?._id || '';
  editor.dataset.constituency = client?.constituency?.name_en || client?.constituency?.name_hi || '';
  $('client-form').reset();
  $('banner-preview').hidden = true;
  $('client-expiry').value = client?.expires_at?.slice(0, 10) || defaultExpiry();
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
    $('client-password').value = '';
    $('client-password').placeholder = '';
    if (client.adv_banner_enabled) {
      $('banner-preview').hidden = false;
      $('banner-preview').src = '/api/v1/admin/clients/' + client._id + '/media/banner';
    }
  }
  note('');
  editor.scrollIntoView({behavior: 'smooth', block: 'start'});
  if (mode !== 'edit') scheduleSecrets();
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
$('copy-result').onclick = async () => {
  const text = [$('result-key').textContent, $('result-password').textContent].filter(Boolean).join('\n');
  if (text) await navigator.clipboard.writeText(text);
};
$('client-name').addEventListener('input', scheduleSecrets);
$('constituency').onchange = scheduleSecrets;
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
  save.disabled = true;
  note('Saving…');
  try {
    const mode = editor.dataset.mode || 'add';
    if ((mode === 'add' || mode === 'clone') && (!$('client-key').value.trim() || !$('client-password').value.trim())) await generateSecrets();
    const parent = $('constituency').value;
    if (mode !== 'clone' && !parent) throw new Error('422');
    const payload = {
      client_name: $('client-name').value.trim(),
      expires_at: endOfDay($('client-expiry').value),
      campaign_title: $('client-header').value.trim(),
      helpline: $('client-helpline').value.trim(),
      subscription_key: $('client-key').value.trim(),
      password: $('client-password').value
    };
    const original = known.get(editor.dataset.id);
    let result;
    if (mode === 'edit') {
      if (!payload.password) delete payload.password;
      if (payload.subscription_key === original?.subscription_key) delete payload.subscription_key;
      if (parent && String(original?.vidhan_sabha_id || '') !== String(parent)) payload.parent = parent;
      result = await request('clients/' + editor.dataset.id + '/profile', payload);
    } else if (mode === 'clone') {
      result = await request('clients/' + editor.dataset.id + '/clone', payload);
    } else {
      result = await request('clients', {...payload, parent});
    }
    const clientId = result.id || editor.dataset.id;
    if ($('banner-file').files[0]) await uploadBanner(clientId, $('banner-file').files[0]);
    if (result.key || result.password) {
      $('client-result').hidden = false;
      $('result-key').textContent = 'Key: ' + (result.key || payload.subscription_key);
      $('result-password').textContent = result.password ? 'Password: ' + result.password : '';
    }
    editor.hidden = true;
    note('');
    await loadClients();
  } catch {
    fail();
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