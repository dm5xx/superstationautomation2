'use strict';
// Overview tab (phase 11, user decisions 2026-12-15): topology graphic with SSA² in the middle and one node per device
// and Flex radio (line color = link, label = latency, PTT dot + source), active and last runs, counters. Data from
// GET /api/status (refreshed on live events), node places from config.json (`pos`, 0-1 of the drawing area).
// Admin and operator drag nodes (overview.arrange) -> PUT /api/overview/positions. Plus the header emergency stop.

const SVG_NS = 'http://www.w3.org/2000/svg';
const VIEW = { w: 1000, h: 560 };
const NODE = { w: 170, h: 58 };
/** ", API 1.0" / ", API before 1.0" / ", unknown API version 2.0" from /api/status (phase 13); "" while not known. */
const apiText = (st) => (!st.apiState ? '' : st.apiState === 'ok' ? `, ${st.transport === 'tcp' ? 'firmware' : 'API'} ${st.apiVersion}`
  : st.apiState === 'before-1.0' ? ', API before 1.0' : `, unknown API version ${st.apiVersion}`);
const svg = (tag, attrs = {}, ...kids) => {
  const e = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined) e.setAttribute(k, String(v));
  e.append(...kids.filter((k) => k !== null && k !== undefined && k !== false));
  return e;
};
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

class OverviewView {
  constructor(shell, live) {
    this.shell = shell;
    this.live = live;
    this.visible = false;
    this.status = null;
    this.timer = null;
    this.poll = null;
    this.drag = null; // {key, g, dx, dy, x, y}
    const soon = () => this.visible && this.#refreshSoon();
    for (const ev of ['devices', 'radios', 'run', 'runs', 'config']) live.on(ev, soon);
    $('ovReset').addEventListener('click', () => this.#resetLayout());
  }

  show() {
    this.visible = true;
    this.#refresh();
    clearInterval(this.poll);
    this.poll = setInterval(() => this.#refresh(), 5000); // latency and counters change without a live event
  }

  hide() {
    this.visible = false;
    clearInterval(this.poll);
  }

  #refreshSoon() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.#refresh(), 250);
  }

  async #refresh() {
    try {
      this.status = await Api.get('/api/status');
    } catch (e) {
      $('ovMsg').textContent = e.message;
      return;
    }
    $('ovMsg').textContent = '';
    if (!this.drag) this.render();
  }

