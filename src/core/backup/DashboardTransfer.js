'use strict';
const { isDeepStrictEqual } = require('node:util');
const { ConfigValidator } = require('../model/ConfigValidator');
const { CONFIG_VERSION } = require('../model/Migrations');
const L = require('../model/Limits');
const { freeId, sections, buttonsOf, usersOf } = require('../shared/Dashboards');

/**
 * One dashboard as a file (export kind "dashboard", also the answer of the AI assistant): the dashboard, its groups and
 * buttons and the listener rules that fire them. Import (TransferService does mapping, backup and saving): a dashboard of
 * the same name is replaced or the new one is added under a free name. Rules always arrive switched off: a rule that is on
 * could switch the station the moment it is saved (user decisions 2026-12-30). Pure functions on a configuration.
 */

const lower = (s) => String(s).toLowerCase();
const clone = (x) => structuredClone(x);
const stepsOf = (b) => [...b.steps, ...b.errorSteps];

/** The parts of dashboard `id` for a file; buttons without a group (first dashboard) become the group "Other". */
function dashboardParts(cfg, id) {
  const dashboard = cfg.dashboards.find((d) => d.id === id);
  const taken = new Set(cfg.groups.map((g) => g.id));
  const groups = sections(cfg, id).map((s) => ({
    id: taken.has(s.id) ? s.id : freeId(s.name, taken), dashboardId: id, name: s.name, collapsed: s.collapsed, buttonIds: s.buttons.map((b) => b.id),
  }));
  const buttons = buttonsOf(cfg, id);
  const ids = new Set(buttons.map((b) => b.id));
  return { dashboards: [dashboard], groups, buttons, rules: cfg.rules.filter((r) => ids.has(r.onButtonId) || ids.has(r.offButtonId)) };
}

/** Web and ping addresses a list of buttons calls. */
function addressesOf(buttons) {
  const out = new Set();
  for (const s of buttons.flatMap(stepsOf)) {
    if (s.type === 'http') out.add(s.url);
    if (s.type === 'sub') for (const c of s.checks) if (c.source.url || c.source.host) out.add(c.source.url || c.source.host);
  }
  return out;
}

/** Addresses the buttons of the file call and this station does not call yet. */
function newAddresses(cfg, f) {
  const known = addressesOf(cfg.buttons);
  return [...addressesOf(f.buttons)].filter((a) => !known.has(a));
}

/**
 * Mistakes in the buttons and groups of the file itself; devices and radios are only known by the ids it uses (`deviceIds`,
 * `radioIds`), because a file of another station is mapped later. @returns {{path:string, message:string}[]}
 */
function checkParts(cfg, f, deviceIds, radioIds) {
  return new ConfigValidator().validate({
    ...cfg, schemaVersion: CONFIG_VERSION, dashboards: f.dashboards, groups: f.groups, rules: [], schedules: [], buttons: f.buttons,
    devices: deviceIds.map((id) => ({ id, banks: L.MAX_BANKS })), flexRadios: radioIds.map((id) => ({ id })),
  }).filter((x) => /^(buttons|groups|dashboards)\b/.test(x.path));
}

/**
 * Checks the file with its own ids against the devices and radios here, so that every path names a place in the file.
 * @returns {{path:string, message:string}[]}
 */
function checkFile(cfg, f) {
  const own = new Set(f.buttons.map((b) => b.id));
  const issues = new ConfigValidator().validate({
    ...cfg, schemaVersion: CONFIG_VERSION, dashboards: f.dashboards, groups: f.groups, rules: f.rules, schedules: [],
    buttons: [...f.buttons, ...cfg.buttons.filter((b) => !own.has(b.id))],
    devices: cfg.devices.map((d) => ({ ...d, offlineButtonId: null, onlineButtonId: null })),
  });
  const grouped = new Set(f.groups.flatMap((g) => g.buttonIds));
  f.groups.forEach((g, i) => g.buttonIds.forEach((id, j) => {
    if (!own.has(id) && cfg.buttons.some((b) => b.id === id)) issues.push({ path: `groups[${i}].buttonIds[${j}]`, message: `button "${id}" is missing under "buttons" (the answer must hold every button completely)` });
  }));
  f.buttons.forEach((b, i) => { if (!grouped.has(b.id)) issues.push({ path: `buttons[${i}]`, message: `"${b.title}" is in no group` }); });
  return issues;
}

/** File button -> button of the replaced dashboard it stands for: same id, else same title. @returns {Map<string, string>} */
function matchButtons(old, buttons) {
  const left = new Map(old.map((b) => [b.id, b]));
  const out = new Map();
  for (const b of buttons) if (left.delete(b.id)) out.set(b.id, b.id);
  for (const b of buttons) {
    const twin = out.has(b.id) ? null : [...left.values()].find((x) => lower(x.title) === lower(b.title));
    if (twin) {
      left.delete(twin.id);
      out.set(b.id, twin.id);
    }
  }
  return out;
}

/** What presses button `id` without a person: rules and schedules that are on, offline / online chains of devices. */
function pressedBy(cfg, id) {
  return usersOf({ devices: cfg.devices, rules: cfg.rules.filter((r) => r.enabled), schedules: cfg.schedules.filter((s) => s.enabled) }, [id]);
}

