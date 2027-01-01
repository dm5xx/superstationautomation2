/* Shared by the server (require) and the browser UI (served as /shared/Dashboards.js, sets window.Dashboards): the custom
 * dashboards (user decisions 2026-12-30). A dashboard {id, name} owns groups (group.dashboardId) and through them their
 * buttons: a button is on one dashboard only, so a copy of a dashboard gets copies of its buttons and can be changed
 * without touching the original. Buttons in no group are shown on the first dashboard under "Other". No I/O; copy() and
 * remove() change the configuration they are given. */
(function factory(root, make) {
  if (typeof module === 'object' && module.exports) module.exports = make();
  else root.Dashboards = make();
}(typeof self !== 'undefined' ? self : this, () => {
  'use strict';

  const OTHER = '_other'; // section of the buttons without a group (no real group)
  const lower = (s) => String(s).toLowerCase();

  /** First free id (^[A-Za-z0-9_-]{1,40}$) for `name` among `taken` (a Set). */
  function freeId(name, taken) {
    const base = String(name).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 34) || 'item';
    if (!taken.has(base)) return base;
    for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
  }

  /** The dashboard to show: the first of the `wanted` ids that exists, else the first dashboard. */
  function pick(cfg, ...wanted) {
    for (const id of wanted) {
      const d = id && cfg.dashboards.find((x) => x.id === id);
      if (d) return d;
    }
    return cfg.dashboards[0];
  }

  /** What a dashboard shows: [{id, name, collapsed, buttons}]; the first one ends with the buttons without a group. */
  function sections(cfg, dashboardId) {
    const byId = new Map(cfg.buttons.map((b) => [b.id, b]));
    const out = cfg.groups.filter((g) => g.dashboardId === dashboardId)
      .map((g) => ({ id: g.id, name: g.name, collapsed: g.collapsed, buttons: g.buttonIds.map((id) => byId.get(id)).filter(Boolean) }));
    if (cfg.dashboards[0].id !== dashboardId) return out;
    const grouped = new Set(cfg.groups.flatMap((g) => g.buttonIds));
    const rest = cfg.buttons.filter((b) => !grouped.has(b.id));
    if (rest.length) out.push({ id: OTHER, name: out.length ? 'Other' : 'Buttons', collapsed: false, buttons: rest });
    return out;
  }

  const buttonsOf = (cfg, dashboardId) => sections(cfg, dashboardId).flatMap((s) => s.buttons);

  /** What fires one of these buttons by itself: "device Amp", 'rule "20 m"'. */
  function usersOf(cfg, buttonIds) {
    const ids = new Set(buttonIds);
    return [
      ...cfg.devices.filter((d) => ids.has(d.offlineButtonId) || ids.has(d.onlineButtonId)).map((d) => `device ${d.name}`),
      ...cfg.rules.filter((r) => ids.has(r.onButtonId) || ids.has(r.offButtonId)).map((r) => `rule "${r.name}"`),
      ...cfg.schedules.filter((s) => ids.has(s.buttonId)).map((s) => `schedule "${s.name}"`),
    ];
  }

  /** Throws when `name` is empty or another dashboard (not `ownId`) has it. */
  function checkName(cfg, name, ownId = null) {
    const n = String(name).trim();
    if (!n) throw new Error('Enter a name.');
    if (cfg.dashboards.some((d) => d.id !== ownId && lower(d.name) === lower(n))) throw new Error(`There is already a dashboard "${n}".`);
  }

  /**
   * Saves dashboard `dashboardId` under a new name, with copies of its groups and buttons (same titles, new ids). Rules, schedules and
   * device chains keep firing the original buttons. @returns {string} id of the new dashboard
   */
  function copy(cfg, dashboardId, name) {
    if (!cfg.dashboards.some((d) => d.id === dashboardId)) throw new Error('This dashboard was deleted meanwhile.');
    checkName(cfg, name);
    const id = freeId(name, new Set(cfg.dashboards.map((d) => d.id)));
    const buttonIds = new Set(cfg.buttons.map((b) => b.id));
    const groupIds = new Set(cfg.groups.map((g) => g.id));
    for (const s of sections(cfg, dashboardId)) {
      const g = { id: freeId(s.name, groupIds), dashboardId: id, name: s.name, collapsed: s.collapsed, buttonIds: [] };
      groupIds.add(g.id);
      for (const b of s.buttons) {
        const nb = { ...JSON.parse(JSON.stringify(b)), id: freeId(b.title, buttonIds) };
        buttonIds.add(nb.id);
        cfg.buttons.push(nb);
        g.buttonIds.push(nb.id);
      }
      cfg.groups.push(g);
    }
    cfg.dashboards.push({ id, name: name.trim() });
    return id;
  }

  /**
   * Deletes a dashboard with its groups and everything it shows (the first one: also the buttons without a group); `keepButtons`: the buttons stay without a group. Refused: the
   * last dashboard, and buttons that a rule, a schedule or a device chain fires.
   */
  function remove(cfg, dashboardId, { keepButtons = false } = {}) {
    if (cfg.dashboards.length < 2) throw new Error('The last dashboard cannot be deleted.');
    const ids = new Set(buttonsOf(cfg, dashboardId).map((b) => b.id));
    if (!keepButtons) {
      const users = usersOf(cfg, ids);
      if (users.length) throw new Error(`Its buttons are used by: ${users.join(', ')}. Change those first or keep the buttons.`);
      cfg.buttons = cfg.buttons.filter((b) => !ids.has(b.id));
    }
    cfg.groups = cfg.groups.filter((g) => g.dashboardId !== dashboardId);
    cfg.dashboards = cfg.dashboards.filter((d) => d.id !== dashboardId);
  }

  /** Name of a group; with several dashboards "Contest › Bands". */
  function groupLabel(cfg, g) {
    const d = cfg.dashboards.length > 1 && cfg.dashboards.find((x) => x.id === g.dashboardId);
    return d ? `${d.name} › ${g.name}` : g.name;
  }

  /** Title of a button in a list to choose from; when several have the same title, with the group it is in. */
  function buttonLabel(cfg, b) {
    if (cfg.buttons.filter((x) => lower(x.title) === lower(b.title)).length < 2) return b.title;
    const g = cfg.groups.find((x) => x.buttonIds.includes(b.id));
    return `${b.title} (${g ? groupLabel(cfg, g) : 'no group'})`;
  }

  return { OTHER, freeId, pick, sections, buttonsOf, usersOf, checkName, copy, remove, groupLabel, buttonLabel };
}));
