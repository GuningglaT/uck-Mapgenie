'use strict';
/**
 * Reads a browser HAR export (F12 > Network > Save All As HAR) of a MapGenie map page.
 * Only page data and public assets are used; request headers and cookies are never read or stored.
 */
const fs = require('fs');
const { parseGameUrl } = require('./source');

const bodyOf = (entry) => {
  const c = (entry && entry.response && entry.response.content) || {};
  return c.text ? Buffer.from(c.text, c.encoding === 'base64' ? 'base64' : 'utf8') : null;
};

/** The JSON object assigned to window.<name> in the page's HTML. */
function windowObject(html, name) {
  const at = html.search(new RegExp(`window\\.${name}\\s*=\\s*\\{`));
  if (at < 0) return null;
  const start = html.indexOf('{', at);
  let depth = 0;
  let quoted = false;
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    if (quoted) { if (c === '\\') i++; else if (c === '"') quoted = false; } else if (c === '"') quoted = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return JSON.parse(html.slice(start, i + 1));
  }
  return null;
}
const windowString = (html, name) => {
  const m = html.match(new RegExp(`window\\.${name}\\s*=\\s*("(?:[^"\\\\]|\\\\.)*")`));
  return m ? JSON.parse(m[1]) : null;
};

function parseHar(text) {
  let entries;
  try { entries = JSON.parse(String(text).replace(/^\uFEFF/, '')).log.entries; } catch { throw new Error('That file is not a HAR export'); }
  if (!Array.isArray(entries)) throw new Error('That file is not a HAR export');

  const files = new Map();
  for (const e of entries) {
    const body = bodyOf(e);
    if (body && e.response.status === 200) files.set(e.request.url.replace(/[?#].*$/, ''), body);
  }
  let html = null;
  let pageUrl = null;
  for (const e of entries) {
    const body = bodyOf(e);
    if (!body || !/html/i.test(e.response.content.mimeType || '')) continue;
    const s = body.toString('utf8');
    if (/window\.mapData\s*=/.test(s)) { html = s; pageUrl = e.request.url; break; }
  }
  if (!html) throw new Error('The HAR has no map page in it — open the map itself, then reload with Ctrl+Shift+R before saving');

  const mapData = windowObject(html, 'mapData');
  const game = windowObject(html, 'game');
  if (!mapData || !mapData.map) throw new Error('Could not read the map from the page in this HAR');
  const apiRe = new RegExp(`/api/v1/maps/${mapData.map.id}/data([?#]|$)`);
  const api = entries.find((e) => apiRe.test(e.request.url) && bodyOf(e));
  if (!api) throw new Error('The HAR is missing the location list — wait until the markers show, then save it again');
  Object.assign(mapData, JSON.parse(bodyOf(api).toString('utf8')));
  if (!Array.isArray(mapData.locations)) throw new Error('The location list in this HAR could not be read');

  const sprite = entries.map((e) => e.request.url.replace(/[?#].*$/, ''))
    .find((u) => /\/(markers\/markers|icon-set\/.*\/atlas)(@2x)?\.json$/.test(u));
  if (!sprite) throw new Error('The HAR has no marker icons — reload the map with Ctrl+Shift+R and save it again');

  const meta = (re) => { const m = html.match(re); return m ? m[1] : null; };
  const { site, gameSlug, root } = parseGameUrl(pageUrl);
  const page = {
    mapData,
    game,
    cover: meta(/property="og:image"\s+content="([^"]+)"/i),
    // The game's large logo, as the card showed it before (the touch icon is just the site's pin).
    logo: meta(/src="(https?:[^"]*\/logo-512\.(?:png|webp|jpg))"/i) || meta(/src="(https?:[^"]*logo[^"\/]*\.(?:png|webp|jpg))"/i),
    tilesCdnUrl: windowString(html, 'tilesCdnUrl'),
    tilesBaseUrl: (game && game.config && game.config.tiles_base_url) || null,
    themeUrl: meta(/href="(https:[^"]*\/games\/[^"]*theme\.css)"/i),
    spriteBaseUrl: sprite.replace(/(markers|atlas)(@2x)?\.json$/, ''),
    title: meta(/<title>([^<]*)<\/title>/i) || '',
  };
  return { site, gameSlug, root: !!root, pageUrl: pageUrl.replace(/[?#].*$/, ''), page, files };
}

const readHar = (file) => {
  if (fs.statSync(file).size > 300 * 1024 * 1024) throw new Error('That HAR is too large (over 300 MB)');
  return parseHar(fs.readFileSync(file, 'utf8'));
};

module.exports = { parseHar, readHar };
