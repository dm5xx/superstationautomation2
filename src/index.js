'use strict';
const path = require('node:path');
const { createApp } = require('./app/App');
const { GITHUB_LATEST } = require('./core/UpdateChecker');
const { UdpDiscovery } = require('./adapters/UdpDiscovery');
const pkg = require('../package.json');

// CLI / Docker entry. Environment: SSA_DATA_DIR (default ./data), PORT (3000), SSA_HOST (127.0.0.1; 0.0.0.0 = LAN),
// SSA_RELEASE_URL (update check source, default GitHub releases/latest; "off" = none), SSA_BEACON_PORT (3334),
// SSA_FLEX_DISCOVERY_PORT (4992).
async function main() {
  const dataDir = process.env.SSA_DATA_DIR || path.join(__dirname, '..', 'data');
  const rel = process.env.SSA_RELEASE_URL;
  const app = await createApp({
    dataDir,
    releaseUrl: rel === 'off' ? null : rel || GITHUB_LATEST,
    scanner: new UdpDiscovery({
      beaconPort: Number(process.env.SSA_BEACON_PORT) || 3334, flexPort: Number(process.env.SSA_FLEX_DISCOVERY_PORT) || 4992,
    }),
  });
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
