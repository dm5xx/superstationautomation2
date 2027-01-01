/* Shared by the server (require) and the browser UI (served as /shared/BankLabels.js, sets window.BankLabels): the names a
 * caesar board stores for its relays, virtual buttons and BCD codes (GET /api/settings, see IDeviceConnection.labels).
 * Every function takes the labels object or null (board without names). No I/O. */
(function factory(root, make) {
  if (typeof module === 'object' && module.exports) module.exports = make();
  else root.BankLabels = make();
}(typeof self !== 'undefined' ? self : this, () => {
  'use strict';

  /** Two-line caesar label as one text. */
  const labelText = (lines) => (Array.isArray(lines) ? lines.filter(Boolean).join(' ') : '');

  /** Pin label (array of lines or text); '' when unknown. */
  function pinLabelText(labels, bank, pin) {
    const l = labels && Array.isArray(labels.labels) && labels.labels[bank] ? labels.labels[bank][pin] : null;
    return typeof l === 'string' ? l : labelText(l);
  }

  /** Name of a bank; '' when it has none. */
  const bankTitle = (labels, bank) => String((labels && Array.isArray(labels.titles) && labels.titles[bank]) || '').trim();

  /** Virtual buttons of a bank: [{index, text}]; empty when the device has none. */
  function virtualButtons(labels, bank) {
    const list = (labels && labels.virtual && labels.virtual[bank]) || [];
    return list.map((v, index) => ({ index, text: labelText(v.label) }));
  }

  /** Relays of a virtual button as a mask; undefined when not known. */
  function buttonPins(labels, bank, button) {
    const v = ((labels && labels.virtual && labels.virtual[bank]) || [])[button];
    return v && Number.isInteger(v.pins) ? v.pins : undefined;
  }

  /**
   * What the key of a virtual button shows. `bank`: {on: buttons that are on (ordered), waits: relays that go on later}.
   * @returns {'on'|'later'|'off'} later: one of its relays is not on yet
   */
  function buttonState(labels, bank, button, { on, waits }) {
    if (!(on & (1 << button))) return 'off';
    const pins = buttonPins(labels, bank, button);
    return waits & (pins === undefined ? 0xffff : pins) ? 'later' : 'on';
  }

  /** What the key of a BCD code shows: while a relay of its group waits, only the ordered code is marked. */
  function codeState(value, waits, group, code) {
    const nibble = (v) => (v >> (4 * group)) & 0xf;
    if (nibble(value | waits) !== code) return 'off';
    return nibble(waits) ? 'later' : 'on';
  }

  /** What the key of a relay shows. */
  const pinState = (value, waits, pin) => (value & (1 << pin) ? 'on' : waits & (1 << pin) ? 'later' : 'off');

  /** BCD groups of a bank: [{group, title, codes:[{code, text}]}]; empty when the device has none. */
  function bcdGroups(labels, bank) {
    const list = (labels && labels.bcd && labels.bcd[bank]) || [];
    return list.map((g) => ({ group: g.group, title: g.title || `BCD group ${g.group}`, codes: g.codes.map(([code, ...lines]) => ({ code, text: labelText(lines) })) }));
  }

  function buttonLabelText(labels, bank, button) {
    const v = virtualButtons(labels, bank)[button];
    return v ? v.text : '';
  }

  function codeLabelText(labels, bank, group, code) {
    const g = bcdGroups(labels, bank).find((x) => x.group === group);
    const c = g && g.codes.find((x) => x.code === code);
    return c ? c.text : '';
  }

  /** Relays that exist: all, or what the device says (`pins`, the antennas of an Antenna Genius). */
  const pinList = (labels, pins) => Array.from({ length: pins }, (_, p) => p).filter((p) => !(labels && Array.isArray(labels.pins)) || labels.pins.includes(p));

  /** Relays that are switched one by one: the board refuses single relays of a BCD group. */
  function singlePins(labels, bank, pins) {
    const groups = bcdGroups(labels, bank);
    return pinList(labels, pins).filter((p) => !groups.some((g) => g.group === p >> 2));
  }

  const isObject = (v) => Boolean(v) && typeof v === 'object';
  const perBank = (list, good) => Array.isArray(list) && list.every((bank) => Array.isArray(bank) && bank.every(good));

  /** What a board sent as its settings -> labels object, without the parts that have a wrong form; null = no names. */
  function checked(settings) {
    if (!isObject(settings) || !Array.isArray(settings.titles) || !Array.isArray(settings.labels)) return null;
    const out = { titles: settings.titles, labels: settings.labels };
    if (perBank(settings.virtual, isObject)) out.virtual = settings.virtual;
    if (perBank(settings.bcd, (g) => isObject(g) && Number.isInteger(g.group) && Array.isArray(g.codes) && g.codes.every(Array.isArray))) out.bcd = settings.bcd;
    return out;
  }

  return { checked, pinList, labelText, pinLabelText, bankTitle, virtualButtons, buttonPins, buttonState, codeState, pinState, bcdGroups, buttonLabelText, codeLabelText, singlePins };
}));
