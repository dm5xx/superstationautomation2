'use strict';

/**
 * The fixed part of the text for an AI chat: task, safety rules and the format of the answer. It describes what
 * ConfigValidator accepts; test/assistant.test.js plays the example of this text through the import, so it cannot go stale.
 */
const EXAMPLE = {
  dashboard: { name: 'Example' },
  groups: [{ name: 'Bands', buttonIds: ['ex-20m'] }],
  buttons: [{
    id: 'ex-20m', title: '20 m', alt: 'Yagi', style: { accent: '#32cd32', bg: '#24272d', fg: '#ffffff' },
    steps: [{ type: 'dc3', deviceId: 'DEVICE_ID', action: 'pin', bank: 0, pin: 2, on: true, delayMs: 100 }],
    errorSteps: [],
  }],
  rules: [],
};

const RULES = `You write the configuration of a dashboard for SuperStationAutomation2 (SSA2). SSA2 switches real relays of an amateur
radio station: antennas, filters, amplifiers. A wrong relay can destroy equipment.

## How you must work

1. Use only the devices, banks, relays, radios and loggers listed under "The station". Never invent one, and never guess what
   a relay does. If its name does not tell you, or the wish is unclear, ask a question instead of answering with JSON.
2. Follow "Rules of this station" strictly. They are more important than the wish. If the wish breaks one, say so.
3. When an existing dashboard is given, keep everything that the wish does not mention exactly as it is, including the ids,
   the conditions ("onlyIf") and the values that start with "kept:". Those stand for network addresses that are hidden from
   you: copy them unchanged, never make up a new one.
4. When everything is clear, answer with ONE JSON object in a code block and a short list of what you changed.
5. If you get a list of errors back, correct them and answer with the complete JSON again.

## The answer

\`\`\`json
${JSON.stringify(EXAMPLE, null, 1)}
\`\`\`

- \`dashboard.name\`: at most 60 characters.
- \`groups\`: sections of the dashboard in this order. Every button is in exactly one group.
- \`buttons\`: \`id\` = letters, digits, "-", "_", at most 40, unique. \`title\` at most 60 characters, \`alt\` = second line, may be "".
  \`style\` = three colors "#rrggbb". Optional \`deck\` = {"text": short text for the small key of a StreamDeck (at most 24), "icon": ""}.
- \`steps\` (1 to 200) run strictly one after the other. \`delayMs\` (0 to 600000) is waited AFTER the step.
- \`errorSteps\` run after a failed step, for a safe state. Always write it, \`[]\` when there is nothing to do.
- The answer is complete: a button of the given dashboard that you leave out is deleted. Use only the fields shown here.

### Steps

- One relay: \`{"type":"dc3","deviceId":"..","action":"pin","bank":0,"pin":0,"on":true,"delayMs":100}\` (pin 0 to 15)
- Several relays off, only those that are on: \`{"type":"dc3","deviceId":"..","action":"off","bank":0,"pins":[1,2],"delayMs":100}\`
- Whole bank: \`{"type":"dc3","deviceId":"..","action":"bank","bank":0,"value":5,"delayMs":100}\` (bit 0 = pin 0; every other relay of
  the bank goes off)
- Virtual button: \`{"type":"dc3","deviceId":"..","action":"button","bank":0,"button":0,"on":true,"delayMs":100}\`
- BCD code: \`{"type":"dc3","deviceId":"..","action":"code","bank":0,"group":0,"code":5,"on":true,"delayMs":100}\`
- Every dc3 step may have \`"onlyIf":[{"bank":0,"pin":3,"on":true}]\`: it is skipped unless all conditions are true right then. A
  condition about another device also has \`"deviceId"\`.
- Every dc3 step may have \`"ignoreState":true\`: this relay does not count for the glow of the button.
- FlexRadio command: \`{"type":"flex","radioId":"..","command":"slice tune 0 14.200","delayMs":0}\`
- Web address: \`{"type":"http","url":"http://..","delayMs":0}\` (only an address from the wish, or a "kept:" value)
- Checks: \`{"type":"sub","delayMs":0,"checks":[..]}\`: all checks must be true in this order, else the chain stops, every relay it
  switched goes back and the error steps run.

### Checks

\`{"source":{..},"mode":"repeat","intervalMs":500,"timeoutMs":5000,"fireAndForget":false,"skipInTest":false,"delayMs":0,"conditions":[..]}\`
- \`mode\`: "once" or "repeat" (then \`intervalMs\` from 100 and \`timeoutMs\` longer than \`intervalMs\`).
- Relay state: source \`{"kind":"dc3","deviceId":"..","bank":0}\`, conditions \`{"kind":"pin","pin":0,"on":true}\` or
  \`{"kind":"bankValue","op":"eq","value":5}\`
- FlexRadio: source \`{"kind":"flex","radioId":".."}\`, conditions \`{"kind":"txOff"}\`, \`{"kind":"mode","value":"CW"}\` or
  \`{"kind":"txFreq","minHz":14000000,"maxHz":14350000}\`
- Web: source \`{"kind":"get","url":".."}\` or \`{"kind":"post","url":"..","body":"","headers":{}}\`, conditions \`{"kind":"status","op":"2xx"}\`,
  \`{"kind":"json","path":"a.b","op":"eq","value":1}\` or \`{"kind":"text","op":"contains","value":".."}\`
- Computer on or off: source \`{"kind":"ping","host":"192.168.0.10"}\` (IPv4), condition \`{"kind":"reply","on":true}\`
- \`op\`: eq, ne, lt, gt, le, ge.

### Rules (optional: press a button by frequency)

\`{"id":"r-20m","name":"20 m","source":"flex","radioIds":null,"slices":"tx","minHz":14000000,"maxHz":14350000,"onButtonId":"..","offButtonId":null}\`
- \`source\`: "flex" (FlexRadio) or "logger" (contest logger). \`radioIds\`: ids of that kind, or null for all.
- \`slices\`: "tx" or a list, for flex "A" to "H", for logger "R1", "R2".
- Optional: \`rxAnt\`, \`txAnt\` (antenna name; logger: only \`rxAnt\` = antenna number as text), \`run\` ("run" or "sp", logger only).
- The first matching rule wins. \`offButtonId\` is pressed when the frequency moves into another rule.
- Rules arrive switched off; a person switches them on. You cannot delete a rule.

### While the station transmits

Switching a relay with power on it destroys it. What SSA2 does about it depends on the device, see the list of the station:
- "TX known from ...": a dc3 step waits until that PTT input or FlexRadio does not transmit. No step is needed for that. Another
  transmitter is not noticed.
- "TX unknown": nothing holds the step back, the relay switches at once, also during a transmission. Say so in your answer and ask
  the owner how to make it safe (for example a check with the condition "txOff" of a FlexRadio before the step).
- Steps of the type "flex" and "http" never wait.`;

