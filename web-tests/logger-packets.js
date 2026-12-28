'use strict';
// Contest logger packets for the UI specs: RadioInfo as N1MM / DXLog send it (radio 1 transmits).
const dgram = require('node:dgram');

const freeUdpPort = () => new Promise((resolve) => {
  const s = dgram.createSocket('udp4');
  s.bind(0, () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

function radioInfo({ app = 'N1MM', station, nr, hz, running, role = '' }) {
  const name = app === 'DXLog' ? 'Station' : 'StationName';
  return Buffer.from(`<?xml version="1.0" encoding="utf-8"?><RadioInfo><app>${app}</app><${name}>${station}</${name}><RadioNr>${nr}</RadioNr>`
    + `<Freq>${hz / 10}</Freq><TXFreq>${hz / 10}</TXFreq><Mode>CW</Mode><IsRunning>${running ? 'True' : 'False'}</IsRunning>`
    + `<Antenna>${nr}</Antenna><ActiveRadioNr>1</ActiveRadioNr>${role ? `<StationType>${role}</StationType>` : ''}</RadioInfo>`);
}

module.exports = { freeUdpPort, radioInfo };
