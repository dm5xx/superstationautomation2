'use strict';

/**
 * What speaks against ending SSA² right now: that cuts connections, chains and interlocks, so nothing may run and
 * nobody may transmit. Used by "Install update" and "Restart".
 * @returns {{kind:'chain'|'tx', text:string}|null} null = quiet
 */
function quietBlocker({ engine, guard, config, radios }) {
  if (engine.busy || engine.queued > 0) return { kind: 'chain', text: 'A chain is running or waiting.' };
  const cfg = config.get();
  const dev = cfg.devices.find((d) => ['tx', 'hold'].includes(guard.state(d.id)));
  const radio = cfg.flexRadios.find((r) => { const i = radios.info(r.id); return Boolean(i && i.transmitting); });
  return dev || radio ? { kind: 'tx', text: `${(dev || radio).name} transmits.` } : null;
}

module.exports = { quietBlocker };
