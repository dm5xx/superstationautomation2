'use strict';
// Dashboard: the chosen dashboard (dashboards.js) with its groups and buttons (fire / test) and the run panel with live step cards.

const RUN_STATE = {
  running: 'running', done: 'done', failed: 'failed', cancelled: 'stopped', replaced: 'replaced', shutdown: 'server stopped',
};
const TX_TEXT = { tx: 'is transmitting', hold: 'is in TX hold', unknown: 'is in an unknown TX state' };

/** Renders one run as step cards (active pulses, done green, failed red + reason, waiting orange). */
const RunView = {
  stateText(run, live) {
    if (!run.final) {
      if (run.waiting) return `waits: ${live.deviceName(run.waiting.deviceId)} ${TX_TEXT[run.waiting.txState] || run.waiting.txState}`;
      if (run.phase === 'rollback') return 'rolling back';
      if (run.phase === 'error-chain') return 'error chain running';
      return run.dryRun ? 'testing' : 'running';
    }
    return RUN_STATE[run.state] || run.state;
  },

  stateClass(run) {
    if (!run.final) return run.waiting ? 'wait' : 'active';
    return run.state === 'done' ? 'done' : run.state === 'failed' ? 'failed' : 'stopped';
  },

  card(run, card, nested = false) {
    const s = run.steps[card.path];
    let state = s ? s.state : 'pending';
    if (state === 'active' && run.waiting) state = 'wait';
    const info = [];
    if (s && Number.isFinite(s.ms) && state !== 'active') info.push(`${s.ms} ms`);
    if (s && s.detail) info.push(s.detail);
    const node = el('li', { className: `sc ${state}${nested ? ' nested' : ''}` },
      el('span', { className: 'no', textContent: card.path }),
      el('span', { className: 'sum', textContent: card.summary }),
      info.length ? el('span', { className: 'inf', textContent: info.join(' · ') }) : null,
      s && s.reason ? el('div', { className: 'why', textContent: s.reason }) : null);
    node.dataset.path = card.path;
    node.dataset.state = state;
    return node;
  },

  steps(run) {
    const items = [];
    const add = (cards) => {
      for (const c of cards) {
        items.push(RunView.card(run, c));
        for (const sub of c.checks || []) items.push(RunView.card(run, sub, true));
      }
    };
    add(run.plan.steps);
    const errorShown = run.phase === 'error-chain' || Object.keys(run.steps).some((p) => p.startsWith('E'));
    if (errorShown && run.plan.errorSteps.length) {
      items.push(el('li', { className: 'sep', textContent: 'Error chain' }));
      add(run.plan.errorSteps);
    }
    return el('ol', { className: 'steps' }, ...items);
  },
};

const MAX_RUNS = 5; // active ones first and always all of them (Stop, Override)

