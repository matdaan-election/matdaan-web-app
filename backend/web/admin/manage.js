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
