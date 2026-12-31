'use strict';
const assert = require('assert');
const { parseHar } = require('../lib/har');

const entry = (url, text, mimeType) => ({ request: { url }, response: { status: 200, content: { text, mimeType } } });
const html = '<title>Demo</title><script>window.tilesCdnUrl = "https:\\/\\/tiles.test\\/";window.mapData = {"map":{"id":7,"slug":"world","title":"a } b"}};</script>';
const entries = [
  entry('https://maps.test/demo/maps/world', html, 'text/html'),
  entry('https://maps.test/api/v1/maps/7/data', '{"locations":[]}', 'application/json'),
  entry('https://media.test/icon-set/v1/atlas@2x.json', '{}', 'application/json'),
];
const har = parseHar(JSON.stringify({ log: { entries } }));
assert.strictEqual(har.gameSlug, 'demo');
assert.strictEqual(har.page.tilesCdnUrl, 'https://tiles.test/');
assert.strictEqual(har.page.spriteBaseUrl, 'https://media.test/icon-set/v1/');
assert.deepStrictEqual(har.page.mapData.locations, []);
assert.throws(() => parseHar('nope'), /not a HAR/);
assert.throws(() => parseHar(JSON.stringify({ log: { entries: entries.slice(0, 1) } })), /location list/);
console.log('HAR tests passed');
