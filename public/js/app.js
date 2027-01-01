'use strict';
// SSA² browser UI entry: login / first-run setup, shell with tabs and header badges, users, own password.
// Loads last; helpers come from core.js, state from live.js.

const ROLE_LABEL = { admin: 'Admin', operator: 'Operator' };

/** Login form; switches to the setup form while no user exists. */
class LoginView {
  constructor(onLoggedIn) {
    this.onLoggedIn = onLoggedIn;
    this.setup = false;
    $('loginForm').addEventListener('submit', (e) => {
      e.preventDefault();
      this.#submit();
    });
  }

  show(setupNeeded) {
    this.setup = setupNeeded;
    $('loginTitle').textContent = setupNeeded ? 'Create the first admin' : 'Log in';
    $('loginBtn').textContent = setupNeeded ? 'Create and log in' : 'Log in';
    $('setupHint').hidden = !setupNeeded;
    document.querySelectorAll('#login .setup').forEach((n) => { n.hidden = !setupNeeded; });
    $('lPass').autocomplete = setupNeeded ? 'new-password' : 'current-password';
    $('lPass').value = '';
    $('lPass2').value = '';
    $('loginMsg').textContent = '';
    $('shell').hidden = true;
    $('login').hidden = false;
    $('lName').focus();
  }

  async #submit() {
    const name = $('lName').value.trim();
    const password = $('lPass').value;
    $('loginMsg').textContent = '';
    if (this.setup && password !== $('lPass2').value) {
      $('loginMsg').textContent = 'The passwords do not match.';
      return;
    }
    try {
      const r = await Api.post(this.setup ? '/api/auth/setup' : '/api/auth/login', { name, password });
      $('login').hidden = true;
      this.onLoggedIn(r.user, { firstRun: this.setup, login: true });
    } catch (e) {
      $('loginMsg').textContent = e.status === 401 ? 'Wrong name or password.' : e.message;
    }
  }
}

/** Password dialog: own password (needs the current one) or an admin reset for another user. */
class PasswordDialog {
  open({ forUser = null } = {}) {
    const own = forUser === null;
    $('pwTitle').textContent = own ? 'Change own password' : `New password for ${forUser}`;
    $('pwCur').hidden = !own;
    $('pwCurLabel').hidden = !own;
    $('pwCur').required = own;
    for (const id of ['pwCur', 'pwNew', 'pwNew2']) $(id).value = '';
    $('pwMsg').textContent = '';
    const dlg = $('pwDialog');
    const form = $('pwForm');
    form.onsubmit = async (e) => {
      if (e.submitter && e.submitter.value === 'cancel') return;
      e.preventDefault();
      if ($('pwNew').value !== $('pwNew2').value) {
        $('pwMsg').textContent = 'The passwords do not match.';
        return;
      }
      try {
        if (own) await Api.put('/api/auth/password', { current: $('pwCur').value, password: $('pwNew').value });
        else await Api.put(`/api/users/${encodeURIComponent(forUser)}`, { password: $('pwNew').value });
        dlg.close();
        Toast.show(own ? 'Password changed.' : `Password of ${forUser} changed; their sessions have ended.`);
      } catch (err) {
        $('pwMsg').textContent = err.status === 403 && own ? 'The current password is wrong.' : err.message;
      }
    };
    dlg.showModal();
  }
}

/** Admin card: list, create, change role, reset password, remove. */
class UsersCard {
  constructor(shell, pwDialog) {
    this.shell = shell;
    this.pwDialog = pwDialog;
    shell.live.on('config', () => { if (Shell.tabOf(location.hash) === 'settings' && shell.can('users.manage')) this.load(); });
    $('userForm').addEventListener('submit', (e) => {
      e.preventDefault();
      this.#create();
    });
  }

