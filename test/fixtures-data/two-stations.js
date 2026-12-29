'use strict';
/**
 * Band buttons for two radios that share two amplifiers on one relay board: no button takes a band or an amplifier
 * away from the other radio. Bank 1 = antennas (0-5 amplifier A, 6-11 amplifier B), bank 2 = radio to amplifier
 * (0-3 A, 6-9 B), bank 3 = pin 0 WARC, pins 1/2 PTT to B.
 * 10/15/20 m and WARC share one feed line (user 2026-12-29): while one amplifier is on WARC, the other one gets none of 10/15/20 m
 * and the other way round; 10, 15 and 20 m may be used together.
 * 40 m, loop and 6 m go through a second board (`switchId`, bank 0 = amplifier A, bank 1 = B; pin 0 = 40 m vertical, 1 = loop,
 * 2 = 6 m, 3 = 80/160 m): both amplifiers may use it, but never the same antenna.
 * The 80/160 m antenna is tuned by one of the relays 8 (160 m), 9 (80 m SSB), 11 (80 m CW) of bank 3 (`tune`; the board keeps
 * 8-11 exclusive). The PTT relays are switched but do not count for the lit button (not in use, user 2026-12-29). Only who owns the antenna switches them; they stay as they are when the antenna is given back.
 */
const AMP_A = { antennas: [0, 1, 2, 3, 4, 5], inputs: [0, 1, 2, 3] };
const AMP_B = { antennas: [6, 7, 8, 9, 10, 11], inputs: [6, 7, 8, 9] };
// band -> antenna relay of A and B; `port`: the relays go to the second board, this pin there is the antenna
const BANDS = { '10m': { a: 0, b: 6 }, '15m': { a: 1, b: 7 }, '20m': { a: 2, b: 8 }, WARC: { a: 3, b: 9 }, '40m': { a: 4, b: 11, port: 0 }, Loop: { a: 4, b: 11, port: 1 }, '6m': { a: 4, b: 11, port: 2 },
  '80m SSB': { a: 4, b: 11, port: 3, tune: 9 }, '80m CW': { a: 4, b: 11, port: 3, tune: 11 }, '160m': { a: 4, b: 11, port: 3, tune: 8 } };
const HIGH_BANDS = ['10m', '15m', '20m'];
/** The bands the other amplifier must not be on: the same one, and the other side of the shared feed line. */
function conflicts(band) {
  if (band === 'WARC') return [band, ...HIGH_BANDS];
  return HIGH_BANDS.includes(band) ? [band, 'WARC'] : [band];
}

function builder(boardId, switchId) {
  const deviceId = boardId;
  const pin = (bank, nr, on, extra = {}) => ({ type: 'dc3', deviceId, action: 'pin', bank, pin: nr, on, delayMs: 50, ...extra });
  const allOff = (bank, pins) => pins.map((nr) => ({ bank, pin: nr, on: false }));
  const check = (bank, pins, id = deviceId) => ({
    type: 'sub', delayMs: 0,
    checks: [{
      source: { kind: 'dc3', deviceId: id, bank }, mode: 'once', intervalMs: 500, timeoutMs: 1000, fireAndForget: false, skipInTest: false, delayMs: 0,
      conditions: pins.map((nr) => ({ kind: 'pin', pin: nr, on: false })),
    }],
  });
  /** Takes the radio off an amplifier. Never a plain "pin off": the board clears the whole group then, the other radio too. */
  const leave = (input) => ({ type: 'dc3', deviceId, action: 'off', bank: 2, pins: [input], delayMs: 50 });
  /** The antennas of an amplifier no radio is connected to. */
  const release = (amp) => ({ type: 'dc3', deviceId, action: 'off', bank: 1, pins: amp.antennas, delayMs: 50, onlyIf: allOff(2, amp.inputs) });
  /** Gives the antenna of the second board back, only if the board says so: relay to the second board `on`, inputs all off. */
  const givePort = (amp, on, inputs = []) => ({
    type: 'dc3', deviceId: switchId, action: 'off', bank: PORT[amp], pins: PORT_PINS, delayMs: 50,
    onlyIf: [{ bank: 1, pin: BANDS['40m'][amp], on }, ...allOff(2, inputs)].map((c) => ({ deviceId, ...c })),
  });
  const warcOff = pin(3, 0, false, { delayMs: 0, onlyIf: allOff(1, [BANDS.WARC.a, BANDS.WARC.b]) });

  return {
    /** radio {a, b: its input on amplifier A / B, ptt: its PTT relay for B}; amp 'a' | 'b' */
    band(radio, amp, band) {
      const other = amp === 'a' ? 'b' : 'a';
      const [mine, left] = amp === 'a' ? [AMP_A, AMP_B] : [AMP_B, AMP_A];
      const x = BANDS[band];
      const viaPort = x.port !== undefined;
      return [
        check(2, mine.inputs.filter((nr) => nr !== radio[amp])), // the other radio is not on this amplifier
        leave(radio[other]),
        givePort(other, true, left.inputs), // before release(): it asks for the relay that goes off there
        release(left),
        // the other amplifier does not use this antenna or block its feed line; a forgotten relay of the second board does not count
        ...(viaPort ? [givePort(other, false), check(PORT[other], [x.port], switchId)] : [check(1, conflicts(band).map((k) => BANDS[k][other])), givePort(amp, true)]),
        pin(2, radio[amp], true),
        ...(x.tune !== undefined ? [pin(3, x.tune, true)] : []), // before the antenna is connected
        ...(viaPort ? [pin(PORT[amp], x.port, true, { deviceId: switchId })] : []),
        pin(1, x[amp], true),
        ...(amp === 'b' ? [pin(3, radio.ptt, true, { ignoreState: true })] : []),
        band === 'WARC' ? pin(3, 0, true, { delayMs: 0 }) : warcOff,
      ];
    },
    free(radio) {
      return [leave(radio.a), leave(radio.b), givePort('a', true, AMP_A.inputs), givePort('b', true, AMP_B.inputs), release(AMP_A), release(AMP_B), warcOff];
    },
  };
}

const PORT = { a: 0, b: 1 }; // bank of the second board
const PORT_PINS = [0, 1, 2, 3];

module.exports = { builder, BANDS };
