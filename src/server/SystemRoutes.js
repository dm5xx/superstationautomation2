'use strict';
const { HttpError } = require('./Router');
const { waitingOf } = require('../core/exec/CommandBuilder');

const MAX_BACKUP = 32 * 1024 * 1024;

/**
 * Phase 5: GET /execute (StreamDeck & co), backup / restore, device discovery and the update notice. /execute needs no
 * login in the local network; over the Caesar Portal the portal has checked its own login (user decisions 2026-12-28).
 */
function addSystemRoutes(r, { access, engine, backup, discovery, updates, installer, restarter, network, audit, snapshots, switcher, rules, config }) {
  // StreamDeck & co (phase 5, extended in phase 11). Exactly one action per call:
  //   ?command=<button title|id>                         202 + run (TX rules, queue, conflict apply)
  //   ?snapshot=<name>[&reachable=1]                     202 + run; missing/offline device -> 409 unless reachable=1
  //   ?flex=<radio name|id>&rules=on|off                 200
  //   ?device=<name|id>&bank=<n>&pin=<0-15>&on=1|0       200 when done, 409 + code (tx/hold/unknown/busy/offline)
  //   ?device=<name|id>&bank=<n>&button=<0-15>&on=1|0    virtual button; &group=<0-3>&code=<0-15>&on=1|0 = BCD code
  //   ?device=<name|id>&bank=<n>&value=<0-65535>         (like a bank view click: never queued, no override)
  //   ?stop=all                                          emergency stop: every run cancelled + rolled back
  // A "token" parameter of older StreamDeck keys is ignored.
  const ACTIONS = ['command', 'snapshot', 'flex', 'device', 'stop'];
  const intOf = (q, key) => {
    const v = q.get(key);
    if (v === null || !/^\d{1,6}$/.test(v)) throw new HttpError(400, `"${key}" must be a whole number`);
    return Number(v);
  };
  const byIdOrName = (list, key, what) => {
    const lower = key.toLowerCase();
    const hit = list.find((x) => x.id === key) || list.find((x) => x.name.toLowerCase() === lower);
    if (!hit) throw new HttpError(404, `${what} "${key}" does not exist`);
    return hit;
  };
  r.get('/execute', { public: true }, async (ctx) => {
    if (ctx.portalUser === null) access.check({ ip: ctx.ip, headers: ctx.req.headers });
    const q = ctx.query;
    const given = ACTIONS.filter((k) => q.has(k));
    if (given.length !== 1) throw new HttpError(400, 'give exactly one of "command", "snapshot", "flex", "device" or "stop"');
    const action = given[0];
    const user = ctx.portalUser !== null ? `portal "${ctx.portalUser}"` : `LAN ${ctx.ip.replace(/^::ffff:/, '')}`;
    const value = q.get(action);
    if (action !== 'stop' && !value) throw new HttpError(400, `"${action}" needs a value`);
    if (action === 'command') {
      const run = engine.fire(value, { user, source: 'execute' });
      ctx.status = 202;
      return { run: run.id, button: run.buttonId, title: run.title, state: run.state };
    }
    if (action === 'snapshot') {
      const { run, skipped } = await snapshots.load(value, { user, reachableOnly: q.get('reachable') === '1', source: 'execute' });
      ctx.status = 202;
      return { run: run.id, title: run.title, state: run.state, skipped };
    }
    if (action === 'flex') {
      const radio = byIdOrName(config.get().flexRadios, value, 'Flex radio');
      const on = q.get('rules');
      if (on !== 'on' && on !== 'off') throw new HttpError(400, '"rules" must be on or off');
      return { radio: radio.id, ...(await rules.setEnabled(radio.id, on === 'on', { user })) };
    }
    if (action === 'device') {
      const device = byIdOrName(config.get().devices, value, 'device');
      const req = { bank: intOf(q, 'bank') };
      if (q.has('value')) req.value = intOf(q, 'value');
      else {
        for (const key of q.has('button') ? ['button'] : q.has('code') ? ['group', 'code'] : ['pin']) req[key] = intOf(q, key);
        const on = q.get('on');
        if (on !== '1' && on !== '0') throw new HttpError(400, '"on" must be 1 or 0 (or give "value" for the whole bank)');
        req.on = on === '1';
      }
      const info = await switcher.switch(device.id, req, { user, override: false });
      const values = info && info.status ? info.status.values : [];
      const waits = waitingOf(info && info.status, req.bank); // relays the device switches on later
      return { device: device.id, bank: req.bank, value: Number.isInteger(values[req.bank]) ? values[req.bank] : null, ...(waits ? { waiting: waits } : {}) };
    }
    if (value !== 'all') throw new HttpError(400, 'use stop=all');
    return engine.stopAll({ user, source: 'execute' });
  });

  r.get('/api/backup', { perm: 'backup.manage' }, async (ctx) => {
    const doc = await backup.export({ user: ctx.user.name });
    const stamp = doc.createdAt.slice(0, 19).replace(/[:T]/g, '-');
    ctx.res.setHeader('Content-Disposition', `attachment; filename="ssa2-backup-${stamp}.json"`);
    return doc;
  });

  const backupOf = (ctx) => {
    if (!ctx.body || typeof ctx.body !== 'object' || !('backup' in ctx.body)) throw new HttpError(400, '"backup" is required');
    return ctx.body.backup;
  };
  r.post('/api/backup/preview', { perm: 'backup.manage', maxBody: MAX_BACKUP }, (ctx) => backup.preview(backupOf(ctx)));
  r.post('/api/backup/restore', { perm: 'backup.manage', maxBody: MAX_BACKUP }, async (ctx) => {
    const summary = await backup.restore(backupOf(ctx), { user: ctx.user.name });
    ctx.setSession(null); // every session has ended: log in again (with the restored users)
    return summary;
  });

  r.post('/api/discovery/scan', { perm: 'config.write' }, (ctx) => discovery.scan({ flex: Boolean(ctx.body && ctx.body.flex), dc3: !(ctx.body && ctx.body.dc3 === false) }));
  r.post('/api/discovery/probe', { perm: 'config.write' }, (ctx) => discovery.probe({ host: ctx.body && ctx.body.host, port: ctx.body && ctx.body.port, kind: ctx.body && ctx.body.kind }));

  r.get('/api/update', {}, () => updates.state());
  r.post('/api/update/check', { perm: 'config.write' }, () => updates.check());
  // Linux server (user decision 2026-12-28): 202, then SSA² is restarted from outside with the new version
  r.post('/api/update/install', { perm: 'config.write' }, async (ctx) => {
    const { version } = await installer.install();
    await audit.record({ user: ctx.user.name, action: 'update', text: `Update to ${version} started` });
    ctx.status = 202;
    return { version };
  });
  // "Restart SSA²" (user decision 2026-12-28): the process ends once the answer is out, its supervisor starts it again
  r.get('/api/restart', { perm: 'config.write' }, () => ({ available: restarter.available }));
  r.post('/api/restart', { perm: 'config.write' }, async (ctx) => {
    restarter.accept();
    ctx.res.once('close', () => restarter.go()); // also when the browser went away before the answer
    await audit.record({ user: ctx.user.name, action: 'restart', text: 'SSA² restarted' });
    ctx.status = 202;
    return { restarting: true };
  });
  // phase 6: LAN access / port as stored vs. in use (changes apply after a restart)
  r.get('/api/network', { perm: 'config.write' }, () => network());

  return r;
}

module.exports = { addSystemRoutes };