  /** Nodes with their place: stored `pos` or an automatic place on an ellipse around the centre. */
  #nodes() {
    const cfg = this.live.config;
    if (!cfg || !this.status) return [];
    const byId = (list, id) => list.find((x) => x.id === id) || null;
    const nodes = [
      ...cfg.flexRadios.map((r) => ({ key: `flex:${r.id}`, kind: 'flex', cfg: r, st: byId(this.status.flex, r.id) })),
      ...cfg.devices.map((d) => ({ key: `device:${d.id}`, kind: 'device', cfg: d, st: byId(this.status.devices, d.id) })),
    ];
    nodes.forEach((n, i) => {
      if (n.cfg.pos) {
        n.x = n.cfg.pos.x * VIEW.w;
        n.y = n.cfg.pos.y * VIEW.h;
        return;
      }
      const a = -Math.PI / 2 + (2 * Math.PI * i) / nodes.length;
      n.x = VIEW.w / 2 + Math.cos(a) * 390;
      n.y = VIEW.h / 2 + Math.sin(a) * 205;
    });
    return nodes;
  }

  render() {
    const cfg = this.live.config;
    const s = this.status;
    if (!cfg || !s) return;
    const nodes = this.#nodes();
    const may = this.shell.can('overview.arrange');
    $('ovEmpty').hidden = nodes.length > 0;
    $('ovReset').hidden = !may || !nodes.some((n) => n.cfg.pos);
    $('ovHint').textContent = may ? 'Drag a box to move it; every user sees the same picture.' : '';
    const cx = VIEW.w / 2;
    const cy = VIEW.h / 2;
    const lines = svg('g', { class: 'ovlines' });
    const boxes = svg('g', { class: 'ovnodes' });
    for (const n of nodes) {
      const v = this.#look(n);
      const line = svg('line', { x1: cx, y1: cy, x2: n.x, y2: n.y, class: `ovl ${v.line}` });
      const label = svg('text', { x: (cx + n.x) / 2, y: (cy + n.y) / 2 - 6, class: `ovlab ${v.line}`, 'text-anchor': 'middle' }, v.label);
      line.dataset.key = n.key;
      lines.append(line, label);
      const g = svg('g', { class: `ovnode ${n.kind} ${v.line}${may ? ' movable' : ''}`, transform: `translate(${n.x - NODE.w / 2},${n.y - NODE.h / 2})` },
        svg('title', {}, v.title),
        svg('rect', { width: NODE.w, height: NODE.h, rx: 8, class: 'ovbox' }),
        v.dot ? svg('circle', { cx: 14, cy: 17, r: 6, class: `ovdot ${v.dot}` }) : null,
        svg('text', { x: v.dot ? 26 : 10, y: 22, class: 'ovname' }, n.cfg.name.length > 18 ? `${n.cfg.name.slice(0, 17)}…` : n.cfg.name),
        n.cfg.simulated ? svg('text', { x: NODE.w - 8, y: 22, class: 'ovsim', 'text-anchor': 'end' }, 'SIM') : null,
        svg('text', { x: 10, y: 44, class: 'ovsub' }, v.sub));
      g.dataset.key = n.key;
      g.dataset.state = v.line;
      if (n.kind === 'device') g.dataset.device = n.cfg.id;
      else g.dataset.radio = n.cfg.id;
      if (may) g.addEventListener('pointerdown', (e) => this.#dragStart(e, n, g, line, label));
      boxes.append(g);
    }
    const centre = svg('g', { class: 'ovnode centre', transform: `translate(${cx - 70},${cy - 30})` },
      svg('rect', { width: 140, height: 60, rx: 10, class: 'ovbox' }),
      svg('text', { x: 70, y: 27, class: 'ovname', 'text-anchor': 'middle' }, 'SSA²'),
      svg('text', { x: 70, y: 47, class: 'ovsub', 'text-anchor': 'middle' }, `v${s.app.version}`));
    const pic = svg('svg', { viewBox: `0 0 ${VIEW.w} ${VIEW.h}`, class: 'ovsvg', id: 'ovSvg', role: 'img', 'aria-label': 'Station topology' }, lines, centre, boxes);
    $('ovPic').replaceChildren(pic);
    this.#lists();
  }

  /** Colors and texts of one node: line = link state (tx wins), dot = TX state, sub = latency / frequency. */
  #look(n) {
    const st = n.st || {};
    if (n.kind === 'flex') {
      const online = Boolean(st.online);
      const away = n.cfg.enabled ? 'offline' : 'out of service';
      const tx = st.transmitting;
      const freq = st.txHz ? `${fmtMHz(st.txHz)} ${st.mode || ''}`.trim() : '';
      return {
        line: !online ? 'off' : tx ? 'tx' : 'ok',
        dot: !online || !st.usable ? 'unknown' : tx ? 'tx' : 'idle',
        label: online ? (tx ? 'TX' : '') : away,
        sub: online ? `${freq || 'no TX slice'}${st.interlock ? ` · ${st.interlock}` : ''}` : away,
        title: `${n.cfg.name} (FlexRadio): ${online ? `online${freq ? `, TX ${freq}` : ''}, interlock ${st.interlock || '?'}, rules ${st.rulesEnabled ? 'on' : 'off'}` : away}`,
      };
    }
    const tx = st.tx || 'idle';
    const reach = !st.online ? (st.reach === 'connecting' ? 'conn' : 'off') : st.via === 'http-fallback' ? 'fallback' : 'ok';
    const ms = Number.isFinite(st.latencyMs) ? `${st.latencyMs} ms` : '';
    const sources = st.ptt ? [st.ptt.pttBanks.length ? 'PTT' : '', ...st.ptt.flex.map((r) => `Flex ${this.live.radioName(r)}`)].filter(Boolean) : [];
    const hasTx = this.live.hasTx(n.cfg.id);
    const linkText = { ok: `online${ms ? ` · ${ms}` : ''}`, fallback: `HTTP fallback${ms ? ` · ${ms}` : ''}`, conn: 'connecting', off: 'offline' }[reach];
    const sub = tx === 'tx' || tx === 'hold'
      ? `${tx === 'tx' ? 'TX' : 'hold'}${sources.length ? ` by ${sources.join(', ')}` : ''}`
      : linkText;
    return {
      line: tx === 'tx' && reach !== 'off' ? 'tx' : reach,
      dot: hasTx ? tx : null,
      label: reach === 'off' ? 'offline' : reach === 'conn' ? '…' : ms,
      sub,
      title: `${n.cfg.name}: ${linkText}${st.transport ? `, ${st.transport.toUpperCase()}` : ''}${apiText(st)}${hasTx ? `, TX ${tx}` : ''}${sources.length ? ` (${sources.join(', ')})` : ''}`,
    };
  }

  #lists() {
    const s = this.status;
    const runRow = (r) => el('tr', {},
      el('td', { textContent: r.title }),
      el('td', {}, el('span', { className: `b ${r.final ? (r.state === 'done' ? 'connected' : 'disconnected') : r.waiting ? 'pend' : 'busy'}`, textContent: r.waiting ? 'waiting for TX' : r.state })),
      el('td', { className: 'l', textContent: (this.live.runs.get(r.id) || {}).user || r.source || '' }), // names only from the live (logged-in) feed
      el('td', { className: 'l', textContent: fmtTime(r.endedAt || r.startedAt) }),
      el('td', { className: 'l', textContent: r.reason || '' }));
    $('ovActive').replaceChildren(...s.runs.active.map(runRow));
    $('ovActiveEmpty').hidden = s.runs.active.length > 0;
    $('ovLast').replaceChildren(...s.runs.last.map(runRow));
    $('ovLastEmpty').hidden = s.runs.last.length > 0;
    const c = s.counters;
    const up = s.uptimeS;
    const upText = up >= 86400 ? `${Math.floor(up / 86400)} d ${Math.floor((up % 86400) / 3600)} h` : up >= 3600 ? `${Math.floor(up / 3600)} h ${Math.floor((up % 3600) / 60)} min` : `${Math.floor(up / 60)} min`;
    const row = (label, k) => el('tr', {}, el('td', { textContent: label }), el('td', { className: 'num', textContent: String(c.sinceStart[k]) }), el('td', { className: 'num', textContent: String(c.today[k]) }));
    $('ovCounters').replaceChildren(row('Runs', 'runs'), row('Failed runs', 'errors'), row('Overrides', 'overrides'), row('Reconnects', 'reconnects'));
    $('ovUptime').textContent = `Running for ${upText} (since ${new Date(s.startedAt).toLocaleString()}), version ${s.app.version}.`;
  }

  #dragStart(e, n, g, line, label) {
    if (e.button !== 0) return;
    const pic = $('ovSvg');
    const m = pic.getScreenCTM();
    if (!m) return;
    const inv = m.inverse();
    const at = (ev) => new DOMPoint(ev.clientX, ev.clientY).matrixTransform(inv);
    const p0 = at(e);
    this.drag = { dx: p0.x - n.x, dy: p0.y - n.y, x: n.x, y: n.y, moved: false };
    g.setPointerCapture(e.pointerId);
    g.classList.add('dragging');
    const move = (ev) => {
      const p = at(ev);
      const x = clamp(p.x - this.drag.dx, NODE.w / 2, VIEW.w - NODE.w / 2);
      const y = clamp(p.y - this.drag.dy, NODE.h / 2, VIEW.h - NODE.h / 2);
      this.drag.moved ||= Math.abs(x - n.x) > 2 || Math.abs(y - n.y) > 2;
      Object.assign(this.drag, { x, y });
      g.setAttribute('transform', `translate(${x - NODE.w / 2},${y - NODE.h / 2})`);
      line.setAttribute('x2', x);
      line.setAttribute('y2', y);
      label.setAttribute('x', (VIEW.w / 2 + x) / 2);
      label.setAttribute('y', (VIEW.h / 2 + y) / 2 - 6);
    };
    const end = async () => {
      g.removeEventListener('pointermove', move);
      g.removeEventListener('pointerup', end);
      g.removeEventListener('pointercancel', end);
      g.classList.remove('dragging');
      const d = this.drag;
      this.drag = null;
      if (d.moved) await this.#save({ [n.key]: { x: d.x / VIEW.w, y: d.y / VIEW.h } });
      else this.render();
    };
    g.addEventListener('pointermove', move);
    g.addEventListener('pointerup', end);
    g.addEventListener('pointercancel', end);
  }

  async #save(positions) {
    try {
      await Api.put('/api/overview/positions', { positions });
      await this.live.loadConfig(); // emits 'config' -> refresh
    } catch (e) {
      Toast.show(e.message, 'err', 6000);
      this.render();
    }
  }

  async #resetLayout() {
    const cfg = this.live.config;
    if (!cfg || !confirm('Put every box back to its automatic place?')) return;
    const positions = {};
    for (const r of cfg.flexRadios) positions[`flex:${r.id}`] = null;
    for (const d of cfg.devices) positions[`device:${d.id}`] = null;
    await this.#save(positions);
  }
}

/**
 * Header emergency stop (decision 2026-12-15): one click, no confirm; stops and rolls back every running + queued run.
 * The result reaches every browser (this one too) as a live warning toast.
 */
async function emergencyStop() {
  try {
    await Api.post('/api/emergency-stop');
  } catch (e) {
    Toast.show(e.message, 'err', 7000);
  }
}
