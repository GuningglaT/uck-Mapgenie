'use strict';
/** Turns the address of a map page into the names the library stores a game under. */
const SLUG = '[a-z0-9][a-z0-9_-]*';
// Some games have a site of their own, with the map on the front page: name them after the domain.
const siteSlug = (site) => new URL(site).hostname.toLowerCase().replace(/^www\./, '').replace(/\.[a-z]+$/, '').replace(/[^a-z0-9]+/g, '-');

/** Accepts "https://<site>/", "https://<site>/<game>" or "https://<site>/<game>/maps/<map>". */
function parseGameUrl(input) {
  const url = String(input || '').trim();
  const root = url.match(/^(https?:\/\/[^/?#]+\.[a-z]+)\/?(?:[?#].*)?$/i);
  if (root) return { site: root[1], gameSlug: siteSlug(root[1]), root: true };
  const m = url.match(new RegExp(`^(https?://[^/?#]+)/(${SLUG})(?:/maps/(${SLUG}))?/?(?:[?#].*)?$`, 'i'));
  if (!m) throw new Error('This HAR comes from a page that is not a game map');
  return { site: m[1], gameSlug: m[2].toLowerCase(), root: false };
}

module.exports = { parseGameUrl };
