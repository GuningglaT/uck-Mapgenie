<div align="center">

<img src="build/icon.png" width="128" alt="uck Mapgenie logo">

# uck Mapgenie

**Interactive game maps that work offline, with collectible tracking.**

![Version](https://img.shields.io/badge/version-5.5.0-blue)
![Platform](https://img.shields.io/badge/platform-Linux%20%7C%20Windows%20%7C%20Android-informational)

</div>

---

## ✨ Features

- 🗺️ **Offline maps**: once imported, no internet needed
- ✅ **Progress tracking**, kept when you update a map
- ⚡ **GPU rendering** with MapLibre GL
- 🎨 **Map styles and per-game sidebar themes**
- 📚 **Library and collections** to organize your games
- 📥 **Import queue** for several HAR files
- 💾 **Full backups** (`.uckbackup`), one game or everything

## 🚀 Getting started

Requires [Node.js](https://nodejs.org) 22.12 or newer.

```bash
git clone https://github.com/GuningglaT/uck-Mapgenie.git
cd uck-Mapgenie
npm install
npm start
```

To build the AppImage (output in `dist/`):

```bash
npm run build:linux
```

## 🎮 Adding a game

1. Open the MapGenie map in your browser **without logging in**.
2. Press **F12 → Network**, reload with **Ctrl+Shift+R** and wait for the markers.
3. Right-click the request list → **Save All As HAR**.
4. In the app: **Choose HAR file…** → pick tiles and screenshots → **Add game**.
5. Delete the HAR file (it can contain cookies).

One HAR per map. Importing another map of the same game adds it; importing the same map updates it. Importing needs internet to download tiles and screenshots.

---

<div align="center">
<img src="build/fuck-mapgenie.png" width="420" alt="Fuck Mapgenie">
</div>
