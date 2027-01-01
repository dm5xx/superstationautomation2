'use strict';

const MAX_LINES = 30;
const COLLECTIONS = [
  ['devices', 'Device', (x) => x.name],
  ['flexRadios', 'Flex radio', (x) => x.name],
  ['loggers', 'Logger', (x) => x.name],
  ['rules', 'Rule', (x) => x.name],
  ['schedules', 'Schedule', (x) => x.name],
  ['buttons', 'Button', (x) => x.title],
  ['dashboards', 'Dashboard', (x) => x.name],
  ['groups', 'Group', (x) => x.name],
];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Readable summary of a configuration change, one line per item: added, removed, changed (with the fields that
 * differ). Items are matched by id. Settings: the changed setting names. Never values (webhook URLs, hosts may be
 * private; user decision 2026-12-15: summary, no before/after).
 * @returns {string[]}
 */
function describeConfigChange(prev, next) {
  const lines = [];
  if (!prev) return ['Configuration created'];
  for (const [key, label, nameOf] of COLLECTIONS) {
    const before = new Map((prev[key] || []).map((x) => [x.id, x]));
    const after = new Map((next[key] || []).map((x) => [x.id, x]));
    for (const [id, x] of after) {
      const old = before.get(id);
      if (!old) {
        lines.push(`${label} "${nameOf(x)}" added`);
        continue;
      }
      if (same(old, x)) continue;
      const fields = [...new Set([...Object.keys(old), ...Object.keys(x)])].filter((f) => !same(old[f], x[f]));
      const renamed = nameOf(old) !== nameOf(x) ? ` (was "${nameOf(old)}")` : '';
      lines.push(`${label} "${nameOf(x)}"${renamed} changed: ${fields.join(', ')}`);
    }
    for (const [id, x] of before) if (!after.has(id)) lines.push(`${label} "${nameOf(x)}" removed`);
    const order = (m) => [...m.keys()].filter((id) => before.has(id) && after.has(id));
    if (!same(order(before), order(after))) lines.push(`${label} order changed`);
  }
  const ps = prev.settings || {};
  const ns = next.settings || {};
  const changed = [...new Set([...Object.keys(ps), ...Object.keys(ns)])].filter((k) => !same(ps[k], ns[k]));
  if (changed.length) lines.push(`Settings changed: ${changed.join(', ')}`);
  return lines;
}

/**
 * Config audit log (plan phase 10, user decision 2026-12-15): who changed what in configuration, users, remote access,
 * restores, imports, resets, clones. Own log files (audit/YYYY-MM.jsonl, 12 months), admin view in Settings.
 * Entry: {t, user, action, text, lines?}. Writing never throws (errors go to onLogError).
 */
class AuditTrail {
  /** @param {{log:import('./ports').IRunLog, clock:import('./ports').IClock, onLogError?:(e:Error)=>void}} deps */
  constructor({ log, clock, onLogError = () => {} }) {
    Object.assign(this, { log, clock, onLogError });
  }

  /** Follows every configuration save of `config` (ConfigService.onChange). */
  watch(config) {
    return config.onChange((cfg, _rev, info) => this.configChanged(info.prev, cfg, info));
  }

  configChanged(prev, next, { user = null, action = 'config' } = {}) {
    const lines = describeConfigChange(prev, next);
    if (!lines.length) return Promise.resolve();
    const more = lines.length > MAX_LINES ? [`… and ${lines.length - MAX_LINES} more`] : [];
    return this.record({
      user, action, text: lines.length === 1 ? lines[0] : `${lines.length} changes`, lines: [...lines.slice(0, MAX_LINES), ...more],
    });
  }

  /** @param {{user:string|null, action:string, text:string, lines?:string[]}} e */
  record({ user = null, action, text, lines }) {
    const entry = { t: new Date(this.clock.now()).toISOString(), user, action, text };
    if (lines && lines.length) entry.lines = lines;
    return this.log.append(entry).catch(this.onLogError);
  }
}

module.exports = { AuditTrail, describeConfigChange };
