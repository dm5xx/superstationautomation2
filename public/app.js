'use strict';
// SSA² browser UI (phase 1): login / first-run setup, caesar shell with tabs, user management, own password.

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
};
const ROLE_LABEL = { admin: 'Admin', operator: 'Operator' };

/** JSON calls against /api; throws ApiError with the server's message and issue list. */
class ApiError extends Error {
  constructor(status, data) {
    const issues = data && data.issues ? ` (${data.issues.map((i) => `${i.path}: ${i.message}`).join('; ')})` : '';
    super(`${(data && data.error) || `HTTP ${status}`}${issues}`);
    this.status = status;
  }
}

const Api = {
  onUnauthorized: () => {},
  onReachable: () => {},
  async call(method, path, body) {
    let res;
    try {
      res = await fetch(path, {
        method,
        headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (e) {
      Api.onReachable(false);
      throw new Error('Server not reachable');
    }
    Api.onReachable(true);
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    if (res.status === 401 && path !== '/api/auth/login') Api.onUnauthorized();
    if (!res.ok) throw new ApiError(res.status, data);
    return data;
  },
  get: (p) => Api.call('GET', p),
  post: (p, b) => Api.call('POST', p, b === undefined ? {} : b),
  put: (p, b) => Api.call('PUT', p, b),
  del: (p) => Api.call('DELETE', p),
};

const Toast = {
  show(text, kind = 'ok', ms = 4000) {
    const t = el('div', { className: `toast ${kind}`, textContent: text });
    $('toasts').append(t);
    setTimeout(() => t.remove(), ms);
  },
};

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
      this.onLoggedIn(r.user);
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
    const rows = users.map((u) => {
      const role = el('select', {}, ...Object.entries(ROLE_LABEL).map(([v, t]) => el('option', { value: v, textContent: t, selected: v === u.role })));
      role.addEventListener('change', () => this.#act(() => Api.put(`/api/users/${encodeURIComponent(u.name)}`, { role: role.value }), `Role of ${u.name} changed.`));
      const pw = el('button', { className: 'x', textContent: 'Password' });
      pw.addEventListener('click', () => this.pwDialog.open({ forUser: u.name }));
      const del = el('button', { className: 'x d', textContent: 'Delete' });
      del.addEventListener('click', () => {
        if (confirm(`Delete user ${u.name}?`)) this.#act(() => Api.del(`/api/users/${encodeURIComponent(u.name)}`), `${u.name} deleted.`);
      });
      return el('tr', {}, el('td', { textContent: u.name }), el('td', {}, role),
        el('td', { className: 'l', textContent: new Date(u.createdAt).toLocaleString() }), el('td', {}, pw), el('td', {}, del));
    });
    $('users').replaceChildren(...rows);
  }

  async #act(fn, okText) {
    $('userMsg').textContent = '';
    try {
      await fn();
      Toast.show(okText);
      await this.shell.refreshMe();
    } catch (e) {
      Toast.show(e.message, 'err', 6000);
    }
    if (this.shell.can('users.manage')) this.load();
  }

  async #create() {
    const body = { name: $('uName').value.trim(), password: $('uPass').value, role: $('uRole').value };
    await this.#act(() => Api.post('/api/users', body), `${body.name} created.`);
    $('uName').value = '';
    $('uPass').value = '';
  }
}

/** Header, tabs (remembered in the URL hash), role-dependent visibility. */
class Shell {
  constructor() {
    this.user = null;
    this.pwDialog = new PasswordDialog();
    this.usersCard = new UsersCard(this, this.pwDialog);
    this.login = new LoginView((user) => this.enter(user));
    Api.onUnauthorized = () => this.start();
    Api.onReachable = (ok) => {
      $('live').className = `b ${ok ? 'connected' : 'disconnected'}`;
      $('live').textContent = ok ? 'online' : 'offline';
    };
    $('tabs').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-tab]');
      if (b) location.hash = b.dataset.tab;
    });
    window.addEventListener('hashchange', () => this.#showTab());
    $('logout').addEventListener('click', async () => {
      try { await Api.post('/api/auth/logout'); } catch { /* session already gone */ }
      this.start();
    });
    $('who').addEventListener('click', () => this.pwDialog.open());
    setInterval(() => { if (this.user) Api.get('/api/health').catch(() => {}); }, 15000);
  }

  can(perm) {
    return Boolean(this.user && this.user.permissions.includes(perm));
  }

  async start() {
    this.user = null;
    let state;
    try {
      state = await Api.get('/api/auth/state');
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

  enter(user) {
    this.#apply(user);
    $('login').hidden = true;
    $('shell').hidden = false;
    this.#showTab();
  }

  #apply(user) {
    this.user = user;
    $('who').replaceChildren(document.createTextNode(user.name), el('span', { className: 'role', textContent: ROLE_LABEL[user.role] || user.role }));
    document.querySelectorAll('[data-perm]').forEach((n) => { n.hidden = !this.can(n.dataset.perm); });
    if (!this.#tabAllowed(location.hash.slice(1))) this.#showTab();
  }

  #tabAllowed(tab) {
    const b = document.querySelector(`#tabs button[data-tab="${CSS.escape(tab)}"]`);
    return Boolean(b && !b.hidden);
  }

  #showTab() {
    let tab = location.hash.slice(1);
    if (!this.#tabAllowed(tab)) tab = 'dashboard';
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
    document.querySelectorAll('main > section').forEach((s) => s.classList.toggle('on', s.id === `tab-${tab}`));
    if (tab === 'settings' && this.can('users.manage')) this.usersCard.load();
  }
}

new Shell().start();
