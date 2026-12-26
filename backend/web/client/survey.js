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
  panel.innerHTML = '<h3><i class="fa-solid fa-clipboard-list" aria-hidden="true"></i> Survey / सर्वेक्षण</h3>' +
    '<fieldset disabled><legend>Add a response / नया उत्तर</legend><div class="survey-options"></div>' +
    '<label class="survey-consent"><input type="checkbox" required> The voter voluntarily provided these answers and agreed to save them.</label></fieldset>' +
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
    for (const field of permitted) {
      const item = document.createElement('label');
      const input = document.createElement(field.type === 'select' || field.type === 'textarea' ? field.type : 'input');
      input.name = field.name;
      if (input.tagName === 'INPUT') input.type = field.type;
      if (field.type === 'select') input.append(new Option('Choose…',''), ...field.options.map(option=>new Option(option)));
      if (field.type === 'tel') input.pattern = '[+]?[0-9\\s\\(\\)\\-]{6,20}';
      if (['text','textarea'].includes(field.type)) input.maxLength = field.type === 'textarea' ? 1000 : 160;
      const previous = draft?.answers[field.name];
      if (field.type === 'checkbox') {
        input.checked = previous === true;
        item.append(input, document.createTextNode(field.label));
      } else {
        input.value = previous || '';
        item.className = 'survey-field';item.append(document.createTextNode(field.label),input);
      }
      options.append(item);
    }
  }
  function showHistory(entries) {
    const list = history.querySelector('ol');
    list.replaceChildren();
    for (const entry of entries) {
      const item = document.createElement('li');
      const stamp = new Date(entry.created_at);
      const answers = permitted.filter(f=>entry.answers[f.name] !== undefined).map(f=>
        f.type === 'checkbox' ? f.label : f.label + ' · ' + entry.answers[f.name]);
      item.textContent = stamp.toLocaleString() + ' — ' + answers.join(', ');
      list.append(item);
    }
    history.hidden = !list.children.length;
  }
  async function load() {
    busy(true);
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
      status.textContent = draft ? 'Draft saved on this device. Save online to sync.' : 'Only fill in answers the voter gives.';
      busy(false);
    } catch {
      status.textContent = 'Survey unavailable. Check your connection and refresh.';
      reload.hidden = false;
    }
  }
  reload.onclick = load;
  fields.oninput = () => { status.textContent = 'Unsaved response / उत्तर सहेजें'; };
  panel.onsubmit = async event => {
    event.preventDefault();
    const answers = {};
    for (const input of options.querySelectorAll('[name]')) {
      const value = input.type === 'checkbox' ? input.checked : input.value.trim();
      if (value) answers[input.name] = value;
    }
    if (!Object.keys(answers).length) {status.textContent='Enter an answer before saving.';return;}
    const same = draft?.submission_id && JSON.stringify(draft.answers) === JSON.stringify(answers);
    draft = {submission_id:same ? draft.submission_id : crypto.randomUUID(), voluntary:true, answers};
    busy(true);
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
    } finally {busy(!reload.hidden);}
  };
  load();
  return panel;
}
