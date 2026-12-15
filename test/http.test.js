'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { Health } = require('../src/core/Health');
const { HttpServer } = require('../src/server/HttpServer');

test('GET /api/health and static index', async () => {
  const server = new HttpServer(new Health('x', '1.0.0'), path.join(__dirname, '..', 'public'));
  const port = await server.listen(0);
  try {
    const health = await (await fetch(`http://127.0.0.1:${port}/api/health`)).json();
    assert.strictEqual(health.name, 'x');
    const index = await fetch(`http://127.0.0.1:${port}/`);
    assert.strictEqual(index.status, 200);
    assert.strictEqual((await fetch(`http://127.0.0.1:${port}/..%2fpackage.json`)).status, 404);
  } finally {
    await server.close();
  }
});
