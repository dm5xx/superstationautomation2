'use strict';
// Time control on the dashboard: the card "Timetable" (schedules, countdowns), the schedule form (admin) and the countdown
// of a button. The due times come from the server (live.schedules): its time zone counts, not the one of this browser.

const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
const SOON_MS = 24 * 3600000; // a button shows its next time when it is that close

/** Time texts in the zone of SSA². */
const ScheduleText = {
  clock: (ms, zone) => new Date(ms).toLocaleTimeString('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit' }),
  /** "UTC", "local time", and with the name of the zone when this browser lives in another one than SSA² */
  zone: (utc, zone) => (utc ? 'UTC' : zone === Intl.DateTimeFormat().resolvedOptions().timeZone ? 'local time' : `local time (${zone})`),
  /** "Wed, 6 Jan, 18:00 UTC" */
  when(ms, utc, zone) {
    const timeZone = utc ? 'UTC' : zone;
    const day = new Date(ms).toLocaleDateString('en-GB', { timeZone, weekday: 'short', day: 'numeric', month: 'short' });
    return `${day}, ${ScheduleText.clock(ms, timeZone)} ${ScheduleText.zone(utc, zone)}`;
  },
  /** "in 29 min", "in 2 h 5 min", "in 3 days". Rounded, not up: the clocks of browser and SSA² differ a little, and 10 min must not read 11. */
  left(ms) {
    const min = Math.max(1, Math.round(ms / 60000));
    if (min < 60) return `in ${min} min`;
    if (min < 1440) return `in ${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`;
    const days = Math.floor(min / 1440);
    return `in ${days} day${days === 1 ? '' : 's'}`;
  },
};

/** "Press 40 m in ... minutes". */
const CountdownDialog = {
  open(button) {
    const minutes = el('input', { id: 'cdMin', type: 'number', min: 1, max: 1440, step: 1, value: 30, required: true, className: 'narrow' });
    const quick = el('div', { className: 'row' }, ...[5, 10, 30, 60, 120].map((n) => {
      const b = el('button', { type: 'button', className: 'x mini', textContent: n < 60 ? `${n} min` : `${n / 60} h` });
      b.addEventListener('click', () => { minutes.value = n; });
      return b;
    }));
    formDialog({
      title: `Press "${button.title}" later`, okText: 'Start',
      rows: [...field('In how many minutes', minutes, 'schedules.countdown'), el('span'), quick],
      onOk: async () => {
        await Api.post('/api/countdowns', { buttonId: button.id, minutes: Number(minutes.value) });
        Toast.show(`"${button.title}" will be pressed in ${minutes.value} min.`);
      },
    });
  },
};

/** New or changed schedule (admin). */
class ScheduleForm {
  constructor(live) {
    this.live = live;
  }

