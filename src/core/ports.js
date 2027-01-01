'use strict';

/**
 * Ports of the core (dependency inversion): the core depends on these shapes only; src/adapters implements them,
 * src/app wires them. JSDoc only, there is no runtime code here.
 *
 * @typedef {object} IStore            JSON documents by relative name, e.g. "config.json", "snapshots/x.json"
 * @property {(name:string) => Promise<object|null>} read     null when the document does not exist
 * @property {(name:string, doc:object) => Promise<void>} write  atomic: readers see the old or the new document
 * @property {(dir:string) => Promise<string[]>} list         document names in a folder ([] when it is missing)
 * @property {(name:string) => Promise<void>} remove          no error when it is already gone
 *
 * @typedef {object} IClock
 * @property {() => number} now                               milliseconds since the epoch
 *
 * @typedef {object} IPasswordHasher
 * @property {(password:string) => Promise<string>} hash      self-describing string (algorithm, params, salt, key)
 * @property {(password:string, stored:string) => Promise<boolean>} verify  constant-time comparison
 *
 * @typedef {object} IRandom
 * @property {(bytes:number) => string} token                 unguessable URL-safe string
 *
 * @typedef {object} ITimer
 * @property {(ms:number, signal?:AbortSignal) => Promise<void>} sleep  rejects with signal.reason on abort
 *
 * @typedef {object} DeviceStatus
 * @property {number[]} values   bank values B0..Bn as the device reported them
 * @property {(number|null)[]} [buttons]  per bank the virtual buttons that are on ("V<bank>", API 1.1); null = the bank
 *                               has none; missing = no bank has any
 * @property {number[]} [waiting]  per bank the relays that were ordered and go on later ("W<bank>", API 1.2; pause or
 *                               delay set in the device); missing = none waits
 * @property {boolean} locked    LockStatus (L/1, /Lock): the device ignores switching commands
 *
 * @typedef {object} Dc3Command  built by exec/CommandBuilder
 * @property {string} ws         WebSocket text, e.g. "s/0/2/1"
 * @property {string} http       HTTP path, e.g. "/set0/2/1"
 * @property {{bank:number, mask:number, value:number, buttons?:boolean, not?:boolean}} expect  status that proves the
 *                               command was applied (buttons: compared with the virtual buttons; not: must differ)
 *
 * @typedef {object} SwitchOptions  what happens while the device holds a relay back (DeviceStatus.waiting)
 * @property {AbortSignal} [signal]  ends the wait; the command is out already, so it fails with an own error
 * @property {boolean} [acceptWaiting]  the order is enough: do not wait until the relay is on
 * @property {() => void} [onWaiting]  the wait begins
 *
 * @typedef {object} IDeviceConnection  one DC3 / qro.cz controller, or one port of an Antenna Genius (EventEmitter)
 * @property {() => void} start
 * @property {() => Promise<void>} close
 * @property {boolean} online    reachable: WebSocket open (heartbeat answered) or HTTP Get/ answered (fewer than
 *                               failLimit misses in a row)
 * @property {boolean} checked   false until the first verdict (online, or failLimit misses): "connecting"
 * @property {boolean} linked    WebSocket open: PTT pushes arrive (TX source "ptt" needs it)
 * @property {number|null} latencyMs  round trip of the last heartbeat ("G" -> status) or HTTP Get/
 * @property {'ws'|'http'|'http-fallback'|'tcp'|null} via  path commands take now (null = offline)
 * @property {DeviceStatus|null} status  last known status
 * @property {string|null|undefined} apiVersion  DC3 API version from /ESPStatus ("1.0"); null = firmware before API
 *                               1.0; undefined = not known yet (exec/Dc3ApiVersion)
 * @property {{version:string|null, state:string, text:string}|null} [api]  ready verdict of a device that is no DC3 board
 * @property {(cmd:Dc3Command, opts?:SwitchOptions) => Promise<{status:DeviceStatus, via:string, waited?:boolean}>} switch
 *                               resolves only when a status shows cmd.expect; via = 'ws' | 'http' | 'http-fallback'
 *                               (WebSocket down); waited = the device switched the relay later (or still will: acceptWaiting)
 * @property {() => Promise<{titles:string[], labels:string[][][], virtual?:object[][], bcd?:object[][],
 *                               pins?:number[]}|null>} labels  (pins: the relays that exist; missing = all 16)
 *                               caesar /api/settings (virtual / bcd: only when the device has some), else null
 * events: 'status' (DeviceStatus), 'online' (bool), 'link' (bool), 'ptt' ({bank, on}), 'health' (latency changed)
 *
 * @typedef {object} RadioTx  TX slice of a FlexRadio
 * @property {number} index      slice number
 * @property {string|null} letter  A..H (index_letter)
 * @property {number|null} hz    RF_frequency in Hz
 * @property {string|null} mode  e.g. USB, CW, DIGU
 *
 * @typedef {object} IUpdateInbox  hand-over folder to the installer outside of SSA² (Linux server)
 * @property {(url:string, max:number) => Promise<{size:number, sha256:string}>} download
 * @property {(doc:{version:string, sha256:string, signature:string}) => Promise<void>} request  starts the installer
 * @property {() => ({version:string, ok:boolean, message:string, at:string}|null)} result  its last report
 *
 * @typedef {object} ILoggerReceiver  UDP port for contest logger broadcasts (EventEmitter)
 * @property {(o:{enabled:boolean, port:number}) => void} configure  opens, moves or closes the port
 * @property {() => Promise<void>} close
 * events: 'datagram' (Buffer, sender address), 'state' ({listening:boolean, error:string|null})
 *
 * @typedef {object} IRadioConnection  one FlexRadio, SmartSDR TCP API (EventEmitter)
 * @property {() => void} start
 * @property {() => Promise<void>} close   removes the own interlock, then disconnects
 * @property {boolean} online     TCP connected and greeted (V/H)
 * @property {string|null} interlock  last interlock state of the radio (READY, PTT_REQUESTED, TRANSMITTING ...)
 * @property {RadioTx|null} tx    the slice with tx=1
 * @property {{index:number, letter:string|null, hz:number|null, mode:string|null, tx:boolean, rxAnt:string|null,
 *   txAnt:string|null}[]} sliceList  every open slice
 * @property {(text:string, opts?:{timeoutMs?:number}) => Promise<{code:number, hex:string, message:string}>} command
 *   rejects when offline or without answer; code 0 = success
 * @property {(ready:boolean) => Promise<void>} setInterlockReady  own ANT interlock; rejects on refusal
 * events: 'online' (bool), 'state' (slice or interlock status changed), 'interlock' (id: own interlock created, ready)
 *
 * @typedef {object} IRelayTunnel  outbound line to the Caesar Portal
 * @property {(cfg:{enabled:boolean, url:string, id:string, token:string}) => void} configure  (re)connects or hangs up
 * @property {() => {state:'off'|'connecting'|'connected'|'waiting', error:string|null}} state
 * @property {() => Promise<void>} close
 *
 * @typedef {object} IHttpClient
 * @property {(req:{method:string, url:string, body?:string, headers?:object, timeoutMs:number,
 *   signal?:AbortSignal, maxText?:number}) => Promise<{status:number, text:string, ms:number}>} request
 *   rejects with a readable Error when the target is not reachable or does not answer in time
 *
 * @typedef {object} IRunLog
 * @property {(entry:object) => Promise<void>} append
 * @property {() => Promise<string[]>} days                    YYYY-MM-DD, newest first
 * @property {(day:string) => Promise<object[]>} read
 */

const systemClock = Object.freeze({ now: () => Date.now() });

const systemTimer = Object.freeze({
  sleep(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) return reject(signal.reason);
      const t = setTimeout(() => {
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(t);
        reject(signal.reason);
      };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      return undefined;
    });
  },
});

/**
 * @typedef {object} IPing
 * @property {(host:string, opts?:{timeoutMs?:number, signal?:AbortSignal})=>Promise<{reply:boolean}>} ping
 *   throws when it cannot tell (never reports "no answer" then)
 */

module.exports = { systemClock, systemTimer };