/**
 * Puts the dashboard of `f` into `cfg`. `remap(button)` = copy with the device / radio ids of this station; `radioIds(rule)`
 * and `resolve(buttonId)` = the same for rules (resolve: buttons that are not in the file); `name`: name of the dashboard
 * when it is added; `replace`: take the place of the dashboard with the same name.
 * Fills res.added / replaced / dropped, and for a replacement res.losses (what is taken away) and res.automatic (buttons
 * that get other steps and are pressed without a person). The preview runs it on a copy, so it tells what the import does.
 */
function putDashboard(cfg, f, { remap, radioIds, resolve, name, replace, res }) {
  const target = replace ? cfg.dashboards.find((d) => lower(d.name) === lower(f.dashboards[0].name)) : null;
  const old = target ? buttonsOf(cfg, target.id) : [];
  const match = matchButtons(old, target ? f.buttons : []);
  const id = target ? target.id : freeId(name, new Set(cfg.dashboards.map((d) => d.id)));
  const buttonIds = new Set(cfg.buttons.map((b) => b.id));
  const idMap = new Map(); // file button id -> id here
  const changed = [];
  for (const b of f.buttons) {
    const nb = remap(b);
    const at = match.has(b.id) ? cfg.buttons.findIndex((x) => x.id === match.get(b.id)) : -1;
    if (at >= 0) {
      const was = cfg.buttons[at];
      nb.id = was.id; // rules, device chains and scripts keep pointing at it
      if (!isDeepStrictEqual([nb.steps, nb.errorSteps], [was.steps, was.errorSteps])) changed.push(nb);
      cfg.buttons[at] = nb;
    } else {
      if (buttonIds.has(nb.id)) nb.id = freeId(nb.title, buttonIds);
      buttonIds.add(nb.id);
      cfg.buttons.push(nb);
    }
    idMap.set(b.id, nb.id);
  }
  if (target) {
    cfg.groups = cfg.groups.filter((g) => g.dashboardId !== target.id);
    target.name = f.dashboards[0].name;
    res.replaced.push(`Dashboard "${target.name}"`);
  } else {
    cfg.dashboards.push({ id, name });
    res.added.push(`Dashboard "${name}"`);
  }
  const groupIds = new Set(cfg.groups.map((g) => g.id));
  for (const g of f.groups) {
    const ng = { ...clone(g), id: groupIds.has(g.id) ? freeId(g.name, groupIds) : g.id, dashboardId: id, buttonIds: g.buttonIds.map((x) => idMap.get(x)).filter(Boolean) };
    groupIds.add(ng.id);
    cfg.groups.push(ng);
  }
  const kept = new Set(idMap.values());
  putRules(cfg, f, { button: (x) => (x ? idMap.get(x) || resolve(x) : null), radioIds, res, replace: Boolean(target), own: new Set([...kept, ...old.map((b) => b.id)]) });
  // after the rules: a button that only its old rule pressed is free now
  for (const b of old.filter((x) => !kept.has(x.id))) {
    const users = usersOf(cfg, [b.id]);
    if (!users.length) cfg.buttons = cfg.buttons.filter((x) => x.id !== b.id);
    res.losses.push(users.length ? `Button "${b.title}" is not in the file and loses its group (it stays because it is used by ${users.join(', ')})`
      : `Button "${b.title}" is not in the file and is deleted`);
  }
  for (const b of changed) {
    const users = pressedBy(cfg, b.id);
    if (users.length) res.automatic.push(`Button "${b.title}" gets other steps and is pressed automatically by ${users.join(', ')}`);
  }
}

/**
 * Rules of the file: one that exists already (whether it is on does not matter) stays as it is; a changed one takes the place
 * of the rule with the same id when the dashboard is replaced; everything else goes behind the rules here.
 */
function putRules(cfg, f, { button, radioIds, res, replace, own }) {
  const content = ({ id: _id, enabled: _on, ...rest }) => JSON.stringify(Object.entries(rest).sort(([a], [b]) => (a < b ? -1 : 1)));
  const known = new Set(cfg.rules.map(content));
  const ids = new Set(cfg.rules.map((r) => r.id));
  for (const r of f.rules) {
    const nr = { ...clone(r), enabled: false, onButtonId: button(r.onButtonId), offButtonId: button(r.offButtonId), radioIds: radioIds(r) };
    if (!nr.onButtonId || (nr.radioIds && !nr.radioIds.length)) {
      res.dropped.push(`Rule "${r.name}" dropped (its ${nr.onButtonId ? 'radio or logger' : 'button'} does not exist here)`);
      continue;
    }
    if (known.has(content(nr))) continue;
    known.add(content(nr));
    const at = replace ? cfg.rules.findIndex((x) => x.id === r.id && (own.has(x.onButtonId) || own.has(x.offButtonId))) : -1;
    if (at >= 0) {
      cfg.rules[at] = nr;
      res.replaced.push(`Rule "${nr.name}" (switched off)`);
      continue;
    }
    if (ids.has(nr.id)) nr.id = freeId(nr.name, ids);
    ids.add(nr.id);
    cfg.rules.push(nr);
    res.added.push(`Rule "${nr.name}" (switched off)`);
  }
}

module.exports = { dashboardParts, newAddresses, checkParts, checkFile, putDashboard };
