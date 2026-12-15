'use strict';
// Log tab: run log per day (GET /api/log, /api/log/:day), newest entry first.

const LOG_EVENT = {
  start: 'started', step: 'step', queued: 'waits (TX)', warning: 'warning', abort: 'aborted', rollback: 'rolled back',
  'error-chain': 'error chain', 'error-chain-done': 'error chain done', end: 'end', 'internal-error': 'internal error',
  bank: 'bank switched', override: 'TX override', 'snapshot-save': 'snapshot saved', 'snapshot-delete': 'snapshot deleted',
  'flex-rule': 'Flex rule fired', 'flex-rules': 'Flex rules switched', restore: 'backup restored',
};

class LogView {
  constructor() {
    $('logDay').addEventListener('change', () => this.#load($('logDay').value));
    $('logRefresh').addEventListener('click', () => this.show());
  }

  async show() {
    try {
      const { days } = await Api.get('/api/log');
      const sorted = [...days].sort().reverse();
      const keep = sorted.includes($('logDay').value) ? $('logDay').value : sorted[0];
      $('logDay').replaceChildren(...sorted.map((d) => opt(d, d, d === keep)));
      $('logEmpty').hidden = sorted.length > 0;
      if (keep) await this.#load(keep);
      else $('logRows').replaceChildren();
    } catch (e) {
      Toast.show(e.message, 'err');
    }
  }

  async #load(day) {
    const { entries } = await Api.get(`/api/log/${day}`);
    $('logRows').replaceChildren(...[...entries].reverse().map((e) => {
      const result = e.result || e.kind || '';
      const text = [e.step ? `step ${e.step}` : '', result, e.ms !== undefined && e.event !== 'start' ? `${e.ms} ms` : '',
        e.device ? `device ${e.device}${e.command ? ` ${e.command}` : e.bank !== undefined ? ` bank ${e.bank} = ${e.value}` : ''}` : '',
        e.override ? 'TX state overridden' : '', e.radio ? `radio ${e.radio}` : '', e.rule ? `rule ${e.rule}` : '',
        e.enabled !== undefined ? (e.enabled ? 'rules on' : 'rules off') : '', e.by ? `by ${e.by}` : '', e.tx ? `TX ${e.tx}` : '',
        e.from ? `backup of ${new Date(e.from).toLocaleString()}` : '', e.source === 'execute' ? 'via /execute' : '',
        e.reason || '', e.detail || ''].filter(Boolean).join(' · ');
      const cls = e.event === 'abort' || result === 'failed' || e.event === 'internal-error' ? 'err'
        : e.event === 'warning' || e.event === 'queued' || e.event === 'rollback' || e.event === 'override' ? 'warn' : '';
      return el('tr', { className: cls }, el('td', { className: 'w1', textContent: new Date(e.t).toLocaleTimeString() }),
        el('td', { textContent: `${e.title || e.button || ''}${e.dry ? ' (test)' : ''}` }), el('td', { className: 'l', textContent: e.user || '' }),
        el('td', { textContent: LOG_EVENT[e.event] || e.event }), el('td', { className: 'br', textContent: text }));
    }));
  }
}
