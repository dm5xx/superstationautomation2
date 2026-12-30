'use strict';
// SSA² browser UI, shared helpers: DOM, REST client, toasts, colors, ids. Classic deferred scripts share one
// global scope; this file loads first (after /shared/StepText.js).

const $ = (id) => document.getElementById(id);

/** Element factory: props go onto the element (className, textContent, onclick, ...); kids are appended. */
const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids.filter((k) => k !== null && k !== undefined && k !== false));
  return e;
};
const opt = (value, text, selected = false, disabled = false) => el('option', { value, textContent: text, selected, disabled });
const clone = (o) => JSON.parse(JSON.stringify(o));

/**
 * A button held down: views that patchChildren() redraws keep their nodes until it is released, else the click is
 * lost (press and release on different nodes). Only the newest nodes per box wait.
 */
const Press = {
  CLICK_MS: 50, // the click event follows the release, on touch screens a little later
  button: null,
  timer: null,
  later: new Map(), // box -> [nodes, key]
  watch(doc, win) {
    doc.addEventListener('pointerdown', (e) => {
      clearTimeout(this.timer); // pressed again before the redraw
      this.button = e.target.closest('button');
    }, true);
    const release = () => {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.release(), this.CLICK_MS);
    };
    for (const type of ['pointerup', 'pointercancel']) doc.addEventListener(type, release, true);
    win.addEventListener('blur', release); // released outside of the window
  },
  /** @returns {boolean} true when the redraw of `box` waits for the release */
  holds(box, nodes, key) {
    if (!this.button || !box.contains(this.button)) {
      this.later.delete(box); // drawn now: older nodes must not come after
      return false;
    }
    this.later.set(box, [nodes, key]);
    return true;
  },
  release() {
    this.button = null;
    const waiting = [...this.later];
    this.later.clear();
    for (const [box, [nodes, key]] of waiting) patchChildren(box, nodes, key);
  },
};
Press.watch(document, window);

/**
 * Replaces the children of `box` only when the new nodes look or behave different, or `key` changed (pass the
 * config revision where click handlers hold config objects). Views redrawn on every device heartbeat otherwise
 * lose clicks (mousedown and mouseup on different nodes) and keyboard focus. Properties that are not attributes
 * (checked, value, disabled, selected) are compared too. @returns {boolean} true when replaced
 */
/** Relay labels per device (GET /api/devices/:id/labels), loaded once and shared by the bank view and the editor. */
const DeviceLabels = {
  map: new Map(), // device id -> labels | null (none / failed) | 'loading'
  waiting: new Map(), // device id -> callbacks of everybody who asked while loading
  /** @returns labels, or null while loading or without labels; `onLoaded` runs once they have arrived */
  get(id, onLoaded) {
    if (!this.map.has(id)) {
      this.map.set(id, 'loading');
      this.waiting.set(id, []);
      Api.get(`/api/devices/${encodeURIComponent(id)}/labels`)
        .then((r) => r.labels, () => null)
        .then((labels) => {
          this.map.set(id, labels);
          const fns = this.waiting.get(id);
          this.waiting.delete(id);
          for (const fn of fns) fn();
        });
    }
    if (onLoaded && this.waiting.has(id)) this.waiting.get(id).push(onLoaded);
    return this.peek(id);
  },
  peek(id) {
    const l = this.map.get(id);
    return l === 'loading' || l === undefined ? null : l;
  },
};

const drawn = new WeakMap();
function patchChildren(box, nodes, key = '') {
  const state = (n) => [...(n.matches('input,select,option,button,textarea') ? [n] : []), ...n.querySelectorAll('input,select,option,button,textarea')]
    .map((x) => `${x.checked}${x.disabled}${x.selected}${x.value}`).join(',');
  const sig = (list) => list.map((n) => (n.nodeType === 1 ? `${n.outerHTML}|${state(n)}` : n.textContent)).join('\n');
  if (Press.holds(box, nodes, key)) return false;
  if (drawn.get(box) === String(key) && sig([...box.childNodes]) === sig(nodes)) return false;
  drawn.set(box, String(key));
  box.replaceChildren(...nodes);
  return true;
}

