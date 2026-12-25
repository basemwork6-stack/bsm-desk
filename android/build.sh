#!/bin/bash
# Builds dist/BSM-Desk.apk. Needs ANDROID_HOME (platform 35, build-tools 35.0.1, ndk 28.2.13676358),
# Go, a JDK and ImageMagick. KEY is the signing key: every update must be signed with the same one.
set -euo pipefail
: "${SERVER=wss://bsm-desk.bsmsoft8.workers.dev/}" "${ABIS=arm64-v8a armeabi-v7a}" "${OUT=dist/BSM-Desk.apk}" "${DEBUG=}"
REV=1 # raise it for each new app of the same version; back to 0 with a new version
: "${KEY:?set KEY to BSM-Desk-android.p12}"
cd "$(dirname "$0")/.."
T=$ANDROID_HOME/build-tools/35.0.1
JAR=$ANDROID_HOME/platforms/android-35/android.jar
NDK=$ANDROID_HOME/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin
name=$(sed -n 's/^\tversion  *= "\(.*\)"/\1/p' app.go)
IFS=. read -r a b c <<<"$name"
code=$((a * 1000000 + b * 10000 + c * 100 + REV))
[ $REV = 0 ] || name=$name.$REV
W=$(mktemp -d); trap 'rm -rf "$W"' EXIT
mkdir -p "$W/res" "$W/gen" "$W/classes" "$W/apk/lib" "$(dirname "$OUT")"
cp -r android/res/. "$W/res"
for d in mdpi:48 hdpi:72 xhdpi:96 xxhdpi:144 xxxhdpi:192; do
  mkdir -p "$W/res/mipmap-${d%:*}"
  convert icon.png -resize "${d#*:}x${d#*:}" "$W/res/mipmap-${d%:*}/icon.png"
done
for abi in $ABIS; do
  case $abi in
    arm64-v8a) arch=arm64 cc=aarch64-linux-android24-clang ;;
    armeabi-v7a) arch=arm cc=armv7a-linux-androideabi24-clang ;;
    x86_64) arch=amd64 cc=x86_64-linux-android24-clang ;;
  esac
  CGO_ENABLED=1 GOOS=android GOARCH=$arch GOARM=7 CC=$NDK/$cc go build -buildmode=c-shared -trimpath \
    -ldflags "-s -w -X main.defaultServer=$SERVER -X main.phoneBuild=${REV#0}" -o "$W/apk/lib/$abi/libbsmdesk.so" .
  rm "$W/apk/lib/$abi/libbsmdesk.h"
done
"$T/aapt2" compile --dir "$W/res" -o "$W/res.zip"
"$T/aapt2" link -I "$JAR" --manifest android/AndroidManifest.xml --java "$W/gen" -o "$W/base.apk" --min-sdk-version 24 --target-sdk-version 34 \
  --version-code "$code" --version-name "$name" ${DEBUG:+--debug-mode} "$W/res.zip"
javac -nowarn -source 11 -target 11 -Xlint:-options -cp "$JAR" -d "$W/classes" $(find android/src "$W/gen" -name '*.java')
"$T/d8" --release --min-api 24 --lib "$JAR" --output "$W/apk" $(find "$W/classes" -name '*.class')
(cd "$W/apk" && zip -qr "$W/base.apk" .)
"$T/zipalign" -P 16 -f 4 "$W/base.apk" "$W/aligned.apk"
"$T/apksigner" sign --ks "$KEY" --ks-type PKCS12 --ks-pass "pass:${KEYPASS:-bsmdesk}" --out "$OUT" "$W/aligned.apk"
rm -f "$OUT.idsig"
"$T/apksigner" verify --print-certs "$OUT" | grep -v '^Picked' | head -3
ls -l "$OUT"