  async load() {
    let users;
    try {
      users = await Api.get('/api/users');
    } catch (e) {
      $('userMsg').textContent = e.message;
      return;
    }
    const boards = this.shell.live.config ? this.shell.live.config.dashboards : [];
    const rows = users.map((u) => {
      const url = `/api/users/${encodeURIComponent(u.name)}`;
      const start = el('select', { className: 'ustart' }, opt('', 'none (overview)', !boards.some((d) => d.id === u.dashboardId)), ...boards.map((d) => opt(d.id, d.name, d.id === u.dashboardId)));
      start.addEventListener('change', () => this.#act(() => Api.put(url, { dashboardId: start.value || null }), `Start dashboard of ${u.name} changed.`));
      const role = el('select', {}, ...Object.entries(ROLE_LABEL).map(([v, t]) => el('option', { value: v, textContent: t, selected: v === u.role })));
      role.addEventListener('change', () => this.#act(() => Api.put(`/api/users/${encodeURIComponent(u.name)}`, { role: role.value }), `Role of ${u.name} changed.`));
      const pw = el('button', { className: 'x', textContent: 'Password' });
      // own account: the own-password dialog (asks the current one, keeps this session), not the admin reset
      const self = this.shell.user && this.shell.user.name.toLowerCase() === u.name.toLowerCase();
      pw.addEventListener('click', () => this.pwDialog.open(self ? {} : { forUser: u.name }));
      const del = el('button', { className: 'x d', textContent: 'Delete' });
      del.addEventListener('click', () => {
        if (confirm(`Delete user ${u.name}?`)) this.#act(() => Api.del(`/api/users/${encodeURIComponent(u.name)}`), `${u.name} deleted.`);
      });
      return el('tr', {}, el('td', { textContent: u.name }), el('td', {}, role), el('td', {}, start),
        el('td', { className: 'l', textContent: new Date(u.createdAt).toLocaleString() }), el('td', {}, pw), el('td', {}, del));
    });
    $('users').replaceChildren(...rows);
  }

  /** @returns {Promise<boolean>} true when `fn` succeeded */
  async #act(fn, okText) {
    $('userMsg').textContent = '';
    let ok = false;
    try {
      await fn();
      ok = true;
      Toast.show(okText);
      await this.shell.refreshMe();
    } catch (e) {
      Toast.show(e.message, 'err', 6000);
    }
    if (this.shell.can('users.manage')) this.load();
    return ok;
  }

  async #create() {
    const body = { name: $('uName').value.trim(), password: $('uPass').value, role: $('uRole').value };
    if (!(await this.#act(() => Api.post('/api/users', body), `${body.name} created.`))) return; // keep the input
    $('uName').value = '';
    $('uPass').value = '';
  }
}

/** Header (live link, Flex and device badges with TX dot, queue count), tabs (remembered in the URL hash), roles. */
class Shell {
  constructor() {
    this.user = null;
    Help.decorate(document); // "?" icons of the static page parts (data-help-at)
    this.header = new HeaderMenu(document.querySelector('header'));
    this.settingsFold = new SettingsFold($('tab-settings'));
    this.runsFold = new CardFold($('runs'), 'ssa-runs');
    this.live = new Live();
    this.pwDialog = new PasswordDialog();
    this.usersCard = new UsersCard(this, this.pwDialog);
    this.dashboard = new Dashboard(this, this.live);
    this.timetable = new TimetableCard(this, this.live);
    this.editor = new ButtonEditor(this.live);
    this.devicesCard = new DevicesCard(this.live);
    this.groupsCard = new GroupsCard(this.live, () => $('xpFile').click());
    this.buttonsCard = new ButtonsCard(this.live, this.editor);
    this.logView = new LogView();
    this.manual = new ManualView();
    this.bankView = new BankView(this, this.live);
    this.snapshotView = new SnapshotView(this, this.live);
    this.flexView = new FlexView(this, this.live);
    this.listenerView = new ListenerView(this, this.live);
    this.discovery = new DiscoveryDialog(this.devicesCard, this.flexView);
    this.remoteCard = new RemoteCard();
    showExecuteCalls();
    this.backupCard = new BackupCard(this);
    this.updateCard = new UpdateCard(this, this.live);
    this.networkCard = new NetworkCard(this.live);
    this.restartCard = new RestartCard();
    this.simulatorCard = new SimulatorCard(this, this.live);
    this.notifyCard = new NotifyCard(this.live);
    this.backupList = new BackupList(this);
    this.transferCard = new TransferCard(this);
    this.assistantCard = new AssistantCard(this, this.live);
    this.cloneCard = new CloneCard(this);
    this.resetCard = new ResetCard(this);
    this.auditCard = new AuditCard();
    this.overview = new OverviewView(this, this.live);
    this.login = new LoginView((user, how) => this.enter(user, how));
    Api.onUnauthorized = () => this.start();
    this.linkState = 'connecting';
    // a failed fetch shows "offline"; the next answer restores what the WebSocket says
    Api.onReachable = (ok) => this.#link(ok ? this.linkState : 'offline');
    this.live.on('link', (state) => { this.linkState = state; this.#link(state); });
    this.live.on('devices', () => this.#badges());
    this.live.on('config', () => this.#badges());
    this.live.on('radios', () => this.#badges());
    this.live.on('runs', () => this.#queue());
    this.live.on('run', () => this.#queue());
    this.live.on('warning', (text) => Toast.show(text, 'warn', 8000));
    this.live.on('notice', (text) => Toast.show(text));
    this.live.on('loggedout', () => this.start());
    $('tabs').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-tab]');
      if (b) location.hash = b.dataset.tab;
    });
    window.addEventListener('hashchange', () => this.#showTab());
    $('logout').addEventListener('click', async () => {
      try { await Api.post('/api/auth/logout'); } catch { /* session already gone */ }
      // the next user of this browser gets their own start dashboard, not this one
      if (DashboardBar.hashId()) history.replaceState(null, '', '#dashboard');
      this.start();
    });
    $('who').addEventListener('click', () => this.pwDialog.open());
    $('estop').addEventListener('click', () => emergencyStop());
  }

  can(perm) {
    return Boolean(this.user && this.user.permissions.includes(perm));
  }

  async start() {
    this.user = null;
    this.live.stop();
    this.overview.hide(); // no status polling on the login page
    let state;
    try {
      state = await Api.get('/api/auth/state');
      if (state.recovery) { location.replace('/recovery.html'); return; } // phase 10: data cannot be used
    } catch (e) {
      $('login').hidden = false;
      $('loginMsg').textContent = e.message;
      return;
    }
    if (state.user) this.enter(state.user);
    else this.login.show(state.setupNeeded);
  }

  async refreshMe() {
    const state = await Api.get('/api/auth/state');
    if (state.user) this.#apply(state.user);
  }

  /**
   * `firstRun`: the admin was just created -> offer the demo setup (phase 8). `login`: came from the login form: the start
   * dashboard of the user opens, unless the address names a dashboard or a help page.
   */
  enter(user, { firstRun = false, login = false } = {}) {
    if (login) this.dashboard.bar.chosen = null; // maybe another user than before
    if (user.dashboardId && !DashboardBar.hashId() && (login || !location.hash) && Shell.tabOf(location.hash) !== 'help') history.replaceState(null, '', '#dashboard');
    this.#apply(user);
    $('login').hidden = true;
    $('shell').hidden = false;
    if (!this.live.running) this.live.start();
    this.#showTab();
    if (firstRun && this.can('config.write')) FirstStart.open(this);
  }

  #apply(user) {
    this.user = user;
    $('who').replaceChildren(document.createTextNode(user.name), el('span', { className: 'role', textContent: ROLE_LABEL[user.role] || user.role }));
    document.querySelectorAll('[data-perm]').forEach((n) => { n.hidden = !this.can(n.dataset.perm); });
    if (!this.#tabAllowed(Shell.tabOf(location.hash))) this.#showTab();
  }

  #link(state) {
    $('live').className = `b ${state === 'online' ? 'connected' : state === 'connecting' ? 'connecting' : 'disconnected'}`;
    $('live').textContent = state;
  }

  #badges() {
    const cfg = this.live.config;
    const devs = cfg ? cfg.devices : [];
    const radios = cfg ? cfg.flexRadios.filter((r) => r.enabled) : []; // out of service: not in the header
    $('flexBadges').replaceChildren(...radios.map((r) => {
      const info = this.live.radios.get(r.id);
      const state = !info || !info.usable ? 'unknown' : info.transmitting ? 'tx' : 'idle';
      const tx = info && info.tx;
      const text = tx ? `${r.name} ${fmtMHz(tx.hz)} ${tx.mode || ''}`.trim() : r.name;
      const b = el('span', {
        className: `b dev flex ${info && info.online ? 'connected' : 'disconnected'}`,
        title: `${r.name}: ${info && info.online ? `online, interlock ${info.interlock || '?'}` : 'offline'}${tx ? `, TX slice ${tx.letter || tx.index}` : ''}`,
      }, el('span', { className: `ptt ${state}` }), text, r.simulated ? el('span', { className: 'simmark', textContent: 'SIM' }) : null);
      b.dataset.radio = r.id;
      b.dataset.tx = state;
      return b;
    }));
    $('devBadges').replaceChildren(...devs.map((d) => {
      const link = this.live.linkState(d.id);
      const tx = this.live.tx[d.id] || 'idle';
      const b = el('span', { className: `b dev ${link.cls}`, title: `${d.name}: ${link.title}, TX ${tx}` },
        this.live.hasTx(d.id) ? el('span', { className: `ptt ${tx}` }) : null, d.name, d.simulated ? el('span', { className: 'simmark', textContent: 'SIM' }) : null);
      b.dataset.device = d.id;
      b.dataset.tx = tx;
      return b;
    }));
  }

  #queue() {
    const n = this.live.queued;
    $('queue').hidden = n === 0;
    $('queue').textContent = `${n} waiting for TX`;
  }

  #tabAllowed(tab) {
    const b = document.querySelector(`#tabs button[data-tab="${CSS.escape(tab)}"]`);
    return Boolean(b && !b.hidden);
  }

  /** Tab name of a location hash: "#help/wizards.md#devices" -> "help". */
  static tabOf(hash) {
    return hash.slice(1).split(/[/#]/)[0];
  }

  #showTab() {
    let tab = Shell.tabOf(location.hash);
    if (!this.#tabAllowed(tab)) tab = 'overview';
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
    document.querySelectorAll('main > section').forEach((s) => s.classList.toggle('on', s.id === `tab-${tab}`));
    if (tab === 'dashboard') this.dashboard.render();
    if (tab === 'settings' && this.can('users.manage')) this.usersCard.load();
    if (tab === 'settings' && this.can('relay.manage')) this.remoteCard.load();
    if (tab === 'settings' && this.can('config.write')) this.networkCard.load();
    if (tab === 'settings' && this.can('config.write')) this.restartCard.load();
    if (tab === 'settings' && this.can('config.write')) this.notifyCard.load();
    if (tab === 'settings' && this.can('backup.manage')) this.backupList.load();
    if (tab === 'settings' && this.can('audit.read')) this.auditCard.load();
    if (tab === 'settings') this.updateCard.render();
    if (tab === 'settings') this.simulatorCard.render();
    if (tab === 'settings') {
      this.devicesCard.render();
      this.groupsCard.render();
      this.assistantCard.render();
      this.buttonsCard.render();
    }
    if (tab === 'log') this.logView.show();
    if (tab === 'help') {
      const at = ManualLinks.parseHash(location.hash);
      this.manual.show(at.chapter, at.anchor);
    }
    if (tab === 'devices') this.bankView.show(); else this.bankView.hide();
    if (tab === 'snapshots') this.snapshotView.show(); else this.snapshotView.hide();
    if (tab === 'flex') this.flexView.show(); else this.flexView.hide();
    if (tab === 'listener') this.listenerView.show(); else this.listenerView.hide();
    if (tab === 'overview') this.overview.show(); else this.overview.hide();
  }
}

new Shell().start();
