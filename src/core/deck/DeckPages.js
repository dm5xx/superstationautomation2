'use strict';
const Dashboards = require('../shared/Dashboards');
const DeckArt = require('../shared/DeckArt');
const BankLabels = require('../shared/BankLabels');
const StepText = require('../shared/StepText');
const { waitingOf } = require('../exec/CommandBuilder');

const DONE_MS = 3000; // how long "just done" / "failed" stay on a key
const FAILED_MS = 10000;
const GOLD = { accent: '#d4af37', bg: '#24272d', fg: '#ffffff' };
const BLUE = { accent: '#4da6ff', bg: '#24272d', fg: '#ffffff' };
const GREEN = DeckArt.STYLE;
const ASK_TEXT = 'TX state unknown: confirm in SSA²';
/** Refusals of BankSwitcher on a key: [mark, short text]. 'override' is missing: only the press asks, then the answer is shown. */
const SHUT = { offline: ['dead', 'not connected'], maintenance: ['blocked', 'maintenance, wait'], busy: ['blocked', 'a chain is running'], tx: ['tx', 'is transmitting'] };
/** Mark of a running chain: it may wait for the end of a transmission or for an answer only a person can give. */
const runMark = (r) => (!r.waiting ? 'run' : r.waiting.txState === 'unknown' ? 'ask' : 'wait');
const RUN_TEXT = { run: 'is running', wait: 'waits for the end of TX', ask: ASK_TEXT };

/**
 * What a StreamDeck shows at a place in SSA² (user decision 2027-01-01): always made from the current configuration and
 * state, nothing is stored on the StreamDeck. A place is a path: [] = the dashboard (its groups, then the devices),
 * [{at:'group', id}], [{at:'device', id}], [{at:'device', id}, {at:'bank', bank}], [{at:'dashboards'}].
 * One object is made per drawing; it reads the state once.
 */
class DeckPages {
  /**
   * @param {{cfg:object, buttons:{blocked:object, active:string[]}, runs:object[], devices:{info:(id:string)=>object|null},
   *          labels:(id:string)=>object|null, tx:(id:string)=>string, refusal:(id:string)=>{code:string}|null, now:number}} state
   *   runs: ExecutionEngine.runs(); labels: names stored in a caesar board (null = not known); refusal: BankSwitcher.refusal
   */
  constructor({ cfg, buttons, runs, devices, labels, tx, refusal, now }) {
    Object.assign(this, { cfg, buttons, devices, labels, tx, refusal, now });
    this.changesAt = Infinity; // when a mark that was drawn ends by itself
    this.running = new Map();
    this.last = new Map();
    this.newestDone = null; // only the newest one gets the tick: an older one may be undone by now
    for (const r of runs) { // active ones first, then the finished ones, newest first
      if (r.dryRun) continue;
      if (r.final) {
        if (!this.last.has(r.buttonId)) this.last.set(r.buttonId, r);
        if (r.state === 'done' && !this.newestDone) this.newestDone = r;
      } else this.running.set(r.buttonId, r);
    }
  }

  /** The dashboard to show: the chosen one while it exists, else the first. */
  dashboard(wanted) {
    return Dashboards.pick(this.cfg, wanted);
  }

  /** The path as far as it still exists (a group or a device may have been deleted meanwhile). */
  valid(path, dashboardId) {
    const out = [];
    for (const p of path) {
      const ok = p.at === 'group' ? this.#sections(dashboardId).some((s) => s.id === p.id)
        : p.at === 'device' ? this.cfg.devices.some((d) => d.id === p.id)
          : p.at === 'bank' ? out.length > 0 && p.bank < this.#device(out[0].id).banks
            : this.cfg.dashboards.length > 1;
      if (!ok) break;
      out.push(p);
    }
    return out;
  }

  /** Name of the place, for the key in the bottom row of the large StreamDeck. */
  title(path, dashboardId) {
    const p = path[path.length - 1];
    if (!p) return this.dashboard(dashboardId).name;
    if (p.at === 'group') return this.#sections(dashboardId).find((s) => s.id === p.id).name;
    if (p.at === 'dashboards') return 'Dashboards';
    const id = path[0].id;
    return p.at === 'bank' && this.#device(id).banks > 1 ? this.#bankName(id, p.bank) : this.#device(id).name;
  }

