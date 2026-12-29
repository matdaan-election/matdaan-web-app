(() => {
  const screens = {
    home: ['Dashboard', 'डैशबोर्ड', 'house'],
    search: ['Search', 'खोज', 'address-book'],
    lists: ['Polling parts', 'मतदान भाग', 'map'],
    report: ['Reports', 'रिपोर्ट', 'chart-bar']
  };
  let screen = 'home';
  const format = new Intl.NumberFormat('en-IN');
  const tag = (name, text) => Object.assign(document.createElement(name), {textContent: text});
  function navigate(next, focus = true) {
    if (!screens[next]) return;
    screen = next;
    const showBanner = next === 'home' || next === 'search';
    $('site-header').classList.toggle('dashboard-header', showBanner);
    $('dashboard-banner').hidden = !showBanner;
    document.querySelectorAll('[data-view]').forEach(panel => { panel.hidden = panel.dataset.view !== next; });
    for (const button of $('workspace-nav').children) {
      if (button.dataset.go === next) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    }
    $('page-title').textContent = screens[next][$('nav-language').value === 'hi' ? 1 : 0];
    $('page-context').textContent = next === 'home' && pack?.banner ? constituencyLine(pack) : '';
    if (focus && next === 'search' && pack?.remote) runSearch();
    if (focus) {
      window.scrollTo(0, 0);
      $('page-title').focus({preventScroll: true});
    }
  }
  for (const [key, [name, hindi, symbol]] of Object.entries(screens)) {
    const button = tag('button', '');
    button.type = 'button';
    button.dataset.go = key;
    button.setAttribute('aria-label', name + ' / ' + hindi);
    const icon = tag('i', '');
    icon.className = 'fa-regular fa-' + symbol;
    icon.setAttribute('aria-hidden', 'true');
    button.append(icon, tag('strong', name));
    $('workspace-nav').append(button);
  }
  $('app').addEventListener('click', event => {
    const target = event.target.closest('[data-go]');
    if (target) navigate(target.dataset.go);
  });
  function stationList() {
    const query = norm($('station-query').value);
    const list = $('station-list');
    list.replaceChildren();
    const parts = (pack?.parts || []).filter(p =>
      norm([p.part_no, p.polling_station_name, p.polling_station_address].join(' ')).includes(query));
    for (const part of parts) {
      const button = tag('button', '');
      button.className = 'station-row';
      const label = tag('span', '');
      label.append(tag('b', 'Part / भाग ' + part.part_no), tag('small', part.polling_station_name || ''));
      button.append(actionIcon('map'), label, actionIcon('circle-right'));
      button.onclick = () => {
        $('reset-filters').click();
        $('filter-part').value = String(part.part_no);
        navigate('search');
        runSearch();
      };
      list.append(button);
    }
    if (!parts.length) list.append(tag('p', 'No matching parts / कोई भाग नहीं मिला'));
  }
  function render() {
    const parts = pack?.parts || [];
    const selected = $('filter-part').value;
    $('filter-part').replaceChildren(new Option('All parts / सभी भाग', ''));
    const total = parts.reduce((n, p) => n + (p.total_voters || 0), 0);
    const addresses = parts.filter(part => part.polling_station_address?.trim()).length;
    $('address-coverage').textContent = addresses + ' / ' + parts.length + ' parts have a station address · केंद्र का पता उपलब्ध';
    $('dash-total').textContent = format.format(total);
    $('dash-parts').textContent = format.format(parts.length);
    $('hero-name').textContent = pack?.client_name || 'Matdaan';
    $('hero-area').textContent = constituencyLine(pack || {});
    const report = $('report-list');
    report.replaceChildren();
    for (const part of parts) {
      $('filter-part').add(new Option(String(part.part_no), String(part.part_no)));
      const row = tag('article', '');
      const label = tag('div', '');
      label.append(tag('b', 'Part / भाग ' + part.part_no), tag('span', format.format(part.total_voters || 0)));
      const bar = document.createElement('progress');
      bar.max = total || 1;
      bar.value = part.total_voters || 0;
      bar.setAttribute('aria-label', 'Part ' + part.part_no);
      row.append(label, tag('small', part.polling_station_name || ''), bar);
      const summary = part.workbook_summary;
      if (summary) {
        const labels = summaryFields.filter(([key]) => Number.isInteger(summary[key]))
          .map(([key, label]) => label + ' ' + format.format(summary[key]));
        if (labels.length) row.append(tag('small', 'Workbook · ' + labels.join(' · ')));
      }
      report.append(row);
    }
    $('filter-part').value = parts.some(p => String(p.part_no) === selected) ? selected : '';
    if (!parts.length) report.append(tag('p', 'No assigned polling parts / कोई भाग आवंटित नहीं है'));
    $('export-summary').disabled = !parts.length;
    stationList();
    navigate(screen, false);
  }
  for (const button of document.querySelectorAll('[data-report]')) {
    button.onclick = () => {
      for (const peer of document.querySelectorAll('[data-report]')) {
        const selected = peer === button;
        peer.setAttribute('aria-pressed', String(selected));
        $('report-' + peer.dataset.report).hidden = !selected;
      }
    };
  }
  $('station-query').oninput = stationList;
  const summaryFields = [
    ['registered', 'Registered'], ['male', 'Male'], ['female', 'Female'], ['other', 'Other'],
    ['age_18_25', '18–25'], ['age_26_40', '26–40'], ['age_41_60', '41–60'],
    ['age_61_plus', '61+'], ['families', 'Families']
  ];
  $('export-summary').onclick = () => {
    const rows = [['Part', 'Imported voters', ...summaryFields.map(([, label]) => 'Workbook ' + label)]];
    for (const part of pack?.parts || []) {
      rows.push([Number(part.part_no), Number(part.total_voters || 0),
        ...summaryFields.map(([key]) => part.workbook_summary?.[key] ?? '')]);
    }
    const url = URL.createObjectURL(new Blob([rows.map(row => row.join(',')).join('\r\n')], {type:'text/csv;charset=utf-8'}));
    const link = Object.assign(document.createElement('a'), {href:url, download:'matdaan-part-summary.csv'});
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  function updateLabels() {
    const column = $('nav-language').value === 'hi' ? 1 : 0;
    for (const button of $('workspace-nav').children) {
      button.querySelector('strong').textContent = screens[button.dataset.go][column];
    }
  }
  try { $('nav-language').value = localStorage.getItem('matdaan-nav-language') || 'en'; } catch {}
  $('nav-language').onchange = () => {
    try { localStorage.setItem('matdaan-nav-language', $('nav-language').value); } catch {}
    updateLabels();
    navigate(screen, false);
  };
  updateLabels();
  const scheme = matchMedia('(prefers-color-scheme: dark)');
  function applyTheme() {
    const setting = $('appearance').value;
    document.body.classList.toggle('night', setting === 'dark' || (setting === 'system' && scheme.matches));
  }
  try { $('appearance').value = localStorage.getItem('matdaan-appearance') || 'light'; } catch {}
  $('appearance').onchange = () => {
    try { localStorage.setItem('matdaan-appearance', $('appearance').value); } catch {}
    applyTheme();
  };
  scheme.addEventListener('change', applyTheme);
  applyTheme();
  $('quick-settings').onclick = () => $('settings-dialog').showModal();
  $('settings-sync').onclick = () => { $('settings-dialog').close(); $('refresh-data').click(); };
  document.addEventListener('matdaan-directory', render);
  document.addEventListener('matdaan-close', () => {
    screen = 'home';
    $('station-query').value = '';
    for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  });
  if (pack && !$('app').hidden) render();
})();
