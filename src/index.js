'use strict';
const path = require('node:path');
const { Health } = require('./core/Health');
const { HttpServer } = require('./server/HttpServer');
const pkg = require('../package.json');

// Composition root: the only place that wires concrete classes together.
async function main() {
  const health = new Health(pkg.name, pkg.version);
  const server = new HttpServer(health, path.join(__dirname, '..', 'public'));
  const port = await server.listen(Number(process.env.PORT) || 3000);
  console.log(`${pkg.name} listening on http://127.0.0.1:${port}`);
}

main();
