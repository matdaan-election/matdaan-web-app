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

function voterSurvey(id, clientId) {
  const panel = document.createElement('form');
  panel.className = 'survey-panel';
  panel.innerHTML = '<h3><i class="fa-solid fa-clipboard-list" aria-hidden="true"></i> Survey / सर्वेक्षण</h3>' +
    '<fieldset disabled><legend>Field observations / स्थिति</legend><div class="survey-options"></div><label class="survey-consent"><input type="checkbox" required> The voter voluntarily provided these answers and agreed to save them.</label></fieldset>' +
    '<p role="status" aria-live="polite"></p><div class="survey-actions">' +
    '<button type="submit" disabled>Save survey / सहेजें</button>' +
    '<button type="button" class="secondary" hidden>Load latest survey</button></div>';
  const fields = panel.querySelector('fieldset');
  const status = panel.querySelector('[role=status]');
  const [save, reload] = panel.querySelectorAll('button');
  const options = panel.querySelector('.survey-options');
  for (const [name, label] of Object.entries({
    reported_shifted: 'Reported shifted / स्थान बदला',
    reported_deceased: 'Reported deceased / दिवंगत',
    slip_printed: 'Slip printed / पर्ची प्रिंट'
  })) {
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.name = name;
    const item = document.createElement('label');
    item.append(input, document.createTextNode(label));
    options.append(item);
  }
  const key = [clientId, id];
  const path = '/voters/' + encodeURIComponent(id) + '/survey?client=' + encodeURIComponent(clientId);
  let revision = 0;
  function busy(value) { fields.disabled = save.disabled = value; }
  function populate(data) {
    revision = data.revision;
    for (const input of options.querySelectorAll('input')) input.checked = Boolean(data.answers[input.name]);
  }
  async function load(discard = false) {
    busy(true);
    reload.hidden = true;
    status.textContent = 'Loading survey…';
    try {
      const draft = await surveyDraft(key, 'get');
      if (draft && !discard) {
        populate(draft);
        status.textContent = 'Draft saved on this device. Save online to sync.';
      } else if (navigator.onLine) {
        const data = await api(path);
        if (discard) await surveyDraft(key, 'delete');
        populate(data);
        status.textContent = revision ? 'Saved to server / सर्वेक्षण सहेजा गया' : 'New survey / नया सर्वेक्षण';
      } else if (discard) {
        throw new Error('offline');
      } else {
        status.textContent = 'Offline. You can save a new draft on this device.';
      }
      busy(false);
    } catch {
      status.textContent = 'Could not load the survey. Check your connection and try again.';
      reload.hidden = false;
    }
  }
  reload.onclick = () => load(true);
  fields.oninput = () => { status.textContent = 'Unsaved changes / बदलाव सहेजें'; };
  panel.onsubmit = async event => {
    event.preventDefault();
    busy(true);
    reload.hidden = true;
    const answers = Object.fromEntries([...options.querySelectorAll('input')].map(input => [input.name, input.checked]));
    const draft = {revision, answers, voluntary: true};
    let stored = false;
    try {
      await surveyDraft(key, 'put', draft);
      stored = true;
      if (!navigator.onLine) {
        status.textContent = 'Saved on this device. Open this survey and save online to sync.';
        return;
      }
      status.textContent = 'Saving survey…';
      const saved = await api(path, draft);
      revision = saved.revision;
      await surveyDraft(key, 'delete');
      status.textContent = 'Saved to server / सर्वेक्षण सहेजा गया';
    } catch (error) {
      if (error.status === 409) {
        status.textContent = 'A newer survey exists. Load the latest survey to replace this local draft, then review your changes.';
        reload.hidden = false;
      } else if ([401, 403, 404].includes(error.status)) {
        status.textContent = 'Survey unavailable. Check your subscription and refresh the directory.';
      } else {
        status.textContent = stored ? 'Draft saved on this device. Save again when connected.' : 'Could not save. Keep this survey open and try again.';
      }
    } finally { busy(false); }
  };
  load();
  return panel;
}
