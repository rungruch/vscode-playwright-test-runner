(() => {
  const vscode = acquireVsCodeApi();
  const byId = (id) => document.getElementById(id);
  const post = (message) => vscode.postMessage(message);
  let state;
  const populate = (select, options, selected) => {
    const signature = JSON.stringify(options);
    if (select.dataset.options !== signature) {
      select.replaceChildren(...options.map(([value, label]) => {
        const option = document.createElement('option');
        option.value = value; option.textContent = label;
        return option;
      }));
      select.dataset.options = signature;
    }
    select.value = selected;
  };
  const render = (previous) => {
    if (!state) { return; }
    if (byId('config')) {
      populate(byId('config'), [['', 'All configs'], ...state.browse.configs.map((config) =>
        [config.id, `${state.workspaces.length > 1 ? `${config.folder} / ` : ''}${config.label}${config.error ? ' — Discovery failed' : config.refreshing ? ' — Discovering…' : ''}`])], state.browse.selectedTargetId ?? '');
      if (document.activeElement !== byId('search')) { byId('search').value = state.browse.query; }
      byId('count').textContent = `${state.browse.matching} / ${state.browse.total} tests`;
      return;
    }
    byId('scope').textContent = state.scope;
    byId('workspace').hidden = byId('workspace-label').hidden = !state.selectWorkspace;
    populate(byId('workspace'), state.workspaces.map((root) => [root.uri, root.name]), state.workspaceUri ?? '');
    for (const [key, value] of Object.entries(state.values)) {
      const input = byId(key);
      const changed = previous?.workspaceUri !== state.workspaceUri || previous?.values?.[key] !== value;
      if (input.type === 'checkbox') { input.checked = value; }
      else if (changed || input.tagName === 'SELECT'
        || (document.activeElement !== input && input.getAttribute('aria-invalid') !== 'true')) { input.value = String(value); }
      const custom = state.custom.includes(key);
      const traceUnavailable = key === 'companion.openTraceOnFailure' && !state.traceAvailable;
      input.disabled = !state.available || custom || traceUnavailable;
      if (input.tagName === 'SELECT') {
        const supported = key === 'updateSnapshots' ? state.supportsSnapshots : state.supportsSource;
        for (const option of input.options) { option.disabled = option.value !== 'config' && !supported; }
      }
      const note = input.closest('.control').querySelector('small');
      if (changed) { note.classList.remove('invalid'); input.removeAttribute('aria-invalid'); }
      if (!note.classList.contains('invalid')) {
        note.textContent = custom ? 'Configured through custom CLI arguments. Use Open Settings.'
          : traceUnavailable ? 'Requires managed result capture (sidebar.runsEnabled).'
            : (key === 'updateSnapshots' && !state.supportsSnapshots) || (key === 'updateSourceMethod' && !state.supportsSource)
              ? state.versionKnown ? 'Explicit choices require Playwright 1.50+.' : 'Checking Playwright version…' : '';
      }
    }
  };
  byId('config')?.addEventListener('change', (event) => post({ type: 'config', targetId: event.target.value }));
  byId('search')?.addEventListener('input', (event) => post({ type: 'search', query: event.target.value }));
  byId('workspace')?.addEventListener('change', (event) => post({ type: 'workspace', uri: event.target.value }));
  for (const control of document.querySelectorAll('[data-key]')) {
    const input = control.querySelector('input,select');
    const update = () => {
      const key = control.dataset.key;
      const value = input.type === 'checkbox' ? input.checked : input.value.trim();
      const workers = key.endsWith('workers');
      const valid = !workers || (key === 'companion.workers' && value === 'config')
        || (/^[1-9]\d*%?$/.test(value) && Number.isSafeInteger(Number(value.replace('%', '')))
          && (key !== 'flakeLab.workers' || !value.endsWith('%')));
      input.setAttribute('aria-invalid', String(!valid));
      const note = control.querySelector('small');
      note.classList.toggle('invalid', !valid);
      note.textContent = valid ? '' : key === 'flakeLab.workers' ? 'Use a positive integer.' : 'Use config, a positive integer, or a percentage such as 50%.';
      if (valid) { post({ type: 'setting', key, value }); }
    };
    input.addEventListener('change', update);
    if (input.type === 'text') {
      input.addEventListener('keydown', (event) => { if (event.key === 'Enter') { update(); } });
    }
  }
  for (const button of document.querySelectorAll('[data-action]')) {
    button.addEventListener('click', () => post({ type: 'action', action: button.dataset.action }));
  }
  window.addEventListener('message', (event) => {
    if (event.data.type === 'state') { const previous = state; state = event.data; render(previous); }
    else if (event.data.type === 'error') {
      const control = event.data.key && byId(event.data.key)?.closest('.control');
      if (control) { const note = control.querySelector('small'); note.textContent = event.data.message; note.classList.add('invalid'); control.querySelector('input,select').setAttribute('aria-invalid', 'true'); }
      else { byId('error').textContent = event.data.message; }
    }
  });
  post({ type: 'ready' });
})();
