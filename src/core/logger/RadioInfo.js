'use strict';

/** Larger datagrams are no RadioInfo (about 1 KB) and are dropped unread. */
const MAX_DATAGRAM = 8192;
const MAX_STATION = 40;
const MAX_HZ = 0xffffffff;

const TAGS = ['app', 'StationName', 'Station', 'RadioNr', 'ActiveRadioNr', 'TXFreq', 'Freq', 'Mode', 'IsRunning', 'StationType', 'Antenna'];
const PATTERNS = new Map(TAGS.map((t) => [t, new RegExp(`<${t}>([^<]*)</${t}>`, 'i')]));
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

const decode = (text) => text.replace(/&(amp|lt|gt|quot|apos);/g, (_, name) => ENTITIES[name])
  .replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
const whole = (text, max) => (text !== null && /^\d{1,10}$/.test(text) && Number(text) <= max ? Number(text) : null);

/** Units of 10 Hz -> Hz; null for 0, empty or no number (no reading). */
function hzOf(text) {
  const tens = whole(text, Math.floor(MAX_HZ / 10));
  return tens ? tens * 10 : null;
}

/**
 * Parses one N1MM-format <RadioInfo> datagram (N1MM Logger+, DXLog.net, OpsLog; ~/knowledge
 * proto/logger-udp-n1mm-dxlog.md). The tags are found by name, without an XML parser.
 * station: <StationName> (N1MM, OpsLog) or <Station> (DXLog), '' when not sent; app: '' when not sent (OpsLog);
 * activeRadio: the radio that transmits, 0 = none, null when not sent; hz: TXFreq, else Freq; run 'run' | 'sp' | null;
 * role: DXLog StationType ('' = none); antenna: '0'..'63' or ''.
 * @param {Buffer} buf
 * @returns {{app:string, station:string, radio:number, activeRadio:number|null, hz:number|null, mode:string,
 *            run:string|null, role:string, antenna:string}|null} null: another message, incomplete or no radio number
 */
function parseRadioInfo(buf) {
  if (buf.length > MAX_DATAGRAM) return null;
  const hit = /<RadioInfo[\s>]([\s\S]*?)<\/RadioInfo>/i.exec(buf.toString('utf8'));
  if (!hit) return null;
  const tag = (name) => {
    const m = PATTERNS.get(name).exec(hit[1]);
    return m ? decode(m[1]) : null;
  };
  const radio = whole(tag('RadioNr'), 255);
  if (!radio) return null;
  const running = (tag('IsRunning') || '').toLowerCase();
  const antenna = whole(tag('Antenna'), 63);
  return {
    app: (tag('app') || '').slice(0, 20),
    station: (tag('StationName') || tag('Station') || '').slice(0, MAX_STATION).trim(),
    radio,
    activeRadio: whole(tag('ActiveRadioNr'), 255),
    hz: hzOf(tag('TXFreq')) || hzOf(tag('Freq')),
    mode: (tag('Mode') || '').slice(0, 15),
    run: ['true', '1'].includes(running) ? 'run' : ['false', '0'].includes(running) ? 'sp' : null,
    role: (tag('StationType') || '').slice(0, 15).trim(),
    antenna: antenna === null ? '' : String(antenna),
  };
}

module.exports = { parseRadioInfo, MAX_DATAGRAM, MAX_STATION };