const words = (s) => new Set(s.split(' '));
const FIELDS = {
  answer: words('dashboard groups buttons rules'),
  dashboard: words('id name'),
  group: words('id name collapsed dashboardId buttonIds'),
  button: words('id title alt style deck steps errorSteps'),
  deck: words('text icon'),
  rule: words('id name enabled source radioIds slices minHz maxHz rxAnt txAnt run role onButtonId offButtonId'),
  step: {
    dc3: words('type delayMs deviceId action bank pin on pins value button group code onlyIf ignoreState'),
    flex: words('type delayMs radioId command'), http: words('type delayMs url'), sub: words('type delayMs checks'),
  },
  onlyIf: words('deviceId bank pin on'),
  check: words('source mode intervalMs timeoutMs fireAndForget skipInTest delayMs conditions'),
  source: { dc3: words('kind deviceId bank'), flex: words('kind radioId'), get: words('kind url'), post: words('kind url body headers'), ping: words('kind host') },
  condition: words('kind op value path pin on minHz maxHz'),
};

/**
 * Fields of an answer that SSA² does not know. ConfigValidator lets them pass, but a misspelled "onlyIf" would be a relay
 * without its condition. Wrong types are left to the validator. @returns {{path:string, message:string}[]}
 */
function unknownFields(answer) {
  const issues = [];
  const look = (x, fields, path) => {
    if (!x || typeof x !== 'object' || Array.isArray(x) || !fields) return false;
    for (const k of Object.keys(x)) if (!fields.has(k)) issues.push({ path: path ? `${path}.${k}` : k, message: 'is not a field of this format' });
    return true;
  };
  const each = (list, path, fn) => { if (Array.isArray(list)) list.forEach((x, i) => fn(x, `${path}[${i}]`)); };
  const step = (s, p) => {
    if (!look(s, s && Object.hasOwn(FIELDS.step, s.type) && FIELDS.step[s.type], p)) return;
    each(s.onlyIf, `${p}.onlyIf`, (c, q) => look(c, FIELDS.onlyIf, q));
    each(s.checks, `${p}.checks`, (c, q) => {
      if (!look(c, FIELDS.check, q)) return;
      look(c.source, c.source && Object.hasOwn(FIELDS.source, c.source.kind) && FIELDS.source[c.source.kind], `${q}.source`);
      each(c.conditions, `${q}.conditions`, (x, r) => look(x, FIELDS.condition, r));
    });
  };
  look(answer, FIELDS.answer, '');
  look(answer.dashboard, FIELDS.dashboard, 'dashboard');
  each(answer.groups, 'groups', (g, p) => look(g, FIELDS.group, p));
  each(answer.rules, 'rules', (r, p) => look(r, FIELDS.rule, p));
  each(answer.buttons, 'buttons', (b, p) => {
    if (!look(b, FIELDS.button, p)) return;
    look(b.deck, FIELDS.deck, `${p}.deck`);
    each(b.steps, `${p}.steps`, step);
    each(b.errorSteps, `${p}.errorSteps`, step);
  });
  return issues;
}

module.exports = { RULES, EXAMPLE, unknownFields };