/** JSON calls against /api; throws ApiError with the server's message and issue list. */
class ApiError extends Error {
  constructor(status, data) {
    const issues = data && Array.isArray(data.issues) ? data.issues : [];
    const list = issues.length ? ` (${issues.map((i) => `${i.path}: ${i.message}`).join('; ')})` : '';
    super(`${(data && data.error) || `HTTP ${status}`}${list}`);
    this.status = status;
    this.issues = issues;
    this.short = (data && data.error) || `HTTP ${status}`;
    this.data = data || {}; // e.g. code/state of a refused switch (409)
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
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { error: text }; }
    if (res.status === 401 && path !== '/api/auth/login') Api.onUnauthorized();
    if (!res.ok) throw new ApiError(res.status, data);
    return data;
  },
  get: (p) => Api.call('GET', p),
  post: (p, b) => Api.call('POST', p, b === undefined ? {} : b),
  put: (p, b) => Api.call('PUT', p, b),
  del: (p) => Api.call('DELETE', p),
};

/** The old way of copying: works without https too (plain http from another host has no navigator.clipboard). */
function copyOldWay(text) {
  const t = el('textarea', { value: text });
  document.body.append(t);
  t.select();
  try { return document.execCommand('copy'); } catch { return false; } finally { t.remove(); }
}

/** Copies `text` and says so on `btn`; when the browser does not allow it, selects `span` instead. */
async function copyText(text, btn, span) {
  const label = btn.textContent;
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = 'Copied';
  } catch {
    const ok = copyOldWay(text);
    if (!ok) {
      if (span.select) span.select(); else getSelection().selectAllChildren(span);
    }
    btn.textContent = ok ? 'Copied' : 'Ctrl+C';
  }
  setTimeout(() => { btn.textContent = label; }, 1500);
}

const Toast = {
  show(text, kind = 'ok', ms = 4000) {
    const t = el('div', { className: `toast ${kind}`, textContent: text });
    $('toasts').append(t);
    setTimeout(() => t.remove(), ms);
  },
};

