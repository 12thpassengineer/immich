#!/usr/bin/env bash
# Puts the finished macOS parts together into Immich.app (and optionally a .dmg) that runs without Docker.
# Usage: macos/assemble.sh <parts-dir> <output-app-bundle> [output-dmg]
set -euo pipefail

if [ "$#" -lt 2 ]; then
  echo "Usage: $0 <parts-dir> <output-app-bundle> [output-dmg]" >&2
  exit 1
fi

PARTS="$(cd "$1" && pwd)"
APP_BUNDLE="$2"
DMG_OUT="${3:-}"
REPO="$(cd "$(dirname "$0")/.." && pwd)"

CONTENTS="$APP_BUNDLE/Contents"
MACOS_DIR="$CONTENTS/MacOS"
RES_APP="$CONTENTS/Resources/app"

rm -rf "$APP_BUNDLE"
mkdir -p "$MACOS_DIR" "$RES_APP/node" "$RES_APP/licenses" "$RES_APP/build"

# Native Swift host binary & Info.plist
cp "$PARTS/part-host/Immich" "$MACOS_DIR/Immich"
chmod +x "$MACOS_DIR/Immich"
cp "$REPO/macos/host/Info.plist" "$CONTENTS/Info.plist"

# Server, website, and bundled native libraries
tar -xf "$PARTS/part-server/server.tar" -C "$RES_APP"
cp -R "$PARTS/part-data/"* "$RES_APP/build/"

# Bundled runtime services: PostgreSQL + pgvector, Valkey, FFmpeg, Node.js
cp -R "$PARTS/part-postgres" "$RES_APP/postgres"
cp -R "$PARTS/part-valkey" "$RES_APP/valkey"
cp -R "$PARTS/part-ffmpeg" "$RES_APP/ffmpeg"
cp "$(command -v node)" "$RES_APP/node/node"
chmod +x "$RES_APP/node/node" "$RES_APP/valkey/valkey-server" "$RES_APP/ffmpeg/ffmpeg" "$RES_APP/ffmpeg/ffprobe"

# UI and Node engine
cp -R "$REPO/macos/ui" "$RES_APP/ui"
cp "$REPO/web/src/lib/assets/fonts/GoogleSans/GoogleSans.ttf" "$RES_APP/ui/"
cp "$REPO/design/immich-logo.svg" "$RES_APP/ui/logo.svg"
cp -R "$REPO/macos/runtime" "$RES_APP/runtime"

# Generate supported media-types.json from the built Immich server
cat > "$PARTS/media-types.mjs" <<EOF
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const { mimeTypes } = await import(pathToFileURL(process.argv[2]).href);
const all = mimeTypes.getSupportedFileExtensions();
const video = all.filter((extension) => mimeTypes.isVideo('a' + extension));
writeFileSync(process.argv[3], JSON.stringify({ image: all.filter((extension) => !video.includes(extension)), video }));
EOF
"$RES_APP/node/node" "$PARTS/media-types.mjs" "$RES_APP/server/dist/utils/mime-types.js" "$RES_APP/runtime/media-types.json"

# Licenses
cp "$REPO/LICENSE" "$RES_APP/licenses/Immich.txt"
cp "$REPO/macos/THIRD-PARTY.md" "$RES_APP/licenses/THIRD-PARTY.md"

# Ad-hoc code sign the bundle so macOS Gatekeeper / local network prompts work cleanly
codesign --force --deep --sign - "$APP_BUNDLE" || true

echo "Assembled $APP_BUNDLE:"
du -sh "$RES_APP"/*

# Optionally create a drag-to-Applications .dmg
if [ -n "$DMG_OUT" ]; then
  STAGE="$(mktemp -d)"
  trap 'rm -rf "$STAGE"' EXIT
  cp -R "$APP_BUNDLE" "$STAGE/Immich.app"
  ln -s /Applications "$STAGE/Applications"
  mkdir -p "$(dirname "$DMG_OUT")"
  rm -f "$DMG_OUT"
  hdiutil create -volname "Immich" -srcfolder "$STAGE" -ov -format UDZO "$DMG_OUT"
  ls -lh "$DMG_OUT"
fi
