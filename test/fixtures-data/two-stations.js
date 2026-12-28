'use strict';
/**
 * Band buttons for two radios that share two amplifiers on one relay board: no button takes a band or an amplifier
 * away from the other radio. Bank 1 = antennas (0-5 amplifier A, 6-11 amplifier B), bank 2 = radio to amplifier
 * (0-3 A, 6-9 B), bank 3 = pin 0 WARC, pins 1/2 PTT to B.
 */
const AMP_A = { antennas: [0, 1, 2, 3, 4, 5], inputs: [0, 1, 2, 3] };
const AMP_B = { antennas: [6, 7, 8, 9, 10, 11], inputs: [6, 7, 8, 9] };
// band -> antenna relay of A and B; `shared`: both may be on (they go to a switch of their own)
const BANDS = { '10m': { a: 0, b: 6 }, '15m': { a: 1, b: 7 }, '20m': { a: 2, b: 8 }, WARC: { a: 3, b: 9 }, '40m': { a: 4, b: 11, shared: true } };

function builder(deviceId) {
  const pin = (bank, nr, on, extra = {}) => ({ type: 'dc3', deviceId, action: 'pin', bank, pin: nr, on, delayMs: 50, ...extra });
  const allOff = (bank, pins) => pins.map((nr) => ({ bank, pin: nr, on: false }));
  const check = (bank, pins) => ({
    type: 'sub', delayMs: 0,
    checks: [{
      source: { kind: 'dc3', deviceId, bank }, mode: 'once', intervalMs: 500, timeoutMs: 1000, fireAndForget: false, skipInTest: false, delayMs: 0,
      conditions: pins.map((nr) => ({ kind: 'pin', pin: nr, on: false })),
    }],
  });
  /** The antennas of an amplifier no radio is connected to. */
  const release = (amp) => ({ type: 'dc3', deviceId, action: 'off', bank: 1, pins: amp.antennas, delayMs: 50, onlyIf: allOff(2, amp.inputs) });
  const warcOff = pin(3, 0, false, { delayMs: 0, onlyIf: allOff(1, [BANDS.WARC.a, BANDS.WARC.b]) });

  return {
    /** radio {a, b: its input on amplifier A / B, ptt: its PTT relay for B}; amp 'a' | 'b' */
    band(radio, amp, band) {
      const other = amp === 'a' ? 'b' : 'a';
      const [mine, left] = amp === 'a' ? [AMP_A, AMP_B] : [AMP_B, AMP_A];
      const x = BANDS[band];
      return [
        check(2, mine.inputs.filter((nr) => nr !== radio[amp])), // the other radio is not on this amplifier
        pin(2, radio[other], false),
        release(left),
        ...(x.shared ? [] : [check(1, [x[other]])]), // the other amplifier does not use this band
        pin(2, radio[amp], true),
        pin(1, x[amp], true),
        ...(amp === 'b' ? [pin(3, radio.ptt, true)] : []),
        band === 'WARC' ? pin(3, 0, true, { delayMs: 0 }) : warcOff,
      ];
    },
    free(radio) {
      return [pin(2, radio.a, false), pin(2, radio.b, false), release(AMP_A), release(AMP_B), warcOff];
    },
  };
}

module.exports = { builder, BANDS };
