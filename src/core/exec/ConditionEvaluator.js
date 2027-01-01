'use strict';
const { pinsOf } = require('../shared/StepText');

const OPS = {
  eq: (a, b) => a === b, ne: (a, b) => a !== b, lt: (a, b) => a < b, gt: (a, b) => a > b,
  le: (a, b) => a <= b, ge: (a, b) => a >= b,
};
const SIGN = { eq: '=', ne: '≠', lt: '<', gt: '>', le: '≤', ge: '≥' };

/** Reads `a.b[0].c` (optionally `$.a.b`) from parsed JSON; undefined when a part is missing. */
function jsonPath(doc, path) {
  let cur = doc;
  const re = /([A-Za-z_][\w-]*)|\[(\d+)\]/g;
  const p = path.replace(/^\$\./, '');
  for (let m = re.exec(p); m; m = re.exec(p)) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = m[1] !== undefined ? cur[m[1]] : cur[Number(m[2])];
  }
  return cur;
}

const show = (v) => (typeof v === 'string' ? `"${v}"` : JSON.stringify(v));

/**
 * Evaluates the conditions of a check (all must hold, AND) against one sample of its source:
 * HTTP {status, text}, DC3 {value, waiting} (bank value from the live status; mask of the relays that go on later), Flex {txHz, mode, tx},
 * ping {reply}.
 * The first failing condition gives the reason. Data shapes: architecture.md "Data model".
 */
class ConditionEvaluator {
  /** @returns {{ok:boolean, reason:string}} */
  evaluate(conditions, sample) {
    let json;
    let jsonError = null;
    const parsed = () => {
      if (json === undefined && jsonError === null) {
        try {
          json = JSON.parse(sample.text);
        } catch (e) {
          jsonError = 'answer is not JSON';
        }
      }
      return json;
    };
    for (const c of conditions) {
      const reason = this.#one(c, sample, parsed, () => jsonError);
      if (reason) return { ok: false, reason };
    }
    return { ok: true, reason: '' };
  }

  /** @returns {string} empty when the condition holds, else why not */
  #one(c, sample, parsed, jsonError) {
    switch (c.kind) {
      case 'status':
        if (c.op === '2xx') return sample.status >= 200 && sample.status < 300 ? '' : `status ${sample.status} is not 2xx`;
        return sample.status === c.value ? '' : `status ${sample.status}, expected ${c.value}`;
      case 'json': {
        const doc = parsed();
        if (jsonError()) return jsonError();
        const actual = jsonPath(doc, c.path);
        if (actual === undefined) return `${c.path} is missing in the answer`;
        return this.#compare(actual, c.op, c.value) ? '' : `${c.path} = ${show(actual)}, expected ${SIGN[c.op]} ${show(c.value)}`;
      }
      case 'text': {
        const t = sample.text;
        if (c.op === 'contains') return t.includes(c.value) ? '' : `answer does not contain "${c.value}"`;
        if (c.op === 'equals') return t === c.value ? '' : `answer is not "${c.value}"`;
        return new RegExp(c.value).test(t) ? '' : `answer does not match /${c.value}/`;
      }
      case 'pin':
        if (!Number.isInteger(sample.value)) return 'bank status is not known';
        if (sample.waiting & (1 << c.pin)) return `pin ${c.pin} goes on later`; // neither on nor off
        return Boolean(sample.value & (1 << c.pin)) === c.on ? '' : `pin ${c.pin} is ${c.on ? 'off' : 'on'}`;
      case 'bankValue':
        if (!Number.isInteger(sample.value)) return 'bank status is not known';
        if (sample.waiting) return `bank value ${sample.value} is not final, relay ${pinsOf(sample.waiting).join(', ')} goes on later`;
        return OPS[c.op](sample.value, c.value) ? '' : `bank value ${sample.value}, expected ${SIGN[c.op]} ${c.value}`;
      case 'txFreq':
        if (!Number.isInteger(sample.txHz)) return 'TX frequency is not known';
        return sample.txHz >= c.minHz && sample.txHz <= c.maxHz ? '' : `TX frequency ${sample.txHz} Hz is outside ${c.minHz}-${c.maxHz}`;
      case 'mode':
        return sample.mode === c.value ? '' : `mode is ${sample.mode}, expected ${c.value}`;
      case 'reply':
        if (typeof sample.reply !== 'boolean') return 'ping result is not known';
        if (sample.reply === c.on) return '';
        return c.on ? 'no answer to ping' : 'still answers ping';
      case 'txOff':
        return sample.tx ? 'radio is transmitting' : '';
      default:
        return `unknown condition "${c.kind}"`;
    }
  }

  /** eq/ne compare numbers numerically and text as text; lt..ge need a number on both sides. */
  #compare(actual, op, expected) {
    if (typeof expected === 'number') {
      const n = typeof actual === 'number' ? actual : (typeof actual === 'string' && actual.trim() !== '' ? Number(actual) : NaN);
      return Number.isFinite(n) && OPS[op](n, expected);
    }
    if (op !== 'eq' && op !== 'ne') return false;
    return OPS[op](typeof actual === 'string' ? actual : JSON.stringify(actual), expected);
  }
}

module.exports = { ConditionEvaluator, jsonPath };
