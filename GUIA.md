# Guía: nuestra versión de uck Mapgenie (5.5.0)

## Cómo se usa
1. Abrir el mapa de MapGenie en el navegador, sin iniciar sesión.
2. F12 → Network → Ctrl+Shift+R → esperar a que se vean los marcadores.
3. Click derecho en la lista → **Save All As HAR**.
4. En la app: **Choose HAR file…** → elegir tiles y capturas → **Add game**.
5. Borrar el HAR (puede tener cookies).

Un HAR por mapa. Importar otro mapa del mismo juego lo suma; importar el mismo lo actualiza. El progreso se conserva. Importar necesita internet (tiles y capturas); usar el mapa no.

## Código
| Archivo | Qué hace |
|---|---|
| `lib/har.js` | Lee el HAR: `window.mapData`, `window.game`, `/api/v1/maps/{id}/data`, ruta de los íconos. No lee cookies ni headers. |
| `lib/library.js` | Importa: arma marcadores, íconos, portada; descarga tiles y capturas. Guarda `page.json` para "Download missing files". |
| `lib/source.js` | Nombre del juego según la dirección de la página. |
| `lib/build-markers.js` | Convierte las coordenadas. |
| `renderer/mapview.js` | Dibuja el mapa con MapLibre GL (GPU), igual que MapGenie. Íconos en una capa `symbol`, tiles locales por el protocolo `gmt://`, símbolos sueltos a escala 2/3. |

Íconos: formato viejo `markers/markers.json` o nuevo `icon-set/.../atlas@2x.json`. En el atlas, `g.` es símbolo suelto y `m.` pin completo (tiene prioridad).

## Compilar (Node 22.12+)
```bash
npm install
npm start
npm test
npm run build:linux   # AppImage en dist/
```

## Datos
Juegos y progreso: `~/.config/game-map-tracker`. No cambiar `name` en `package.json` sin migrar esa carpeta.

## Si un HAR falla
Leer el mensaje y `app.log` (**Help → Show log folder**). Ajustar `lib/har.js` o `downloadSprite` en `lib/library.js`, y agregar el caso a `test/har.test.js`.

## Sin verificar
- Fluidez de la 4.0.0 con GPU real (se probó con GPU por software).
- GTA 4: no se probó (falta su HAR).
- Descarga de tiles y capturas desde HAR: no se probó contra MapGenie.

## Origen y licencia
Fork de https://github.com/bajicognjen/game-map-tracker 2.7.1 (commit `dad4da3`), sin actualizaciones automáticas. Licencia MIT: conservar `LICENSE`. Bajar datos de MapGenie puede ir contra sus términos: uso personal.

## Cambios 4.1.0
- GTA 5: una ubicación perdida agrandaba la grilla de tiles (`lib/build-markers.js`); los 403 fuera del mapa se toman como vacío (`lib/tiles.js`).
- Error `write EPIPE` al cerrar la terminal: corregido en `main.js`.
- Zoom con rueda suavizado, portadas con `logo-512`, borrado por juego y total.

## Pendiente
Sección de guías.

## Cambios 4.2.0
- Estilos de mapa: cada `tile_set` se baja en su carpeta (`tiles`, `tiles-<nombre>-N`); botones abajo a la derecha.
- Sidebar del juego: `lib/theme.js` lee `theme.css` (colores, fuente, imagen) y se guarda en `theme/`. Estilos en `styles.css` (`.skin-game`). Botón para volver al clásico.

## Cambios 5.0.0
- Nombre "uck Mapgenie" con logo F. `name` en `package.json` y la carpeta de datos no cambian, para no perder juegos.
- Biblioteca nueva (`index.html`, `renderer/library.js`, estilos al final de `styles.css`), colecciones (`lib/collections.js`) y cola de HAR.

## Cambios 5.1.0
- El mapa se ubica en un "mundo" 4 veces más ancho (`K`, `SHIFT` en `mapview.js`): corrige el corte de RDR2.
- El contorno toma el color del borde del mapa, apenas oscurecido; si el estilo trae `background_color` (GTA 6) se usa tal cual.
- Botones laterales del mouse y Alt+flechas (`renderer/app.js`); clic en la portada abre el mapa.

## Cambios 5.2.0
- Sello brújula + F (`renderer/logo.svg`, `build/icon.png`). Exportar, importar y borrar todo pasaron a Settings.

## Pendiente
- APK para Android: requiere portar la parte de Node (importar HAR, descargas, archivos).

## Cambios 5.4.0
- Íconos en la biblioteca, ayuda ampliada, F con brújula diagonal semitransparente (`renderer/compass.svg`, `logo.svg`).

## Android (en curso)
- `android/build.sh` compila el APK; falta probar la interfaz móvil.

## Cambios 5.5.0
- Sidebar del juego: contraste medido (`readable` en `mapview.js`), símbolos sueltos en temas claros, categorías secundarias apagadas como en la web.
- Copia completa `.uckbackup` (`lib/archive.js`): todo desde Settings, un juego desde su menú.

## Pendiente
- Project Zomboid (`projectzomboidmap.com`): OpenSeadragon + pzmap2dzi; hace falta un HAR.
