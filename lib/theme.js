'use strict';
/** Reads the handful of look-and-feel values the sidebar needs from a game's theme.css and saves its assets. */
const fs = require('fs');
const path = require('path');

/** Custom properties declared on :root (first one wins), with var() references filled in. */
function cssVars(css) {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const raw = {};
  for (const block of clean.matchAll(/:root[^{}]*\{([^{}]*)\}/g)) {
    for (const d of block[1].matchAll(/(--[\w-]+)\s*:\s*((?:url\("[^"]*"\)|url\('[^']*'\)|[^;])+)/g)) if (!(d[1] in raw)) raw[d[1]] = d[2].trim();
  }
  const resolve = (v, depth = 0) => (depth > 6 ? v : v.replace(/var\((--[\w-]+)(?:\s*,\s*([^()]*))?\)/g, (m, name, fallback) => (raw[name] !== undefined ? resolve(raw[name], depth + 1) : fallback || '')));
  return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, resolve(v)]));
}

function readTheme(css) {
  const v = cssVars(css);
  const pick = (...names) => names.map((n) => v[n]).find((x) => x && !/url\(/.test(x)) || null;
  const family = (v['--title-font-family'] || '').split(',')[0].replace(/['"]/g, '').trim();
  const faces = [...css.matchAll(/@font-face\s*\{([^}]*)\}/g)].map((m) => ({
    family: ((m[1].match(/font-family:\s*['"]?([^'";]+)/) || [])[1] || '').trim(),
    weight: Number((m[1].match(/font-weight:\s*(\d+)/) || [])[1] || 400),
    italic: /font-style:\s*italic/.test(m[1]),
    url: (m[1].match(/url\(['"]?(https:[^'")]+\.woff2?)/) || [])[1],
  })).filter((f) => f.url && f.family === family && !f.italic).sort((a, b) => Math.abs(a.weight - 700) - Math.abs(b.weight - 700));
  const image = Object.values(v).map((x) => (x.match(/url\(["']?(https:[^"')]+\.(?:webp|png|jpe?g))/) || [])[1]).find(Boolean) || null;
  return {
    vars: {
      background: pick('--sidebar-background', '--sidebar-background-color'),
      text: pick('--text-color'),
      accent: pick('--accent-color'),
      heading: pick('--secondary-accent-color', '--title-font-color', '--text-color'),
      button: pick('--background-color-button', '--gta-soft', '--accent-color'),
      field: pick('--gta-field', '--background-color-button'),
      border: pick('--border-color'),
      radius: pick('--gta-radius') || '0px',
    },
    fontUrl: faces.length ? faces[0].url : null,
    imageUrl: image,
  };
}

/** Save theme.json (and its font and picture) into the game's folder. */
async function saveTheme(gameDir, themeUrl, logoUrl, fetch, signal) {
  const css = await fetch(themeUrl, { signal });
  if (!css) return false;
  const theme = readTheme(css.toString('utf8'));
  const dir = path.join(gameDir, 'theme');
  fs.mkdirSync(dir, { recursive: true });
  for (const [key, url] of [['font', theme.fontUrl], ['image', theme.imageUrl], ['logo', logoUrl]]) {
    if (!url) continue;
    try {
      const buf = await fetch(url, { signal });
      if (!buf) continue;
      const file = `${key}${path.extname(new URL(url).pathname) || '.png'}`;
      fs.writeFileSync(path.join(dir, file), buf);
      theme[key] = `theme/${file}`;
    } catch (err) { if (err.name === 'CancelledError') throw err; }
  }
  fs.writeFileSync(path.join(dir, 'theme.json'), JSON.stringify(theme));
  return true;
}

module.exports = { readTheme, saveTheme };