/** WCAG 2 contrast; buttons keep the stored colors but swap an unreadable text color for black or white. */
const Color = {
  PALETTE: ['#32cd32', '#ffb347', '#d4af37', '#4da6ff', '#1f51ff', '#ff3b3b', '#dc143c', '#b266ff', '#00c8c8', '#808080'],
  BG: ['#24272d', '#1a1c20', '#000000', '#2b3a2b', '#3a2b2b', '#2b2f3a', '#ffffff'],
  luminance(hex) {
    const n = parseInt(hex.slice(1), 16);
    const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  },
  ratio(a, b) {
    const [x, y] = [Color.luminance(a), Color.luminance(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  },
  /** Text color actually used on `bg`: `fg` when readable (>= 4.5), else black or white, whichever reads better. */
  readable(fg, bg) {
    if (Color.ratio(fg, bg) >= 4.5) return fg;
    return Color.ratio('#000000', bg) >= Color.ratio('#ffffff', bg) ? '#000000' : '#ffffff';
  },
  /** Sets the CSS variables of a dashboard button (CSP: no style attribute, CSSOM is allowed). */
  apply(node, style) {
    node.style.setProperty('--accent', style.accent);
    node.style.setProperty('--bbg', style.bg);
    node.style.setProperty('--bfg', Color.readable(style.fg, style.bg));
  },
};

/** Ids (^[A-Za-z0-9_-]{1,40}$) derived from a name, unique within `taken`. */
function idFrom(name, taken, fallback = 'item') {
  const base = String(name).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 34) || fallback;
  const set = new Set(taken);
  if (!set.has(base)) return base;
  for (let i = 2; ; i++) if (!set.has(`${base}-${i}`)) return `${base}-${i}`;
}

/** Pin label from caesar /api/settings labels (array of lines or text); '' when unknown. */
function pinLabelText(labels, bank, pin) {
  const l = labels && Array.isArray(labels.labels) && labels.labels[bank] ? labels.labels[bank][pin] : null;
  if (Array.isArray(l)) return l.filter(Boolean).join(' ');
  return typeof l === 'string' ? l : '';
}

/**
 * Names for StepText: devices, radios and what is loaded of the relay names. `deviceOf` / `radioOf` = id here for the id in
 * the step (import: the choice in the dialog).
 */
const stationNames = (live, deviceOf = (id) => id, radioOf = (id) => id) => {
  const labels = (dev) => DeviceLabels.peek(deviceOf(dev));
  return {
    device: (id) => live.deviceName(deviceOf(id)),
    radio: (id) => { const r = live.config.flexRadios.find((x) => x.id === radioOf(id)); return r ? r.name : id; },
    bankTitle: (dev, bank) => { const l = labels(dev); return ((l && l.titles[bank]) || '').trim(); },
    pinLabel: (dev, bank, pin) => pinLabelText(labels(dev), bank, pin),
    buttonLabel: (dev, bank, button) => buttonLabelText(labels(dev), bank, button),
    codeLabel: (dev, bank, group, code) => codeLabelText(labels(dev), bank, group, code),
  };
};

/** Two-line caesar label as one text. */
const labelText = (lines) => (Array.isArray(lines) ? lines.filter(Boolean).join(' ') : '');

/** Virtual buttons of a bank from the labels: [{index, text}]; empty when the device has none. */
function virtualButtons(labels, bank) {
  const list = (labels && labels.virtual && labels.virtual[bank]) || [];
  return list.map((v, index) => ({ index, text: labelText(v.label) }));
}

/** BCD groups of a bank from the labels: [{group, title, codes:[{code, text}]}]; empty when the device has none. */
function bcdGroups(labels, bank) {
  const list = (labels && labels.bcd && labels.bcd[bank]) || [];
  return list.map((g) => ({ group: g.group, title: g.title || `BCD group ${g.group}`, codes: g.codes.map(([code, ...lines]) => ({ code, text: labelText(lines) })) }));
}

const buttonLabelText = (labels, bank, button) => { const v = virtualButtons(labels, bank)[button]; return v ? v.text : ''; };
function codeLabelText(labels, bank, group, code) {
  const g = bcdGroups(labels, bank).find((x) => x.group === group);
  const c = g && g.codes.find((x) => x.code === code);
  return c ? c.text : '';
}

/** Label + input for forms built in code; `help` = key of a help text (public/js/help.js) shown as "?" icon. */
function field(label, input, help = null) {
  const l = el('label', { textContent: label });
  if (help) l.append(Help.icon(help));
  return [l, input];
}

const fmtTime = (t) => new Date(t).toLocaleTimeString();

/**
 * Safety prompt before switching a device whose TX state is unknown (PTT source set, not connected; TX rule 3).
 * @returns {Promise<boolean>} true only when the user explicitly chose "Switch anyway"
 */
const OverrideDialog = {
  ask(deviceName, what) {
    return new Promise((resolve) => {
      const ok = el('button', { className: 'x d', value: 'ok', textContent: 'Switch anyway' });
      const cancel = el('button', { className: 'x p', value: 'cancel', textContent: 'Cancel', autofocus: true });
      const form = el('form', { method: 'dialog' },
        el('h2', { textContent: 'TX state unknown' }),
        el('p', { textContent: `${deviceName}: the PTT input is configured, but its connection is down. SSA² cannot see whether the station transmits.` }),
        el('p', { className: 'warn', textContent: 'Switching relays while transmitting (hot switching) can destroy them. Continue only when you are sure that nothing transmits on this device.' }),
        el('p', { className: 'l', textContent: `${what}. Your decision is written to the log.` }),
        el('div', { className: 'row' }, cancel, ok));
      const dlg = el('dialog', { className: 'ovr', id: 'ovrDialog' }, form);
      dlg.addEventListener('close', () => {
        resolve(dlg.returnValue === 'ok');
        dlg.remove();
      });
      document.body.append(dlg);
      dlg.showModal();
    });
  },
};

/** "SIM" tag for a simulated device or radio (phase 8: built-in simulator), else null. */
const simTag = (x) => (x && x.simulated ? el('span', { className: 'b simdev', textContent: 'SIM', title: 'Simulated by the built-in simulator' }) : null);