  /** The keys of a place in order: [{id, face, act}]; `face` for DeckArt.draw, `act` = what a press does (null = nothing). */
  keys(path, dashboardId) {
    const p = path[path.length - 1];
    if (!p) return this.#home(dashboardId);
    if (p.at === 'dashboards') return this.cfg.dashboards.map((d) => this.#dashboardKey(d, d.id === dashboardId));
    if (p.at === 'group') return this.#sections(dashboardId).find((s) => s.id === p.id).buttons.map((b) => this.#button(b));
    if (p.at === 'bank') return this.#bank(path[0].id, p.bank);
    const d = this.#device(p.id);
    if (d.banks === 1) return this.#bank(d.id, 0);
    return Array.from({ length: d.banks }, (_, b) => this.#bankKey(d, b));
  }

  // ---------- dashboard
  #sections(dashboardId) {
    return Dashboards.sections(this.cfg, dashboardId).filter((s) => s.buttons.length);
  }

  /** One group only: its buttons at once, a key for the group would be one press for nothing. */
  #home(dashboardId) {
    const sections = this.#sections(dashboardId);
    const groups = sections.length === 1 ? sections[0].buttons.map((b) => this.#button(b)) : sections.map((s) => this.#group(s));
    return [...groups, ...this.cfg.devices.map((d) => this.#deviceKey(d))];
  }

  #group(s) {
    const lit = s.buttons.filter((b) => this.buttons.active.includes(b.id) && !this.running.has(b.id));
    const marks = s.buttons.map((b) => this.running.get(b.id)).filter(Boolean).map(runMark);
    const mark = ['ask', 'wait', 'run'].find((m) => marks.includes(m)) || null;
    const sub = lit.length ? lit.map((b) => DeckArt.buttonFace(b).text).join(', ') : '';
    return { id: `group:${s.id}`, face: { kind: 'action', text: s.name, sub, icon: 'group', style: GOLD, mark }, act: { do: 'open', to: { at: 'group', id: s.id } } };
  }

  #dashboardKey(d, now) {
    return { id: `dashboard:${d.id}`, face: { kind: 'action', text: d.name, icon: 'boards', style: GOLD, on: now }, act: { do: 'dashboard', id: d.id } };
  }

  #button(b) {
    const run = this.running.get(b.id);
    const blocked = run ? null : this.buttons.blocked[b.id]; // while it runs, its own steps change the relays
    const last = run ? null : this.#recent(b.id);
    const mark = run ? runMark(run) : last || (blocked ? 'blocked' : null);
    return {
      id: `button:${b.id}`,
      face: { ...DeckArt.buttonFace(b), on: !run && this.buttons.active.includes(b.id), mark },
      act: run ? { do: 'note', text: RUN_TEXT[mark] } // a second press would start it again
        : blocked ? { do: 'note', text: this.#why(blocked) } : { do: 'fire', id: b.id },
    };
  }

  #recent(buttonId) {
    const r = this.last.get(buttonId);
    const mark = r && (r.state === 'done' ? 'done' : r.state === 'failed' ? 'fail' : null);
    if (!mark || (mark === 'done' && r !== this.newestDone)) return null;
    const ends = r.endedAt + (mark === 'done' ? DONE_MS : FAILED_MS);
    if (ends <= this.now) return null;
    this.changesAt = Math.min(this.changesAt, ends);
    return mark;
  }

  /** Why a button is blocked, with the name of the relay when the board knows it. */
  #why(reason) {
    if (!reason.pin) return reason.text;
    const { deviceId, bank, pin, on } = reason.pin;
    return `${BankLabels.pinLabelText(this.labels(deviceId), bank, pin) || `pin ${pin}`} is ${on ? 'on' : 'off'}`;
  }

  // ---------- devices
  #device(id) {
    return this.cfg.devices.find((d) => d.id === id);
  }

  #online(id) {
    const info = this.devices.info(id);
    return Boolean(info && info.online);
  }

  #deviceKey(d) {
    const tx = ['tx', 'hold'].includes(this.tx(d.id));
    const mark = !this.#online(d.id) ? 'dead' : tx ? 'onair' : null;
    return { id: `device:${d.id}`, face: { kind: 'action', text: d.name, icon: 'bank', style: BLUE, mark }, act: { do: 'open', to: { at: 'device', id: d.id } } };
  }

  #bankName(id, bank) {
    return BankLabels.bankTitle(this.labels(id), bank) || `Bank ${bank}`;
  }

  #bankKey(d, bank) {
    return {
      id: `bank:${d.id}:${bank}`, act: { do: 'open', to: { at: 'bank', bank } },
      face: { kind: 'action', text: this.#bankName(d.id, bank), icon: 'bank', style: BLUE, mark: this.#online(d.id) ? null : 'dead' },
    };
  }

  /** Why no relay of the device can be switched now: [mark, text], or null. */
  #shut(id, known) {
    const no = this.refusal(id);
    if (no && SHUT[no.code]) return SHUT[no.code];
    return known ? null : ['blocked', 'no status yet'];
  }

  /** Virtual buttons, BCD codes and the remaining relays of a bank, like the bank view. */
  #bank(id, bank) {
    const info = this.devices.info(id);
    const status = info && info.status;
    const value = status ? status.values[bank] : undefined;
    const known = Number.isInteger(value);
    const labels = this.labels(id);
    const lit = (status && status.buttons && status.buttons[bank]) || 0;
    const waits = waitingOf(status, bank);
    const shut = this.#shut(id, known);
    // state 'later': ordered, the device switches it on later; a press takes the order back
    const key = (req, name, state, text, sub, style) => ({
      id: `relay:${id}:${bank}:${name}`,
      face: { kind: 'action', text, sub: shut && state === 'later' ? 'goes on later' : sub, style, on: state === 'on', mark: shut ? shut[0] : state === 'later' ? 'later' : null },
      act: shut ? { do: 'note', text: shut[1] } : { do: 'switch', device: id, req: { bank, ...req, on: state === 'off' } },
    });
    return [
      ...BankLabels.virtualButtons(labels, bank).map((v) => key({ button: v.index }, `v${v.index}`, known ? BankLabels.buttonState(labels, bank, v.index, { on: lit, waits }) : 'off', v.text || `V${v.index}`, v.text ? `V${v.index}` : '', GOLD)),
      ...BankLabels.bcdGroups(labels, bank).flatMap((g) => g.codes.map((c) => key({ group: g.group, code: c.code }, `c${g.group}:${c.code}`,
        known ? BankLabels.codeState(value, waits, g.group, c.code) : 'off', c.text || `${c.code}`, g.title, BLUE))),
      ...BankLabels.singlePins(labels, bank, StepText.PINS).map((p) => {
        const text = BankLabels.pinLabelText(labels, bank, p);
        return key({ pin: p }, `${p}`, known ? BankLabels.pinState(value, waits, p) : 'off', text || `${p}`, text ? `${p}` : 'relay', GREEN);
      }),
    ];
  }
}

module.exports = { DeckPages, DONE_MS, FAILED_MS, ASK_TEXT };
