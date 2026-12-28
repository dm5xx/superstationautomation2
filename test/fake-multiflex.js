'use strict';
// A FlexRadio with two operating programs, as recorded on a real FLEX (2026-12-28, names and ids replaced): both own a
// slice "A" and a tx=1 slice; partial slice updates carry no client_handle.
const net = require('node:net');

const A = { handle: '0x440C4490', id: '11111111-AAAA', station: 'Shack' };
const B = { handle: '0x0E029F0F', id: '22222222-BBBB', station: 'Laptop\x7f2' };
const CLIENTS = [A, B].map((c) => `client ${c.handle} connected local_ptt=1 client_id=${c.id} program=AetherSDR station=${c.station}`);
const slice = (index, c, mhz) => `slice ${index} in_use=1 RF_frequency=${mhz} client_handle=${c.handle} index_letter=A rxant=ANT1 mode=USB txant=ANT1 tx=1 active=1`;
const SLICES = [slice(0, A, '14.181000'), slice(1, B, '28.180000')];

/** @returns {Promise<{port:number, send:(line:string)=>void, close:()=>Promise<void>}>} */
async function multiFlex() {
  const sockets = new Set();
  const server = net.createServer((s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
    s.on('error', () => {});
    s.write('V1.4.0.0\nH30E987C4\n');
    let buf = '';
    s.on('data', (d) => {
      buf += d;
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const line of lines) {
        const [, seq, text] = /^C(\d+)\|(.*)$/.exec(line) || [];
        if (!seq) continue;
        const status = { 'sub client all': CLIENTS, 'sub slice all': SLICES, 'sub radio all': ['interlock tx_client_handle=0x00000000 state=READY tx_allowed=1'] }[text] || [];
        s.write([`R${seq}|0|${text.startsWith('interlock create') ? 7 : ''}`, ...status.map((x) => `S30E987C4|${x}`)].map((x) => `${x}\n`).join(''));
      }
    });
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  return {
    port: server.address().port,
    send(line) { for (const s of sockets) s.write(`S30E987C4|${line}\n`); },
    close() { return new Promise((r) => { server.close(r); for (const s of sockets) s.destroy(); }); },
  };
}

module.exports = { multiFlex, A, B };
