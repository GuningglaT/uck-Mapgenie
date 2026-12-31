'use strict';
// The map's sidebar is a drawer on a phone.
(() => {
  const side = document.getElementById('sidebar');
  const button = document.createElement('button');
  button.id = 'drawer-btn';
  button.type = 'button';
  const set = (open) => { side.classList.toggle('drawer-open', open); button.textContent = open ? '✕ Map' : '☰ Filters'; };
  set(false);
  button.addEventListener('click', () => set(!side.classList.contains('drawer-open')));
  document.getElementById('mapscreen').appendChild(button);
  window.closeDrawer = () => { if (!side.classList.contains('drawer-open')) return false; set(false); return true; };
  // picking a search result shows it on the map
  document.getElementById('search-results').addEventListener('click', () => set(false));
})();
