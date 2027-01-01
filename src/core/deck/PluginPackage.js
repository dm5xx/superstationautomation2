'use strict';
const crypto = require('node:crypto');
const { zip } = require('./zip');

const PLUGIN = 'com.dm5xx.ssa2';
const ACTION = `${PLUGIN}.key`;
/** StreamDecks that get a ready profile with an SSA² key on every place; `type` and `model` as the Elgato software names them. */
const DECKS = [
  { id: 'standard', name: 'StreamDeck (15 keys)', type: 0, model: '20GAA9902', columns: 5, rows: 3 },
  { id: 'mini', name: 'StreamDeck Mini (6 keys)', type: 1, model: '20GAI9901', columns: 3, rows: 2 },
  { id: 'xl', name: 'StreamDeck XL (32 keys)', type: 2, model: '20GAT9902', columns: 8, rows: 4 },
  { id: 'plus', name: 'StreamDeck + (8 keys)', type: 7, model: '20GBD9901', columns: 4, rows: 2 },
  { id: 'neo', name: 'StreamDeck Neo (8 keys)', type: 9, model: '20GBJ9901', columns: 4, rows: 2 },
  { id: 'plus-xl', name: 'StreamDeck + XL (36 keys)', type: 13, model: '20GBX9901', columns: 9, rows: 4 },
];

/** The same name gives the same UUID, so a newer package does not look like another profile. */
function uuidOf(name) {
  const h = crypto.createHash('sha256').update(`${PLUGIN}/${name}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** A profile as the Elgato software exports it (format 3.0, read from its own default profiles): one page full of SSA² keys. */
function profile(deck, version) {
  const root = `Profiles/${uuidOf(deck.id).toUpperCase()}.sdProfile`;
  const page = uuidOf(`${deck.id}/page`);
  const base = uuidOf(`${deck.id}/default`); // the software wants an empty default page besides the pages
  const actions = {};
  for (let row = 0; row < deck.rows; row++) {
    for (let column = 0; column < deck.columns; column++) {
      actions[`${column},${row}`] = {
        ActionID: uuidOf(`${deck.id}/${column},${row}`), LinkedTitle: true, Name: 'SSA² key',
        Plugin: { Name: 'SSA²', UUID: PLUGIN, Version: version }, Resources: null, Settings: {}, State: 0, States: [{}], UUID: ACTION,
      };
    }
  }
  const json = (name, value) => ({ name, data: JSON.stringify(value) });
  return zip([
    json('package.json', { AppVersion: '7.1.0.0', DeviceModel: deck.model, DeviceSettings: null, FormatVersion: 1, OSType: 'Windows', OSVersion: '10.0', RequiredPlugins: [PLUGIN] }),
    json(`${root}/manifest.json`, {
      Device: { Model: deck.model, UUID: '' }, Name: 'SSA²', Pages: { Current: page, Default: base, Pages: [page] }, Version: '3.0',
    }),
    json(`${root}/Profiles/${page.toUpperCase()}/manifest.json`, { Controllers: [{ Actions: actions, Type: 'Keypad' }], Icon: '', Name: '' }),
    json(`${root}/Profiles/${base.toUpperCase()}/manifest.json`, { Controllers: [{ Actions: null, Type: 'Keypad' }], Icon: '', Name: '' }),
  ]);
}

/**
 * The plugin for the Elgato software as one file (.streamDeckPlugin) that a double click installs: the files of
 * src/streamdeck, the address of this SSA² (ssa2.json) and a ready profile for every size. Made new for every download.
 */
class PluginPackage {
  /** @param {{files:()=>Promise<{name:string, data:Buffer}[]>, version:string, clock:import('../ports').IClock}} deps files: of the plugin folder */
  constructor({ files, version, clock }) {
    Object.assign(this, { files, version, clock });
  }

  /** "http://192.168.1.10:3000/#x" -> "http://192.168.1.10:3000"; throws for anything that is not a web address. */
  static address(text) {
    let url = null;
    try {
      url = new URL(String(text));
    } catch { /* not an address */ }
    if (!url || !['http:', 'https:'].includes(url.protocol)) throw Object.assign(new Error('the address must look like http://192.168.1.10:3000'), { status: 400 });
    return url.origin;
  }

  /** @param {{address:string, dashboard:string|null}} target @returns {Promise<Buffer>} */
  async build({ address, dashboard }) {
    const now = this.clock.now();
    // the last number grows with every download: the Elgato software takes a file with a newer version over the old one
    const version = `${this.version.split('-')[0]}.${Math.floor(now / 60000) % 2 ** 31}`;
    const files = (await this.files()).map((f) => (f.name === 'manifest.json' ? { name: f.name, data: JSON.stringify(this.#manifest(JSON.parse(f.data), version), null, 2) } : f));
    files.push({ name: 'ssa2.json', data: JSON.stringify({ address, dashboard, madeAt: now }) });
    for (const d of DECKS) files.push({ name: `profiles/${d.id}.streamDeckProfile`, data: profile(d, version) });
    return zip(files.map((f) => ({ name: `${PLUGIN}.sdPlugin/${f.name}`, data: f.data })));
  }

  #manifest(manifest, version) {
    return { ...manifest, Version: version, Profiles: DECKS.map((d) => ({ Name: `profiles/${d.id}`, DeviceType: d.type, AutoInstall: true, Readonly: false, DontAutoSwitchWhenInstalled: false })) };
  }
}

module.exports = { PluginPackage, DECKS, PLUGIN, ACTION };
