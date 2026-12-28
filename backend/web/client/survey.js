// Only explicit drafts are stored on this device. A confirmed save clears the draft.
async function surveyDraft(key, operation, value) {
  const database = await db();
  try {
    return await new Promise((resolve, reject) => {
      const tx = database.transaction('surveyDrafts', operation === 'get' ? 'readonly' : 'readwrite');
      const store = tx.objectStore('surveyDrafts');
      const request = operation === 'put' ? store.put(value, key) : store[operation](key);
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
  } finally { database.close(); }
}

function voterSurvey(id, clientId, cachedFields) {
  const panel = document.createElement('form');
  panel.className = 'survey-panel';
  panel.innerHTML = '<h3><i class="fa-regular fa-clipboard" aria-hidden="true"></i> Survey / सर्वेक्षण</h3>' +
    '<fieldset disabled><legend>Add a response / नया उत्तर</legend><div class="survey-options"></div>' +
    '<label class="survey-consent"><input type="checkbox" required> The voter voluntarily agreed to save this response.</label></fieldset>' +
    '<p role="status" aria-live="polite"></p><div class="survey-actions"><button type="submit" disabled>Save survey / सहेजें</button>' +
    '<button type="button" class="secondary" hidden>Refresh survey</button></div><details hidden><summary>Recent responses</summary><ol></ol></details>';
  const fields = panel.querySelector('fieldset');
  const status = panel.querySelector('[role=status]');
  const [save, reload] = panel.querySelectorAll('button');
  const options = panel.querySelector('.survey-options');
  const history = panel.querySelector('details');
  const key = [clientId, id];
  const path = '/voters/' + encodeURIComponent(id) + '/survey?client=' + encodeURIComponent(clientId);
  let permitted = cachedFields || [];
  let draft;
  function busy(value) { fields.disabled = save.disabled = value; }
  function renderFields() {
    options.replaceChildren();
    const flags=document.createElement('div');
    flags.className='survey-tiles';
    const more=document.createElement('details');
    more.className='survey-more';
    const summary=document.createElement('summary');
    summary.textContent='More details / अधिक जानकारी';
    more.append(summary);
    const sections=new Map();
    function section(parent,title){
      const group=document.createElement('fieldset');
      const legend=document.createElement('legend');
      legend.textContent=title;
      group.append(legend);parent.append(group);
      return group;
    }
    const support=permitted.find(f=>f.name==='support_status');
    if(support){
      const group=section(options,'Support status / समर्थन स्थिति');
      const tiles=document.createElement('div');tiles.className='survey-tiles';
      tiles.classList.add('support-options');
      for(const value of support.options){
        const label=document.createElement('label');
        const radio=document.createElement('input');
        label.dataset.support = value.toLowerCase();
        radio.name=support.name;radio.type='radio';radio.value=value;
        radio.checked=draft?.answers[support.name]===value;
        label.append(radio,actionIcon({Supporter:'thumbs-up',Neutral:'square-minus',Opposed:'thumbs-down'}[value]),document.createTextNode(value));
        tiles.append(label);
      }
      const clear=document.createElement('button');
      clear.type='button';clear.className='secondary';clear.textContent='Clear choice';
      clear.onclick=()=>{for(const input of tiles.querySelectorAll('input'))input.checked=false;fields.dispatchEvent(new Event('input'));};
      group.append(tiles,clear);
    }
    const icons={reported_shifted:'map',reported_deceased:'circle-xmark',slip_printed:'file-lines',vip:'star',voted:'circle-check'};
    if(permitted.some(f=>f.type==='checkbox'))section(options,'Flags / स्थिति').append(flags);
    for (const field of permitted.filter(f=>f!==support)) {
      const item = document.createElement('label');
      const input = document.createElement(field.type === 'textarea' ? 'textarea' : 'input');
      input.name = field.name;
      if (input.tagName === 'INPUT') input.type = field.type;
      if (field.type === 'tel') input.pattern = '[+]?[0-9\\s\\(\\)\\-]{6,20}';
      if (['text','textarea'].includes(field.type)) input.maxLength = field.type === 'textarea' ? 1000 : 160;
      const previous = draft?.answers[field.name];
      if (field.type === 'checkbox') {
        input.checked = previous === true;
        item.append(input,actionIcon(icons[field.name] || 'circle-check'),document.createTextNode(field.label));
        flags.append(item);
      } else {
        const title=field.type==='tel'?'Contact / संपर्क':'Personal information / व्यक्तिगत जानकारी';
        if(!sections.has(title))sections.set(title,section(more,title));
        input.value = previous || '';
        item.className = 'survey-field';item.append(document.createTextNode(field.label),input);
        sections.get(title).append(item);
      }
    }
    if(sections.size)options.append(more);
  }
  function showHistory(entries) {
    const list = history.querySelector('ol');
    list.replaceChildren();
    for (const entry of entries) {
      const item = document.createElement('li');
      const stamp = new Date(entry.created_at);
      const answers = permitted.filter(f=>entry.answers[f.name] !== undefined).map(f=>
        f.type === 'checkbox' ? f.label : f.label + ' · ' + entry.answers[f.name]);
      item.textContent = stamp.toLocaleString() + ' — ' + (answers.join(', ') || 'No answers provided');
      list.append(item);
    }
    history.hidden = !list.children.length;
  }
  async function load() {
    busy(true);
    status.classList.add("loading-line");
    reload.hidden = true;
    status.textContent = 'Loading survey…';
    try {
      draft = await surveyDraft(key, 'get');
      if (navigator.onLine) {
        const data = await api(path);
        permitted = data.fields;
        showHistory(data.history);
      }
      renderFields();
      if (!permitted.length) throw new Error();
      status.textContent = draft ? 'Draft saved on this device. Save online to sync.' : 'All survey fields are optional.';
      busy(false);
    } catch {
      status.textContent = 'Survey unavailable. Check your connection and refresh.';
      reload.hidden = false;
    } finally { status.classList.remove("loading-line"); }
  }
  reload.onclick = load;
  fields.oninput = () => { status.textContent = 'Unsaved response / उत्तर सहेजें'; };
  panel.onsubmit = async event => {
    event.preventDefault();
    const answers = {};
    for (const input of options.querySelectorAll('[name]')) {
      if(input.type==='radio' && !input.checked)continue;
      const value = input.type === 'checkbox' ? input.checked : input.value.trim();
      if (value) answers[input.name] = value;
    }
    const same = draft?.submission_id && JSON.stringify(draft.answers) === JSON.stringify(answers);
    draft = {submission_id:same ? draft.submission_id : crypto.randomUUID(), voluntary:true, answers};
    busy(true);
    status.classList.add("loading-line");
    let stored = false;
    try {
      await surveyDraft(key, 'put', draft);
      stored = true;
      if (!navigator.onLine) {
        status.textContent = 'Saved on this device. Open this survey and save online to sync.';
        return;
      }
      status.textContent = 'Saving response…';
      await api(path, draft);
      await surveyDraft(key,'delete');
      draft = null;
      panel.reset();
      await load();
      if(reload.hidden)status.textContent = 'Saved to server / नया उत्तर सहेजा गया';
    } catch(error) {
      if ([400,401,403,404,409].includes(error.status)) {
        status.textContent = 'Response could not be added. Refresh the survey and review the allowed fields.';
        reload.hidden = false;
      } else {
        status.textContent = stored ? 'Draft saved on this device. Save again when connected.' : 'Could not save the draft. Keep this page open and retry.';
      }
    } finally {status.classList.remove("loading-line");busy(!reload.hidden);}
  };
  load();
  return panel;
}
