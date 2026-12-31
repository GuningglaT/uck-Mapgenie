#!/bin/sh
# Builds the APK. Needs: npm packages installed, esbuild (npx), JDK 17, and the Debian/Ubuntu packages
# aapt apksigner dalvik-exchange zipalign android-sdk-platform-23.
set -e
cd "$(dirname "$0")"
JAR=${ANDROID_JAR:-/usr/lib/android-sdk/platforms/android-23/android.jar}
VERSION=$(node -p "require('../package.json').version")
CODE=$(echo "$VERSION" | awk -F. '{print $1*100+$2*10+$3}')
rm -rf build && mkdir -p build/assets/www/renderer build/assets/www/node_modules/maplibre-gl/dist build/assets/www/node_modules/localforage/dist build/classes
W=build/assets/www
cp ../styles.css web/mobile.css web/mobile.js $W/
cp ../renderer/*.js ../renderer/logo.svg $W/renderer/
cp ../node_modules/maplibre-gl/dist/maplibre-gl.css ../node_modules/maplibre-gl/dist/maplibre-gl-csp.js ../node_modules/maplibre-gl/dist/maplibre-gl-csp-worker.js $W/node_modules/maplibre-gl/dist/
cp ../node_modules/localforage/dist/localforage.min.js $W/node_modules/localforage/dist/
npx --yes esbuild@0.24.0 web/api.js --bundle --format=iife --outfile=$W/api.js --log-level=warning \
  --alias:fs=./web/fs.js --alias:crypto=./web/crypto.js --alias:electron=./web/electron.js --alias:path=path-browserify \
  --inject:web/inject.js
sed -i 's#gamemap://#/gm/#g' $W/renderer/library.js $W/renderer/mapview.js
sed -e 's#gamemap:##g' \
  -e 's#<meta charset="utf-8">#<meta charset="utf-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">#' \
  -e 's#<link rel="stylesheet" href="styles.css">#<link rel="stylesheet" href="styles.css">\n  <link rel="stylesheet" href="mobile.css">#' \
  -e 's#<script src="renderer/app.js"></script>#<script src="mobile.js"></script>\n  <script src="renderer/app.js"></script>#' \
  -e 's#<script src="node_modules/localforage#<script src="api.js"></script>\n  <script src="node_modules/localforage#' \
  -e 's#press <strong>Add game</strong> and choose the file#copy the files to your phone, press <strong>Add game</strong> and choose them#' \
  ../index.html > $W/index.html
sed -e "s/versionCode=\"[0-9]*\"/versionCode=\"$CODE\"/" -e "s/versionName=\"[^\"]*\"/versionName=\"$VERSION\"/" AndroidManifest.xml > build/AndroidManifest.xml
aapt package -f -M build/AndroidManifest.xml -S res -A build/assets -I "$JAR" -F build/base.apk
javac -nowarn -source 8 -target 8 -bootclasspath "$JAR" -d build/classes java/local/uckmapgenie/MainActivity.java
dalvik-exchange --dex --min-sdk-version=26 --output=build/classes.dex build/classes
(cd build && aapt add base.apk classes.dex >/dev/null)
zipalign -f 4 build/base.apk build/aligned.apk
# Keep release.keystore: Android only installs an update signed with the same key.
[ -f release.keystore ] || keytool -genkeypair -keystore release.keystore -storepass uckmapgenie -keypass uckmapgenie -alias app -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=uck Mapgenie"
apksigner sign --ks release.keystore --ks-pass pass:uckmapgenie --out "build/uckMapgenie-$VERSION.apk" build/aligned.apk
apksigner verify "build/uckMapgenie-$VERSION.apk"
echo "build/uckMapgenie-$VERSION.apk"