class Dashboard {
  constructor(shell, live) {
    this.shell = shell;
    this.live = live;
    this.bar = new DashboardBar(shell, live);
    this.open = new Map(); // run id -> details open (user choice)
    this.clearedAt = Number(localStorage.getItem('ssa.runsCleared')) || 0;
    live.on('config', () => this.render());
    live.on('runs', () => { this.render(); });
    live.on('buttons', () => this.#marks());
    live.on('schedules', () => this.#marks());
    live.on('run', () => { this.renderRuns(); this.#marks(); });
    $('runsClear').addEventListener('click', () => {
      this.clearedAt = Date.now();
      localStorage.setItem('ssa.runsCleared', String(this.clearedAt));
      this.renderRuns();
    });
  }

  render() {
    const cfg = this.live.config;
    const box = $('groups');
    if (!cfg) {
      box.replaceChildren();
      return;
    }
    const shown = this.bar.render();
    const groups = Dashboards.sections(cfg, shown.id);
    $('dashEmpty').hidden = groups.some((g) => g.buttons.length);
    $('dashEmptyText').textContent = cfg.buttons.length ? `"${shown.name}" has no buttons yet. An admin adds them under Settings.`
      : 'No buttons yet. An admin creates devices and buttons under Settings.';
    box.replaceChildren(...groups.map((g) => this.#group(g)));
    this.#marks();
    this.renderRuns();
  }

  #group(g) {
    const key = `ssa.fold.${g.id}`;
    const stored = localStorage.getItem(key);
    const folded = stored === null ? g.collapsed : stored === '1';
    const head = el('div', { className: 'bhead' }, el('span', { className: 'chev' }), el('span', { className: 't', textContent: g.name }),
      el('span', { className: 'v', textContent: `${g.buttons.length} button${g.buttons.length === 1 ? '' : 's'}` }));
    const card = el('div', { className: `card bank grp${folded ? ' fold' : ''}` }, head,
      el('div', { className: 'menu keys' }, ...g.buttons.map((b) => this.#button(b))));
    card.dataset.group = g.id;
    head.addEventListener('click', () => {
      const f = card.classList.toggle('fold');
      localStorage.setItem(key, f ? '1' : '0');
    });
    return card;
  }

  #button(b) {
    const canFire = this.shell.can('chain.fire');
    const main = el('button', { className: 'mbtn ssa', title: b.alt || b.title, disabled: !canFire },
      el('span', { className: 'tt', textContent: b.title }), b.alt ? el('small', { textContent: b.alt }) : null);
    main.dataset.title = b.alt || b.title;
    Color.apply(main, b.style);
    main.addEventListener('click', () => this.fire(b, false));
    const test = el('button', { className: 'tst', textContent: 'test', title: 'Test: dry run, switches nothing', disabled: !canFire });
    test.addEventListener('click', () => this.fire(b, true));
    const later = this.shell.can('schedule.use') ? el('button', { className: 'tst later', textContent: '⏱', title: 'Press this button later ...', ariaLabel: `Press ${b.title} later` }) : null;
    if (later) later.addEventListener('click', () => CountdownDialog.open(b));
    const wrap = el('div', { className: 'bw' }, main, el('span', { className: 'due', hidden: true }), later, test);
    wrap.dataset.button = b.id;
    return wrap;
  }

  /** "TX to PA: FTDX10 to PK is on (DK3BK)": why the chain would fail now, with the names stored in the device. */
  #why(id) {
    const r = this.live.buttons.blocked[id];
    if (!r || !r.pin) return r ? r.text : '';
    const { deviceId, bank, pin, on } = r.pin;
    const labels = DeviceLabels.get(deviceId, () => this.#marks());
    const title = BankLabels.bankTitle(labels, bank) || `bank ${bank}`;
    return `${title}: ${pinLabelText(labels, bank, pin) || `pin ${pin}`} is ${on ? 'on' : 'off'} (${this.live.deviceName(deviceId)})`;
  }

  async fire(b, dry) {
    const why = dry ? '' : this.#why(b.id);
    if (why) { // no mouse, no tooltip: say it here too
      Toast.show(`"${b.title}" is blocked: ${why}`, 'warn', 6000);
      return;
    }
    try {
      const run = await Api.post(`/api/buttons/${encodeURIComponent(b.id)}/${dry ? 'test' : 'fire'}`);
      this.live.runs.set(run.id, { ...run, ...(this.live.runs.get(run.id) || {}) });
      this.open.set(run.id, true);
      this.renderRuns();
      this.#marks();
    } catch (e) {
      Toast.show(e.message, 'err', 6000);
    }
  }

  /** "Active, last run 22:14:03 by op": tooltip of a lit button (the run may be older than what the server remembers). */
  #activeText(id) {
    const run = [...this.live.runs.values()].filter((r) => r.buttonId === id && r.final && !r.dryRun && r.state === 'done').sort((a, b) => b.endedAt - a.endedAt)[0];
    return `Active: the relays are set like this${run ? `, last run ${fmtTime(run.startedAt)}${run.user ? ` by ${run.user}` : ''}` : ''}`;
  }

  /** Running / waiting / blocked / active state on the dashboard buttons. */
  #marks() {
    document.querySelectorAll('#groups .bw').forEach((w) => {
      const run = this.live.activeRunOf(w.dataset.button);
      w.classList.toggle('busy', Boolean(run && !run.waiting));
      w.classList.toggle('wait', Boolean(run && run.waiting));
      const why = run ? '' : this.#why(w.dataset.button); // while it runs, its own steps change the relays
      const main = w.querySelector('.mbtn');
      w.classList.toggle('blocked', Boolean(why));
      const lit = !run && this.live.buttons.active.includes(w.dataset.button);
      w.classList.toggle('lit', lit);
      if (lit) main.setAttribute('aria-current', 'true'); else main.removeAttribute('aria-current');
      const planned = TimetableCard.nextOf(this.live, w.dataset.button);
      const due = w.querySelector('.due');
      due.hidden = !planned;
      due.textContent = planned ? `⏱ ${planned.clock}` : '';
      const notes = [planned ? planned.text : '', lit ? this.#activeText(w.dataset.button) : '', why ? `Blocked: ${why}` : ''].filter(Boolean);
      main.title = (why ? notes : [main.dataset.title, ...notes]).join('\n');
      if (why) main.setAttribute('aria-disabled', 'true'); else main.removeAttribute('aria-disabled');
    });
  }

  renderRuns() {
    for (const id of this.open.keys()) if (!this.live.runs.has(id)) this.open.delete(id); // runs the live list dropped
    const all = [...this.live.runs.values()];
    const active = all.filter((r) => !r.final).sort((a, b) => b.startedAt - a.startedAt);
    const done = all.filter((r) => r.final && r.endedAt > this.clearedAt).sort((a, b) => b.endedAt - a.endedAt).slice(0, Math.max(0, MAX_RUNS - active.length));
    const list = [...active, ...done];
    $('runs').hidden = list.length === 0;
    const waiting = active.filter((r) => r.waiting).length; // the heading tells it while the card is folded
    $('runsNow').textContent = [active.length > waiting ? `${active.length - waiting} running` : '', waiting ? `${waiting} waiting for TX` : ''].filter(Boolean).join(' · ');
    const newestDone = done[0] && done[0].id;
    patchChildren($('runList'), list.map((r) => this.#run(r, !r.final || r.id === newestDone)));
  }

  #run(run, openDefault) {
    const open = this.open.has(run.id) ? this.open.get(run.id) : openDefault;
    const stop = !run.final && this.shell.can('chain.fire') ? el('button', { className: 'x d stop', textContent: 'Stop' }) : null;
    if (stop) {
      stop.addEventListener('click', async (e) => {
        e.preventDefault();
        try { await Api.post(`/api/runs/${encodeURIComponent(run.id)}/cancel`); } catch (err) { Toast.show(err.message, 'err'); }
      });
    }
    const w = run.waiting;
    const ovr = !run.final && w && w.txState === 'unknown' && this.shell.can('tx.override')
      ? el('button', { className: 'x d ovr', textContent: 'Override…', title: 'Switch although the TX state is unknown' }) : null;
    if (ovr) {
      ovr.addEventListener('click', async (e) => {
        e.preventDefault();
        const name = this.live.deviceName(w.deviceId);
        if (!(await OverrideDialog.ask(name, `"${run.title}" switches ${name} for the rest of this run`))) return;
        try { await Api.post(`/api/runs/${encodeURIComponent(run.id)}/override`, { deviceId: w.deviceId }); } catch (err) { Toast.show(err.message, 'err'); }
      });
    }
    const sum = el('summary', {},
      el('b', { textContent: run.title }),
      run.dryRun ? el('span', { className: 'b sim', textContent: 'TEST' }) : null,
      el('span', { className: `rs ${RunView.stateClass(run)}`, textContent: RunView.stateText(run, this.live) }),
      el('span', { className: 'l', textContent: `${fmtTime(run.startedAt)}${run.user ? ` · ${run.user}` : ''}${run.reason ? ` · ${run.reason}` : ''}` }),
      ovr, stop);
    const d = el('details', { className: `run ${RunView.stateClass(run)}`, open }, sum,
      run.warnings.length ? el('ul', { className: 'warns' }, ...run.warnings.map((w) => el('li', { textContent: w }))) : null,
      RunView.steps(run));
    d.dataset.run = run.id;
    d.addEventListener('toggle', () => this.open.set(run.id, d.open));
    return d;
  }
}
