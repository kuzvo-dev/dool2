#!/usr/bin/env bash
# Smoke screenshots of the store app on a running emulator (or a phone with USB debugging), demo data only.
# Builds the debug APK, installs it, opens "Look around without a PC", asks for an order and saves the screens to
# apps/phone/out/. The taps are for a 1080x2400 screen (the default Pixel emulator); other sizes need other spots.
set -euo pipefail
cd "$(dirname "$0")/.."
ADB="${ANDROID_HOME:-$HOME/Library/Android/sdk}/platform-tools/adb"
OUT=out
mkdir -p "$OUT"
pnpm build >/dev/null
pnpm exec cap sync android >/dev/null
(cd android && ./gradlew assembleDebug --no-daemon -q)
"$ADB" install -r android/app/build/outputs/apk/debug/app-debug.apk >/dev/null
shot() { "$ADB" exec-out screencap -p >"$OUT/smoke-$1.png"; echo "$OUT/smoke-$1.png"; }
"$ADB" shell pm clear com.dool2.app.test >/dev/null
"$ADB" shell am start -n com.dool2.app.test/com.dool2.app.MainActivity >/dev/null
sleep 6
shot intro
"$ADB" shell input tap 540 1694 # Look around without a PC
sleep 3
shot consent
"$ADB" shell input tap 540 1704 # agree (the AI consent, once)
sleep 2
"$ADB" shell input tap 400 2225 # the composer
sleep 1
"$ADB" shell input text order
sleep 1
"$ADB" shell input tap 977 1430 # send (keyboard up)
sleep 1
"$ADB" shell input keyevent 4 # hide the keyboard
sleep 2
shot working
sleep 6
shot approval
"$ADB" shell input tap 975 1652 # close the sheet
sleep 1
"$ADB" shell input tap 100 220 # menu
sleep 1
"$ADB" shell input tap 190 490 # settings
sleep 2
shot settings
"$ADB" shell input tap 100 220 # menu
sleep 1
"$ADB" shell input tap 190 372 # chat
sleep 1
"$ADB" shell input tap 400 2225 # the composer
sleep 1
"$ADB" shell input text train
sleep 1
"$ADB" shell input tap 977 1430 # send
sleep 1
"$ADB" shell input keyevent 4
sleep 4
shot ask
