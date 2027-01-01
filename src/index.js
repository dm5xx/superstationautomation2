'use strict';
const path = require('node:path');
const { createApp } = require('./app/App');
const { GITHUB_LATEST, WEB_LATEST } = require('./core/UpdateChecker');
const { UdpDiscovery } = require('./adapters/UdpDiscovery');
const pkg = require('../package.json');

// CLI / Docker entry. Environment: SSA_DATA_DIR (default ./data), PORT and SSA_HOST (0.0.0.0 = LAN) override
// Settings > Network (default 127.0.0.1:3000),
// SSA_RELEASE_URL (update check source, default latest.json of the project's web folder,
// Docker: GitHub releases/latest; "off" = none), SSA_SELF_UPDATE=1 (set by deploy/linux/ssa2.service: "Install update"), SSA_BEACON_PORT (3334),
// SSA_RESTART=1 (set by docker/compose.yml: whoever started SSA² starts it again after an error exit, so Settings
// offers "Restart"; SSA_SELF_UPDATE=1 implies it), SSA_FLEX_DISCOVERY_PORT (4992), SSA_DOCKER=1 (set by the image: update notice shows ./update.sh).

/** Exit code of a wanted restart: systemd (Restart=on-failure) and Docker start SSA² again after any code but 0. */
const EXIT_RESTART = 75;

async function main() {
  const dataDir = process.env.SSA_DATA_DIR || path.join(__dirname, '..', 'data');
  const rel = process.env.SSA_RELEASE_URL;
  const docker = process.env.SSA_DOCKER === '1'; // the Docker image sets SSA_DOCKER=1
  const selfUpdate = !docker && process.env.SSA_SELF_UPDATE === '1';
  let stop = null;
  const app = await createApp({
    dataDir,
    releaseUrl: rel === 'off' ? null : rel || (docker ? GITHUB_LATEST : WEB_LATEST),
    install: docker ? 'docker' : 'server',
    selfUpdate,
    restart: selfUpdate || process.env.SSA_RESTART === '1' ? () => stop(EXIT_RESTART) : null,
    scanner: new UdpDiscovery({
      beaconPort: Number(process.env.SSA_BEACON_PORT) || 3334, flexPort: Number(process.env.SSA_FLEX_DISCOVERY_PORT) || 4992,
      agPort: Number(process.env.SSA_AG_DISCOVERY_PORT) || 9007,
    }),
  });
  const { host, port } = await app.start(process.env);
  console.log(`${pkg.name} ${pkg.version} on http://${host}:${port} (data: ${path.resolve(dataDir)})`);
  let stopping = false;
  stop = (code) => {
    if (stopping) return; // a second signal does not start a second shutdown
    stopping = true;
    // Docker kills after 10 s: give up waiting after 8 s (a stuck run or interlock remove must not hang the exit)
    setTimeout(() => { console.error('shutdown took too long, exiting'); process.exit(1); }, 8000).unref();
    app.close().then(() => process.exit(code), (e) => {
      console.error(`shutdown: ${e.stack || e}`);
      process.exit(1);
    });
  };
  process.on('SIGINT', () => stop(0));
  process.on('SIGTERM', () => stop(0));
}

main().catch((e) => {
  console.error(e.issues ? `${e.message}` : e.stack || e);
  process.exit(1);
});
