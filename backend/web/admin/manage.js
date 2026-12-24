const status = document.querySelector('#admin-status');
const dashboardAdvanced = document.querySelector('#dashboard-advanced');
const dashPaths = ['states', 'cities', 'vidhan-sabhas', 'parts'];
const dashTitles = ['State / राज्य', 'District / जिला', 'Constituency / विधानसभा', 'Part / भाग (optional)'];
const dashRefs = [];
const dashTickets = [];

async function adminRequest(path, body, method) {
  const multipart = body instanceof FormData;
  const response = await fetch('/api/v1/admin/' + path, {
    method: method ?? (body ? 'POST' : 'GET'),
    cache: 'no-store',
    headers: body && !multipart ? {'Content-Type': 'application/json'} : {},
    body: multipart ? body : body ? JSON.stringify(body) : undefined
  });
  if (!response.ok) {
    let payload = null;
    try { payload = await response.json(); } catch { /* status only */ }
    const error = new Error(payload?.error || String(response.status));
    error.payload = payload;
    error.status = response.status;
    throw error;
  }
  const type = response.headers.get('content-type') || '';
  return type.includes('json') ? response.json() : null;
}
async function renderConstituencies() {
  const board = document.querySelector('#constituency-board');
  if (!board) return;
  const data = await adminRequest('constituencies');
  board.replaceChildren();
  if (!data.items.length) {
    board.append(node('p', 'No constituency saved yet. Use the Constituency tab: state, district, name, then the Excel file.'));
    return;
  }
  for (const row of data.items) {
    board.append(node('p', [row.name_hi || row.name_en, 'AC ' + row.ac_number, row.city, row.state, row.voters + ' voters', row.parts + ' parts'].filter(Boolean).join(' · ')));
  }
}

async function reloadDashboardScope() {
  await loadChain(null, dashPaths, dashTitles, dashRefs, 0, null);
  await renderConstituencies();
}

window.matdaanAdmin = {
  request: adminRequest,
  loadChildren(root, paths, titles, refs, depth, startParent) {
    return loadChain(root, paths, titles, refs, depth, startParent);
  },
  reloadDashboardScope
};

function node(tag, text) {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  return el;
}

function tab(name) {
  for (const panel of document.querySelectorAll('[data-panel]')) panel.hidden = panel.dataset.panel !== name;
  for (const btn of document.querySelectorAll('[data-tab]')) btn.setAttribute('aria-selected', String(btn.dataset.tab === name));
  if (name === 'clients' && window.matdaanClients?.refresh) {
    window.matdaanClients.refresh();
    window.matdaanClients.reloadConstituencies?.();
  }
  if (name === 'data' && window.matdaanData?.init) window.matdaanData.init();
}

for (const btn of document.querySelectorAll('[data-tab]')) btn.onclick = () => tab(btn.dataset.tab);

async function loadChain(root, paths, titles, refs, depth, parentIndex) {
  const i = depth;
  if (i >= paths.length) return;
  const ticket = (dashTickets[i] = (dashTickets[i] || 0) + 1);
  const parent = parentIndex != null && parentIndex >= 0 ? refs[parentIndex].value || null : (i ? refs[i - 1].value : null);
  for (let j = i; j < paths.length; j++) {
    if (j !== i) dashTickets[j] = (dashTickets[j] || 0) + 1;
    refs[j].replaceChildren(new Option(j === 3 ? 'Any part / सभी भाग' : 'Select / चुनें', ''));
    if (j === 3) refs[j].required = false;
  }
  if (i && !parent) return;
  let after = null;
  do {
    const params = new URLSearchParams();
    if (parent) params.set('parent', parent);
    if (after) params.set('after', after);
    const data = await adminRequest(paths[i] + '?' + params);
    if (dashTickets[i] !== ticket) return;
    if (i && refs[i - 1].value !== parent) return;
    for (const row of data.items) {
      const label = row.name_hi ?? row.name_en ?? String(row.part_no);
      refs[i].add(new Option(label, row._id));
    }
    after = data.next;
  } while (after);
}

function buildScope(root, paths, titles, refs, maxDepth) {
  root.replaceChildren();
  for (let i = 0; i < maxDepth; i++) {
    const label = node('label', titles[i]);
    const select = node('select');
    if (i === maxDepth - 1 && maxDepth === 4) select.required = false;
    else if (i < 2 && maxDepth === 2) select.required = true;
    else if (maxDepth === 4) select.required = i < 3;
    refs[i] = select;
    label.append(select);
    root.append(label);
    select.onchange = () => loadChain(root, paths, titles, refs, i + 1, null).catch(() => {
      status.textContent = 'Could not load locations.';
    });
  }
}

