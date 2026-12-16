'use strict';
// Recovery page (phase 10): shown when SSA² cannot start with its data. Lists data/backups, restores one after an
// admin login, then waits until the restarted SSA² answers and opens it.

const KIND_TEXT = {
  'pre-update': 'before an update', 'pre-restore': 'before a restore', 'pre-reset': 'before a reset',
  'pre-factory-reset': 'before a factory reset', 'pre-import': 'before an import', 'pre-clone': 'before a clone',
};
const REASON_TEXT = {
  newer: 'The data was written by a newer SSA² version. Install that version again, or restore the backup marked "matches".',
  invalid: 'A data file is not valid (the list below says where).',
  unreadable: 'A data file is damaged and cannot be read.',
};

class RecoveryPage {
  constructor() {
    this.chosen = null;
    $('recForm').addEventListener('submit', (e) => { e.preventDefault(); this.restore(); });
  }

  async load() {
    const s = await Api.get('/api/recovery');
    if (!s.recovery) { location.replace('/'); return; }
    $('recError').textContent = `${REASON_TEXT[s.error.reason] || ''} ${s.error.message}`.trim();
    $('recIssues').replaceChildren(...(s.error.issues || []).slice(0, 20).map((i) => el('li', { textContent: `${i.path}: ${i.message}` })));
    $('recVersion').textContent = `This is SSA² ${s.app.version}.`;
    const body = $('recList').tBodies[0];
    body.replaceChildren(...s.backups.map((b) => el('tr', {},
      el('td', {}, el('code', { textContent: b.name }), b.matching ? el('span', { className: 'b match', textContent: 'matches' }) : null),
      el('td', { textContent: `${KIND_TEXT[b.kind] || b.kind}${b.label ? ` (${b.label.replace('-', ' → ')})` : ''}` }),
      el('td', { textContent: new Date(b.createdAt).toLocaleString() }),
      el('td', {}, el('button', { className: 'x', textContent: 'Choose', onclick: () => this.choose(b.name) })))));
    $('recNone').hidden = s.backups.length > 0;
    const match = s.backups.find((b) => b.matching);
    if (match) this.choose(match.name);
  }

  async choose(name) {
    this.chosen = name;
    $('recRestore').hidden = false;
    $('recName').textContent = name;
    $('recMsg').textContent = '';
    $('recSummary').textContent = 'Checking…';
    try {
      const p = await Api.post('/api/recovery/preview', { name });
      $('recSummary').textContent = `SSA² ${p.app ? p.app.version : '?'}: ${p.devices} devices, ${p.flexRadios} Flex radios, `
        + `${p.buttons} buttons, ${p.groups} groups, ${p.users} users, ${p.tokens} tokens, ${p.snapshots.length} snapshots.`;
      $('recBtn').disabled = false;
    } catch (e) {
      $('recSummary').textContent = `This backup cannot be restored: ${e.message}`;
      $('recBtn').disabled = true;
    }
  }

  async restore() {
    if (this.busy) return; // a double click must not start a second restore
    this.busy = true;
    $('recBtn').disabled = true;
    const msg = $('recMsg');
    msg.className = 'msg';
    msg.textContent = 'Restoring…';
    try {
      await Api.post('/api/recovery/restore', { name: this.chosen, user: $('recUser').value, password: $('recPass').value });
    } catch (e) {
      msg.className = 'msg err';
      msg.textContent = e.message;
      this.busy = false;
      $('recBtn').disabled = false;
      return;
    }
    msg.textContent = 'Restored. SSA² is starting…';
    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      try {
        const h = await Api.get('/api/health');
        if (!h.recovery) { location.replace('/'); return; }
        if (i > 2) { location.reload(); return; } // started in recovery again (other data problem)
      } catch { /* restarting */ }
    }
    msg.className = 'msg err';
    msg.textContent = 'SSA² did not come back. Check its log.';
  }
}

new RecoveryPage().load().catch((e) => { $('recError').textContent = e.message; });
