'use strict';
// Log tab: run log per day (GET /api/log, /api/log/:day), newest entry first.

const LOG_EVENT = {
  start: 'started', step: 'step', queued: 'waits (TX)', warning: 'warning', abort: 'aborted', rollback: 'rolled back',
  'error-chain': 'error chain', 'error-chain-done': 'error chain done', end: 'end', 'internal-error': 'internal error',
  bank: 'bank switched', override: 'TX override', 'snapshot-save': 'snapshot saved', 'snapshot-delete': 'snapshot deleted',
  'flex-rule': 'Flex rule fired', 'flex-rules': 'Flex rules switched', 'flex-rule-skipped': 'Flex rule not switched on',
  'logger-rule': 'Logger rule fired', 'logger-rules': 'Logger rules switched', 'logger-rule-skipped': 'Logger rule not switched on',
  'flex-program': 'Flex rules follow a program', 'flex-service': 'Flex radio in / out of service', restore: 'backup restored',
  'device-offline': 'device offline', 'device-online': 'device back online', 'device-transport': 'device transport',
  'device-api': 'unknown device API',
  'schedule-missed': 'timetable: missed', 'schedule-failed': 'timetable: not pressed', countdown: 'countdown',
};
const LOG_SOURCE = { execute: 'via /execute', offline: 'offline chain', online: 'online chain', schedule: 'timetable', streamdeck: 'StreamDeck' };
const LOG_VIA = { 'http-fallback': 'WebSocket down, commands via HTTP fallback', ws: 'WebSocket back' };

class LogView {
  constructor() {
    $('logDay').addEventListener('change', () => this.#load($('logDay').value).catch((e) => Toast.show(e.message, 'err', 6000)));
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
      const ms = e.event === 'device-online' ? `was offline ${Math.round(e.ms / 1000)} s` : `${e.ms} ms`;
      const text = [e.step ? `step ${e.step}` : '', result, e.ms !== undefined && e.event !== 'start' ? ms : '',
        e.device ? `device ${e.device}${e.command ? ` ${e.command}` : e.bank !== undefined ? ` bank ${e.bank} = ${e.value}` : ''}` : '',
        e.override ? 'TX state overridden' : '', e.fallback ? 'via HTTP fallback' : '', LOG_VIA[e.via] || '', e.radio ? `radio ${e.radio}` : '', e.rule ? `rule ${e.rule}` : '',
        e.enabled !== undefined ? (e.enabled ? 'rules on' : 'rules off') : '', e.by ? `by ${e.by}` : '', e.tx ? `TX ${e.tx}` : '',
        e.version ? `API ${e.version}` : '', e.from ? `backup of ${new Date(e.from).toLocaleString()}` : '', LOG_SOURCE[e.source] || '',
        e.reason || '', e.detail || ''].filter(Boolean).join(' · ');
      const cls = e.event === 'abort' || result === 'failed' || e.event === 'internal-error' || e.event === 'device-offline' ? 'err'
        : ['warning', 'queued', 'rollback', 'override', 'device-api'].includes(e.event) || e.via === 'http-fallback' ? 'warn' : '';
      return el('tr', { className: cls }, el('td', { className: 'w1', textContent: new Date(e.t).toLocaleTimeString() }),
        el('td', { textContent: `${e.title || e.button || ''}${e.dry ? ' (test)' : ''}` }), el('td', { className: 'l', textContent: e.user || '' }),
        el('td', { textContent: LOG_EVENT[e.event] || e.event }), el('td', { className: 'br', textContent: text }));
    }));
  }
}