buildScope(document.querySelector('#dashboard-scope'), dashPaths, dashTitles, dashRefs, 4);

async function refreshMetrics() {
  status.textContent = '…';
  const params = new URLSearchParams();
  const keys = ['state_id', 'city_id', 'vidhan_sabha_id'];
  keys.forEach((k, i) => { if (dashRefs[i]?.value) params.set(k, dashRefs[i].value); });
  const counts = await adminRequest('analytics?' + params);
  renderMetrics(counts);
  status.textContent = '';
}

document.querySelector('#refresh-metrics').onclick = () => refreshMetrics().catch(() => {
  status.textContent = 'Dashboard unavailable.';
});
document.querySelector('#show-activity').onclick = async () => {
  try {
    const result = await adminRequest('audit');
    const list = node('ul');
    status.replaceChildren(list);
    for (const entry of result.items) list.append(node('li', entry.created_at + ' · ' + entry.action));
    if (!result.items.length) status.textContent = 'No recent activity.';
  } catch {
    status.textContent = 'Activity unavailable.';
  }
};

function advancedForm(title, fields, button, submit) {
  const box = node('details');
  box.append(node('summary', title));
  const form = node('form');
  box.append(form);
  for (const [key, label, type, options] of fields) {
    const wrap = node('label', label);
    const input = node(options ? 'select' : 'input');
    input.name = key;
    if (options) for (const [v, t] of options) input.add(new Option(t, v));
    else input.type = type || 'text';
    wrap.append(input);
    form.append(wrap);
  }
  form.append(node('button', button));
  dashboardAdvanced.append(box);
  form.onsubmit = async e => {
    e.preventDefault();
    status.textContent = '…';
    const btn = form.querySelector('button');
    btn.disabled = true;
    try {
      await submit(Object.fromEntries(new FormData(form)), form);
      status.textContent = 'Saved.';
    } catch {
      status.textContent = 'Request failed.';
    } finally {
      btn.disabled = false;
    }
  };
}

advancedForm('Change admin password', [
  ['current', 'Current password', 'password'],
  ['password', 'New password (16+ chars)', 'password']
], 'Update password', async data => {
  await adminRequest('auth/password', data);
  location.reload();
});

advancedForm('Add state / राज्य जोड़ें', [
  ['code', 'Code'],
  ['name_en', 'English name'],
  ['name_hi', 'Hindi name']
], 'Save state', async data => {
  await adminRequest('states', data);
  await loadChain(null, dashPaths, dashTitles, dashRefs, 0, null);
});

advancedForm('Add district / जिला जोड़ें', [
  ['name_en', 'English name'],
  ['name_hi', 'Hindi name']
], 'Save district', async data => {
  data.parent = dashRefs[0].value;
  await adminRequest('cities', data);
  if (dashRefs[0].value) await loadChain(null, dashPaths, dashTitles, dashRefs, 1, null);
});

document.addEventListener('matdaan-auth', () => {
  tab('dashboard');
  loadChain(null, dashPaths, dashTitles, dashRefs, 0, null)
    .then(() => Promise.all([refreshMetrics(), renderConstituencies()]))
    .catch(() => { status.textContent = 'Could not load locations.'; });
});
document.addEventListener('matdaan-clear', () => {
  status.textContent = '';
  tab('dashboard');
  dashRefs.forEach(s => s?.replaceChildren());
});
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
  if (client.access_url) actions.append(button('Copy access details', 'secondary', async () => {
    await navigator.clipboard.writeText(client.access_url + '\nKey: ' + client.subscription_key);
  }));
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

function openEditor(mode, client) {
  editor.hidden = false;
  editor.dataset.mode = mode;
  editor.dataset.id = client?._id || '';
  editor.dataset.constituency = client?.constituency?.name_en || client?.constituency?.name_hi || '';
  $('client-form').reset();
  $('banner-preview').hidden = true;
  $('credential-tools').hidden = mode !== 'edit';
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
$('copy-result').onclick = async () => {
  const text = $('result-link').textContent + '\n' + $('result-key').textContent;
  if (text) await navigator.clipboard.writeText(text);
};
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
      client_name: $('client-name').value.trim(),
      expires_at: endOfDay($('client-expiry').value),
      campaign_title: $('client-header').value.trim(),
      helpline: $('client-helpline').value.trim()
    };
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
      $('result-key').textContent = 'Key: ' + result.key;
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
