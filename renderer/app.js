'use strict';
/** Screen switching (library <-> map view) The app always starts on the library. */
(async function main() {
  const $ = (id) => document.getElementById(id);
  const screens = { library: $('library'), map: $('mapscreen') };
  const show = (name) => { for (const [key, node] of Object.entries(screens)) node.classList.toggle('hidden', key !== name); };
  const toast = (m) => window.MapView.toast(m);

  // ---------- places visited, for the mouse's back and forward buttons ----------
  const trail = [{ view: 'games', collection: null }];
  let at = 0;
  let libraryPlace = trail[0]; // where the library was last
  let onMapScreen = false;
  let chain = Promise.resolve(); // one screen change at a time: a second click waits for the first

  function remember(place) {
    if (JSON.stringify(trail[at]) === JSON.stringify(place)) return;
    trail.splice(at + 1, trail.length, place);
    at = trail.length - 1;
  }

  async function display(place) {
    if (place.map) {
      show('map');
      onMapScreen = true;
      try {
        await window.MapView.open(place.source, place.game, place.map);
        return;
      } catch (err) { // e.g. a game deleted since it was visited
        toast(String((err && err.message) || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
        place = libraryPlace;
      }
    }
    libraryPlace = place;
    if (onMapScreen) {
      onMapScreen = false;
      window.MapView.close();
      document.title = 'uck Mapgenie'; // the window title adds the version (main.js)
      show('library');
      await window.Library.refresh();
    }
    window.Library.restore(place);
  }
  const go = (place) => { chain = chain.then(() => display(place)).catch((err) => console.error(err)); };
  const visit = (place) => { remember(place); go(place); };
  function step(by) {
    if (!trail[at + by]) return;
    at += by;
    go(trail[at]);
  }

  const openMap = (source, game, map) => visit({ source, game, map });
  const showLibrary = () => visit(libraryPlace);

  // Android's back button: close the drawer, then go back one place; false leaves the app.
  window.appBack = () => {
    if (window.closeDrawer && window.closeDrawer()) return true;
    if (!at) return false;
    step(-1);
    return true;
  };

  // Buttons 3 and 4 are the side buttons of the mouse; Alt + arrows do the same from the keyboard.
  for (const type of ['mousedown', 'mouseup', 'auxclick']) {
    window.addEventListener(type, (e) => {
      if (e.button !== 3 && e.button !== 4) return;
      e.preventDefault();
      e.stopPropagation();
      if (type === 'mouseup') step(e.button === 3 ? -1 : 1);
    }, true);
  }
  window.addEventListener('keydown', (e) => {
    if (!e.altKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    e.preventDefault();
    step(e.key === 'ArrowLeft' ? -1 : 1);
  });

  // The version is always on screen: the Library's top bar and the map sidebar's footer.
  window.api.appInfo().then((info) => {
    for (const node of document.querySelectorAll('[data-app-version]')) {
      node.textContent = node.dataset.appVersion === 'short' ? `v${info.version}` : `Version ${info.version}`;
    }
  }).catch(() => {});

  window.Library.init({ onOpen: openMap, onMove: (place) => { libraryPlace = place; remember(place); } });
  window.MapView.init({ onBack: showLibrary, onSwitch: openMap });
  window.api.onMenu((action) => { if (action === 'library') showLibrary(); });

  // Earlier versions reopened the last map on start-up; drop what they stored.
  try { localStorage.removeItem('game-map-tracker:last-map'); } catch { /* ignore */ }
  show('library');
  await window.Library.refresh();
})().catch((err) => {
  console.error(err);
  document.body.insertAdjacentHTML('beforeend', `<pre style="position:fixed;inset:0;margin:0;padding:24px;background:#300;color:#fff;overflow:auto;z-index:9999">Failed to start: ${String((err && err.stack) || err).replace(/</g, '&lt;')}</pre>`);
});