  open(schedule = null) {
    const cfg = this.live.config;
    if (!cfg.buttons.length) {
      Toast.show('Create a button first (Settings > Buttons).', 'warn');
      return;
    }
    const s = schedule ? clone(schedule) : {
      id: '', name: '', enabled: true, buttonId: cfg.buttons[0].id, kind: 'weekly', utc: true, time: '18:00', days: [0, 1, 2, 3, 4, 5, 6], date: '', event: 'set', offsetMin: 0,
    };
    const zone = this.live.schedules.zone;
    const name = el('input', { id: 'scName', value: s.name, maxLength: 60, placeholder: 'empty = the title of the button' });
    const button = el('select', { id: 'scButton' }, ...cfg.buttons.map((b) => opt(b.id, Dashboards.buttonLabel(cfg, b), b.id === s.buttonId)));
    const kind = el('select', { id: 'scKind' }, opt('weekly', 'On days of the week', s.kind === 'weekly'), opt('once', 'Once, on a date', s.kind === 'once'), opt('sun', 'At sunrise or sunset', s.kind === 'sun'));
    const date = el('input', { id: 'scDate', type: 'date', value: s.date });
    const time = el('input', { id: 'scTime', type: 'time', value: s.time });
    const utc = el('select', { id: 'scUtc' }, opt('utc', 'UTC', s.utc), opt('local', `Local time of SSA² (${zone})`, !s.utc));
    const days = DAY_ORDER.map((d) => {
      const box = el('input', { type: 'checkbox', checked: s.days.includes(d) });
      box.dataset.day = String(d);
      return box;
    });
    const dayRow = el('div', { className: 'row', id: 'scDays' }, ...days.map((box) => el('label', { className: 'chk' }, box, ` ${ScheduleTimes.DAYS[box.dataset.day]}`)));
    const event = el('select', { id: 'scEvent' }, opt('rise', 'Sunrise', s.event === 'rise'), opt('set', 'Sunset', s.event === 'set'));
    const offset = el('input', { id: 'scOffset', type: 'number', min: 0, max: 180, step: 1, value: Math.abs(s.offsetMin), className: 'narrow' });
    const side = el('select', { id: 'scSide' }, opt('before', 'minutes before', s.offsetMin < 0), opt('after', 'minutes after', s.offsetMin >= 0));
    const locator = el('input', { id: 'scLocator', value: cfg.settings.locator, maxLength: 6, placeholder: 'e.g. JO62 or JO62qm', spellcheck: false });
    const rows = {
      date: field('Date', date), time: field('Time', time), utc: field('Time zone', utc), days: field('Days', dayRow),
      sun: field('When', el('div', { className: 'row' }, offset, side, event)), locator: field('Your locator', locator, 'schedules.locator'),
    };
    const shown = { weekly: ['time', 'utc', 'days'], once: ['date', 'time', 'utc'], sun: ['sun', 'locator', 'days'] };
    const refresh = () => { for (const [k, nodes] of Object.entries(rows)) for (const n of nodes) n.hidden = !shown[kind.value].includes(k); };
    kind.addEventListener('change', refresh);
    formDialog({
      title: schedule ? `Change "${s.name}"` : 'New entry in the timetable',
      rows: [...field('Press the button', button), ...field('When', kind, 'schedules'), ...Object.values(rows).flat(), ...field('Name', name)],
      onOk: async () => {
        const place = locator.value.trim();
        if (kind.value === 'once' && !date.value) throw new Error('Choose a date.');
        if (kind.value !== 'sun' && !time.value) throw new Error('Enter a time.');
        if (kind.value !== 'once' && !days.some((b) => b.checked)) throw new Error('Choose at least one day.');
        if (kind.value === 'sun' && !ScheduleTimes.LOCATOR.test(place)) throw new Error('Enter your locator, for example JO62 or JO62qm: sunrise and sunset depend on the place.');
        const title = cfg.buttons.find((b) => b.id === button.value).title;
        const next = {
          ...s, buttonId: button.value, name: name.value.trim() || title, kind: kind.value, utc: utc.value === 'utc', time: time.value || s.time,
          days: days.filter((b) => b.checked).map((b) => Number(b.dataset.day)), date: date.value, event: event.value,
          offsetMin: (side.value === 'before' ? -1 : 1) * Math.round(Number(offset.value) || 0) || 0,
        };
        if (!schedule) next.id = idFrom(next.name, cfg.schedules.map((x) => x.id), 'schedule');
        await mutateConfig(this.live, (c) => {
          if (next.kind === 'sun') c.settings.locator = place;
          putItem(c.schedules, next, schedule, { what: 'entry', keep: ['enabled'] });
        });
        const due = (await Api.get('/api/schedules')).schedules.find((x) => x.id === next.id);
        if (next.kind === 'once' && due && next.enabled && !due.next) Toast.show(`${next.name} saved, but this time is already over: it will not be pressed.`, 'warn', 8000);
        else Toast.show(`${next.name} saved.`);
      },
    });
    refresh();
  }
}

/** Card "Timetable" on the dashboard: what is pressed next, switches for operators, countdowns. */
class TimetableCard {
  constructor(shell, live) {
    this.shell = shell;
    this.live = live;
    this.form = new ScheduleForm(live);
    this.fold = new CardFold($('ttCard'), 'ssa-timetable', { open: true });
    $('ttAdd').addEventListener('click', () => this.form.open());
    live.on('config', () => this.render());
    live.on('schedules', () => this.render());
    setInterval(() => this.render(), 20000); // "in 29 min" goes on
  }

