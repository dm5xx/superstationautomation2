'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');

/** Every file below a folder: [{name ("a/b.txt"), data}], sorted by name. Also inside the archive of the Windows app. */
async function readFolder(dir, prefix = '') {
  const out = [];
  for (const entry of (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await readFolder(file, `${prefix}${entry.name}/`));
    else out.push({ name: `${prefix}${entry.name}`, data: await fs.readFile(file) });
  }
  return out;
}

module.exports = { readFolder };
