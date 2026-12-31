'use strict';
// The strict content policy needs MapLibre's worker as a file of its own.
maplibregl.setWorkerUrl(new URL('node_modules/maplibre-gl/dist/maplibre-gl-csp-worker.js', document.baseURI).href);
