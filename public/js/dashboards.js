'use strict';
// Custom dashboards (user decisions 2026-12-30): the bar above the dashboard (choose, save as new), the dialogs for
// new / rename / save as new / delete, and the row of tools in Settings > Dashboards. The logic is in /shared/Dashboards.js.

const dashboardHash = (id) => `#dashboard/${id}`;

const DashboardDialogs = {
  /** Asks for a name and runs `change(cfg, name)` on the newest configuration; `then` gets what it returned. */
  name(live, { title, okText, value = '', text = null, change, done, then = () => {} }) {
    const input = el('input', { id: 'dbName', value, maxLength: 60, required: true });
    formDialog({
      title, okText,
      rows: [...field('Name', input), ...(text ? [el('span'), el('p', { className: 'l', textContent: text })] : [])],
      onOk: async () => {
        const name = input.value.trim();
        let result;
        await mutateConfig(live, (c) => { result = change(c, name); });
        Toast.show(done(name));
        then(result);
      },
    });
    input.select();
  },

  create(live, then) {
    DashboardDialogs.name(live, {
      title: 'New dashboard', okText: 'Create', then, done: (n) => `${n} created.`,
      change: (c, name) => {
        Dashboards.checkName(c, name);
        const id = Dashboards.freeId(name, new Set(c.dashboards.map((d) => d.id)));
        c.dashboards.push({ id, name });
        return id;
      },
    });
  },

  copy(live, d, then) {
    const n = Dashboards.buttonsOf(live.config, d.id).length;
    DashboardDialogs.name(live, {
      title: `Save "${d.name}" as a new dashboard`, okText: 'Save as new', value: `${d.name} copy`.slice(0, 60), then, done: (x) => `${x} saved.`,
      text: `The new dashboard gets its own copies of the groups and the ${n} button${n === 1 ? '' : 's'}. Change or delete them there: "${d.name}" stays as it is. Rules and device chains keep using the buttons of "${d.name}".`,
      change: (c, name) => Dashboards.copy(c, d.id, name),
    });
  },

  rename(live, d) {
    DashboardDialogs.name(live, {
      title: `Rename "${d.name}"`, okText: 'Rename', value: d.name, done: (n) => `Renamed to ${n}.`,
      text: 'The address of the dashboard and the users who start with it stay the same.',
      change: (c, name) => {
        const x = c.dashboards.find((y) => y.id === d.id);
        if (!x) throw new Error('This dashboard was deleted by someone else meanwhile.');
        Dashboards.checkName(c, name, d.id);
        x.name = name;
      },
    });
  },

  remove(live, d) {
    const cfg = live.config;
    const ids = Dashboards.buttonsOf(cfg, d.id).map((b) => b.id);
    const users = Dashboards.usersOf(cfg, ids);
    const how = el('select', { id: 'dbHow' }, opt('delete', `Delete its ${ids.length} button${ids.length === 1 ? '' : 's'} too`, !users.length),
      opt('keep', 'Keep the buttons (without a group)', Boolean(users.length)));
    formDialog({
      title: `Delete dashboard "${d.name}"`, okText: 'Delete',
      rows: [...(ids.length ? field('Buttons', how) : []), el('span'), el('p', {
        className: 'l', textContent: users.length ? `Its buttons are used by: ${users.join(', ')}. They can only be deleted when nothing uses them any more.`
          : 'Its groups are deleted. "Save as a file" keeps a copy to import later.',
      })],
      onOk: async () => {
        await mutateConfig(live, (c) => Dashboards.remove(c, d.id, { keepButtons: how.value === 'keep' }));
        Toast.show(`${d.name} deleted.`);
      },
    });
  },
};

/** Bar above the dashboard: which one, its address, save as new. Hidden when there is one only and nothing to do with it. */
class DashboardBar {
  constructor(shell, live) {
    this.shell = shell;
    this.live = live;
    this.chosen = null; // the last one shown in this window; a click on the tab comes back to it
    $('dashPick').addEventListener('change', () => { location.hash = dashboardHash($('dashPick').value); });
    $('dashLink').addEventListener('click', () => {
      $('dashUrl').textContent = this.#address(this.current().id);
      $('dashUrl').hidden = false;
      $('dashLocal').hidden = !['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname);
      copyText($('dashUrl').textContent, $('dashLink'), $('dashUrl'));
    });
    $('dashDeck').addEventListener('click', () => StreamDeckDialog.open(live, this.current().id));
    $('sdOpen').addEventListener('click', () => StreamDeckDialog.open(live, this.current().id));
    $('dashCopy').addEventListener('click', () => DashboardDialogs.copy(live, this.current(), (id) => { location.hash = dashboardHash(id); }));
  }

  #address(id) {
    return `${location.origin}${location.pathname}${dashboardHash(id)}`;
  }

  /** Id in the address ("#dashboard/contest"), or null. */
  static hashId() {
    const m = /^#dashboard\/([A-Za-z0-9_-]+)$/.exec(location.hash);
    return m ? m[1] : null;
  }

  /** Address first, then the one chosen before, then the start dashboard of the user, then the first. */
  current() {
    return Dashboards.pick(this.live.config, DashboardBar.hashId(), this.chosen, this.shell.user && this.shell.user.dashboardId);
  }

  render() {
    const cfg = this.live.config;
    const now = this.current();
    const wanted = DashboardBar.hashId();
    if (Shell.tabOf(location.hash) === 'dashboard') this.chosen = now.id;
    $('dashPick').replaceChildren(...cfg.dashboards.map((d) => opt(d.id, d.name, d.id === now.id)));
    $('dashBar').hidden = cfg.dashboards.length < 2 && !this.shell.can('config.write');
    if ($('dashUrl').textContent !== this.#address(now.id)) for (const id of ['dashUrl', 'dashLocal']) $(id).hidden = true; // the address of another one
    $('dashMissing').hidden = !wanted || wanted === now.id;
    $('dashMissing').textContent = `There is no dashboard with the address "${wanted}". This is "${now.name}".`;
    return now;
  }
}
