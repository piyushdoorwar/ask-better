#!/usr/bin/env bash
# Packages the extension as dist/askbetter-<version>.zip with the release version
# stamped into its manifest. The version is the first argument (a tag such as
# v1.2.3 or v1.3.0-beta.1), else the local manifest version. Chrome only accepts dotted
# numbers as `version`, so a pre-release suffix goes into `version_name` only.
# CI passes the release tag explicitly. Local builds use the unpacked version.
# Only what the extension loads is shipped: site/, store-assets/, scripts/ and the
# docs stay out of the store package.
set -euo pipefail
cd "$(dirname "$0")/.."
tag="${1:-$(node -p 'require("./manifest.json").version')}"
full="${tag#v}"
version="${full%%-*}"
if ! [[ "$full" =~ ^(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})(-[A-Za-z0-9][A-Za-z0-9.-]*)?$ ]] ||
   [[ "$version" == "0.0.0" ]] ||
   (( BASH_REMATCH[1] > 65535 || BASH_REMATCH[2] > 65535 || BASH_REMATCH[3] > 65535 )); then
  echo "Invalid Chrome release version: $tag (expected vX.Y.Z or vX.Y.Z-suffix)" >&2
  exit 1
fi

zip="dist/askbetter-$full.zip"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
cp -r background.js content injected ui assets LICENSE "$stage/"
VERSION="$version" VERSION_NAME="$full" node -e '
  const fs = require("node:fs");
  const manifest = JSON.parse(fs.readFileSync("manifest.json", "utf8"));
  manifest.version = process.env.VERSION;
  if (process.env.VERSION_NAME !== process.env.VERSION) manifest.version_name = process.env.VERSION_NAME;
  else delete manifest.version_name;
  fs.writeFileSync(process.argv[1], JSON.stringify(manifest, null, 2) + "\n");
' "$stage/manifest.json"

mkdir -p dist
rm -f "$zip"
(cd "$stage" && zip -q -r -X - manifest.json background.js content injected ui assets LICENSE) > "$zip"
unzip -tq "$zip"
# Check the manifest Chrome will actually read, including its location.
unzip -p "$zip" manifest.json | cmp - "$stage/manifest.json"
echo "Packaged $zip (manifest version $version)"