  render() {
    const cfg = this.live.config;
    if (!cfg) return;
    const { countdowns, schedules, missedCountdowns = [] } = this.live.schedules;
    const state = new Map(schedules.map((s) => [s.id, s]));
    const due = (s) => (state.get(s.id) || {}).next || Infinity;
    const list = [...cfg.schedules].sort((a, b) => due(a) - due(b));
    $('ttCard').hidden = !list.length && !countdowns.length && !missedCountdowns.length && !this.shell.can('config.write');
    $('ttEmpty').hidden = list.length + countdowns.length + missedCountdowns.length > 0;
    const times = [...countdowns.map((c) => c.at), ...list.map(due)].filter(Number.isFinite);
    $('ttNext').textContent = times.length ? `next ${ScheduleText.left(Math.min(...times) - Date.now())}` : '';
    const focus = this.#focused();
    patchChildren($('ttRows'), [...missedCountdowns.map((c) => this.#missedCountdown(c)), ...countdowns.map((c) => this.#countdown(c)), ...list.map((s) => this.#schedule(s, state.get(s.id) || {}))]);
    if (focus) focus();
  }

  /** The times change every minute and redraw the rows: gives the keyboard focus back to the same control. */
  #focused() {
    const at = document.activeElement;
    const row = at && $('ttRows').contains(at) ? at.closest('tr') : null;
    if (!row) return null;
    const controls = (tr) => [...tr.querySelectorAll('input,button')];
    const i = controls(row).indexOf(at);
    return () => {
      if (at.isConnected) return;
      const same = [...$('ttRows').children].find((tr) => tr.dataset.row === row.dataset.row);
      if (same && controls(same)[i]) controls(same)[i].focus();
    };
  }

  #end(c, text, label) {
    if (!this.shell.can('schedule.use')) return null;
    const b = el('button', { className: 'x d mini', textContent: text, ariaLabel: label });
    b.addEventListener('click', async () => {
      try { await Api.del(`/api/countdowns/${encodeURIComponent(c.id)}`); } catch (e) { Toast.show(e.message, 'err'); }
    });
    return b;
  }

  /** A countdown that was not pressed stays until somebody has seen it. */
  #missedCountdown(c) {
    const title = this.#title(c.buttonId);
    const row = el('tr', {}, el('td', { textContent: '⏱' }), el('td', {}, el('b', { textContent: title })), el('td', { className: 'warn', textContent: 'countdown missed, not pressed' }),
      el('td', {}, ScheduleText.when(c.at, false, this.live.schedules.zone), el('div', { className: 'l warn', textContent: c.reason })), el('td', { className: 'acts' }, this.#end(c, 'OK', `Put away: ${title} was missed`)));
    row.dataset.missed = c.buttonId;
    row.dataset.row = c.id;
    return row;
  }

  #title(id) {
    const b = this.live.config.buttons.find((x) => x.id === id);
    return b ? Dashboards.buttonLabel(this.live.config, b) : id;
  }

  #countdown(c) {
    const stop = this.#end(c, 'Cancel', `Cancel the countdown of ${this.#title(c.buttonId)}`);
    const row = el('tr', {}, el('td', { textContent: '⏱' }), el('td', {}, el('b', { textContent: this.#title(c.buttonId) })),
      el('td', { textContent: `${ScheduleText.left(c.at - Date.now())}${c.user ? `, started by ${c.user}` : ''}` }), el('td', { textContent: ScheduleText.when(c.at, false, this.live.schedules.zone) }), el('td', { className: 'acts' }, stop));
    row.dataset.countdown = c.buttonId;
    row.dataset.row = c.id;
    return row;
  }

  #schedule(s, { next = null, missed = null }) {
    const on = el('input', { type: 'checkbox', checked: s.enabled, disabled: !this.shell.can('schedule.use'), ariaLabel: `${s.name} on`, title: this.shell.can('schedule.use') ? 'On or off' : 'Only admins and operators can switch this' });
    on.addEventListener('change', async () => {
      try {
        await Api.put(`/api/schedules/${encodeURIComponent(s.id)}/enabled`, { enabled: on.checked });
      } catch (e) {
        Toast.show(e.message, 'err', 6000);
        this.render();
      }
    });
    const edit = el('button', { className: 'x mini', textContent: 'Edit', ariaLabel: `Edit ${s.name}` });
    edit.addEventListener('click', () => this.form.open(s));
    const del = el('button', { className: 'x d mini', textContent: 'Delete', ariaLabel: `Delete ${s.name}` });
    del.addEventListener('click', () => formDialog({
      title: `Delete "${s.name}"`, okText: 'Delete', rows: [el('p', { className: 'l full', textContent: 'The button stays. It is only no longer pressed by the clock.' })],
      onOk: () => mutateConfig(this.live, (c) => { c.schedules = c.schedules.filter((x) => x.id !== s.id); }),
    }));
    const title = this.#title(s.buttonId);
    const { zone } = this.live.schedules;
    const when = !s.enabled ? 'switched off' : next ? `${ScheduleText.when(next, s.kind !== 'sun' && s.utc, zone)} (${ScheduleText.left(next - Date.now())})` : 'over';
    const row = el('tr', { className: s.enabled && next ? '' : 'dim' }, el('td', {}, on),
      el('td', {}, el('b', { textContent: s.name }), s.name === title ? null : el('div', { className: 'l', textContent: `presses ${title}` })),
      el('td', { textContent: ScheduleTimes.text(s) }),
      el('td', {}, when, missed ? el('div', { className: 'l warn', textContent: `missed ${ScheduleText.when(missed.at, s.kind !== 'sun' && s.utc, zone)}: ${missed.reason}` }) : null),
      el('td', { className: 'acts' }, ...(this.shell.can('config.write') ? [edit, ' ', del] : [])));
    row.dataset.schedule = s.id;
    row.dataset.row = s.id;
    return row;
  }

  /** Next time button `id` is pressed by the clock within a day: {text, clock} in the zone of the entry, or null. */
  static nextOf(live, id) {
    const { countdowns, schedules, zone } = live.schedules;
    const mine = new Map((live.config ? live.config.schedules : []).filter((s) => s.buttonId === id).map((s) => [s.id, s.kind !== 'sun' && s.utc]));
    const [first] = [
      ...countdowns.filter((c) => c.buttonId === id).map((c) => ({ at: c.at, utc: false })),
      ...schedules.filter((s) => mine.has(s.id) && s.next).map((s) => ({ at: s.next, utc: mine.get(s.id) })),
    ].sort((a, b) => a.at - b.at);
    if (!first || first.at - Date.now() > SOON_MS) return null;
    const { at, utc } = first;
    return { text: `Pressed by the clock ${ScheduleText.when(at, utc, zone)}`, clock: `${ScheduleText.clock(at, utc ? 'UTC' : zone)} ${utc ? 'UTC' : 'local'}` };
  }
}
