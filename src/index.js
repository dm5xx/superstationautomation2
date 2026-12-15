'use strict';
const path = require('node:path');
const { createApp } = require('./app/App');
const pkg = require('../package.json');

// CLI / Docker entry. Environment: SSA_DATA_DIR (default ./data), PORT (3000), SSA_HOST (127.0.0.1; 0.0.0.0 = LAN).
async function main() {
  const dataDir = process.env.SSA_DATA_DIR || path.join(__dirname, '..', 'data');
  const app = await createApp({ dataDir });
  const host = process.env.SSA_HOST || '127.0.0.1';
  const port = await app.listen(Number(process.env.PORT) || 3000, host);
  console.log(`${pkg.name} ${pkg.version} on http://${host}:${port} (data: ${path.resolve(dataDir)})`);
  const stop = () => app.close().then(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((e) => {
  console.error(e.issues ? `${e.message}` : e.stack || e);
  process.exit(1);
});
