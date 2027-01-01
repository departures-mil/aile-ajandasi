/* Android model selection. Credentials are stored by the native bridge. */
(function () {
  'use strict';
  const models = [
    {id:'DeepSeek-V4.1-Flash-1214-UNCENSORED', vision:false},
    {id:'Qwen-4-35B-A3B-Abliterated', vision:true},
    {id:'Qwen-3.6-35B-A3B-Abliterated', vision:true}
  ];
  if (window.windowsModel) models.push({id:'vscode-local',vision:true});
  const native = () => window.windowsModel || window.Android;
  const account = () => localStorage.getItem('mobileModel.account') || 'default';
  const waiting = new Map();
  let sequence = 0;
  window.mobileModelResult = function (id, answer) {
    const finish = waiting.get(id);
    if (finish) finish(answer);
  };
  function selection(visual) {
    const saved = localStorage.getItem('mobileModel.selection');
    const selected = models.find(model => model.id === saved);
    if (saved != null && !selected) return undefined;
    if (visual && (!selected || !selected.vision)) return models[1];
    return selected || models[0];
  }
  function onlineAllowed(visual) {
    const saved = localStorage.getItem('mobileModel.selection');
    const consent = localStorage.getItem('mobileModel.allowOnline.mobileModel.selection');
    if (consent === 'yes' || consent === 'no') return consent === 'yes';
    return models.some(m => m.id === saved && m.id !== 'vscode-local' && (!visual || m.vision));
  }
  function available(visual) {
    const model = selection(visual);
    if (window.windowsModel) return !!model && (!visual || model.vision);
    return !!(onlineAllowed(visual) && model && native() && native().modelKeyHas && native().modelKeyHas(account()) && navigator.onLine && (!visual || model.vision) &&
      !FC.storage.get('update.localOnly', false));
  }
  function card(description, visual) {
    const lang = FC.i18n.lang();
    const hint = {tr:'DeepSeek ve Qwen 4 için WireGuard tünelini açın.', en:'Enable the WireGuard tunnel for DeepSeek and Qwen 4.', ar:'فعّل نفق WireGuard لخدمتي DeepSeek وQwen 4.'};
    const box = FC.ui.card({title:'VS Code · api.blackrock.build', desc:description + ' ' + (hint[lang] || hint.en)});
    const login = FC.ui.el('input', {type:'text', value:account(), maxlength:200, placeholder:'Account'});
    login.onchange = () => { localStorage.setItem('mobileModel.account', login.value.trim() || 'default'); input.value = ''; };
    const select = document.createElement('select');
    const offline = {tr:'Cihazda işle', en:'Process on device', ar:'المعالجة على الجهاز'};
    select.add(new Option(offline[lang] || offline.en, ''));
    models.filter(m => !visual || m.vision).forEach(m => select.add(new Option(m.id, m.id)));
    select.value = (selection(visual) || {}).id || '';
    const input = FC.ui.el('input', {type:'password', autocomplete:'off', placeholder:'API key', dir:'ltr'});
    input.disabled = !select.value || select.value === 'vscode-local';
    select.onchange = () => {
      input.value = ''; input.disabled = !select.value || select.value === 'vscode-local';
      localStorage.setItem('mobileModel.selection', select.value);
      permission.onchange();
    };
    input.onchange = () => { if (input.value.trim() && native().modelKeySave(account(), input.value.trim())) input.value = ''; };
    const permission = FC.ui.el('input', {type:'checkbox'});
    permission.checked = onlineAllowed(visual);
    permission.onchange = () => localStorage.setItem('mobileModel.allowOnline.mobileModel.selection', permission.checked ? 'yes' : 'no');
    const labels = {tr:'Bu işlev için çevrimiçi işlemeye izin ver',en:'Allow online processing for this feature',ar:'السماح بالمعالجة عبر الإنترنت لهذه الميزة'};
    box.append(select, login, input, FC.ui.el('label', null, [permission, labels[lang] || labels.en]));
    if (!visual && window.LanCore) {
      const wifi = FC.ui.el('input', {type:'checkbox'});
      wifi.checked = window.LanCore.translationAllowed();
      wifi.onchange = () => window.LanCore.setTranslationAllowed(wifi.checked);
      const label = {tr:'Eşleşmiş Wi-Fi cihazlarıyla yerel Qwen çevirisine izin ver',en:'Allow local Qwen translation with paired Wi-Fi devices',ar:'السماح بالترجمة المحلية عبر Qwen مع الأجهزة المقترنة'};
      box.append(FC.ui.el('label', null, [wifi, label[lang] || label.en]));
    }
    return box;
  }
  async function request(messages, visual, trace, progress, active = () => true) {
    const originalAccount = account(), originalModel = selection(visual)?.id;
    function read(reply, model, online) {
      if (!active() || (trace && online && (!onlineAllowed(visual) || !navigator.onLine ||
          FC.storage.get('update.localOnly', false) || originalAccount !== account() ||
          originalModel !== selection(visual)?.id))) throw Error('OFFLINE');
      const data = JSON.parse(reply);
      if (trace && data.choices[0].finish_reason === "length") throw Error("Incomplete translation");
      const value = data.choices[0].message.content;
      if (trace) trace(String(data.model || model), online);
      return value;
    }
    if (window.windowsModel && selection()) {
      const selected = selection(visual);
      const send = model => window.windowsModel.request(account(),JSON.stringify({model,messages,temperature:0}));
      let reply;
      if (onlineAllowed(visual) && selected.id !== 'vscode-local' && (!visual || selected.vision) && native().modelKeyHas(account()) && navigator.onLine && !FC.storage.get('update.localOnly',false)) { if (progress) progress(selected.id, true); reply = await send(selected.id); }
      const online = !!reply;
      if (!reply && active()) { if (progress) progress('VS Code yerel', false); reply = await send('vscode-local'); }
      if (!reply) throw Error('OFFLINE');
      return read(reply, online ? selected.id : 'VS Code yerel', online);
    }
    const candidates = [originalModel];
    if (trace && !visual && originalModel !== models[1].id) candidates.push(models[1].id);
    for (const model of candidates) {
      if (!active() || !available(visual) || originalAccount !== account() || originalModel !== selection(visual)?.id) break;
      try {
        const response = await androidRequest(model, messages, progress);
        if (trace) {
          const choice = JSON.parse(response).choices[0];
          const rows = JSON.parse(choice.message.content);
          if (choice.finish_reason === 'length' || !Array.isArray(rows) || rows.length !== 1 ||
              typeof rows[0] !== 'string' || !rows[0].trim() ||
              JSON.stringify([rows[0].trim()]) === messages[messages.length - 1].content) continue;
        }
        return read(response, model, true);
      } catch { /* Continue with the next permitted translation provider. */ }
    }
    throw Error('OFFLINE');
  }
  async function androidRequest(model, messages, progress) {
    const body = JSON.stringify({model, messages, temperature:0});
    const id = String(++sequence);
    if (progress) progress(model, true);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => window.mobileModelResult(id, ''), 25000);
      waiting.set(id, answer => {
        clearTimeout(timer); waiting.delete(id);
        if (answer) resolve(answer); else reject(new Error('OFFLINE'));
      });
      try { native().modelRequest(id, account(), body); }
      catch (error) { window.mobileModelResult(id, ''); }
    });
  }
  function agent(app) {
    return {
      ai: () => available(false) ? {provider:'vscode', model:selection().id, key:'native'} : null,
      fetch: async (url, options) => {
        if (url !== 'https://api.openai.com/v1/chat/completions') return fetch(url, options);
        const own = FC.agent.summary().apps[app] || {};
        const counters = {minutes:Number(own.w)||0, sessions:Number(own.ses)||0, errors:Number(own.err)||0};
        const content = await request([{role:'user', content:'Give short productivity suggestions in ' + FC.i18n.lang() +
          ' as a JSON array of strings. App usage counts: ' + JSON.stringify(counters)}], false);
        return {ok:true, json:async () => ({choices:[{message:{content}}]})};
      }
    };
  }
  window.MobileModel = {available, card, request, agent, selection};
})();
