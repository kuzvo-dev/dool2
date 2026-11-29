# @dool2/phone-app — the Dool2 phone app (Android, store app)

The phone app people install from the store (`com.dool2.app`, Capacitor). It talks to Dool2 on the person's own PC
through the relay with end-to-end encryption ([ADR 0012](../../docs/decisions/0012-phone-link.md)); the v2 PC serves it
through the v1-compatible link in [`apps/agentd/src/legacy-phone.ts`](../../apps/agentd/src/legacy-phone.ts). The app
sends only the operations that link allows (`PC_OPERATIONS` in `src/app/core.ts` mirrors `REMOTE_OPERATIONS`).

```bash
pnpm turbo run build --filter=@dool2/phone-app   # → apps/phone/dist (also served by the relay at /app/)
pnpm --filter @dool2/phone-app typecheck
pnpm --filter @dool2/phone-app test
```

## Screens

1. **Connect**: in the PC app open My Dool2 → Connect your phone and scan the QR with [Scan QR]. The QR works once,
   for 10 minutes. If another phone already holds the approval key, that phone is asked to allow the new one with its
   chip key (ADR 0079); the old phone is then disconnected.
2. **Chat**: one conversation. A message sent while Dool2 works steers the running turn; the work line under it says
   what Dool2 is doing now. Routine and proactive results arrive as Dool2's messages.
3. **Approvals**: payment and sending cards are signed with keys in the phone's security chip (ADR 0043); payments
   ask for the phone lock first.
   Cards show who receives it, with a warning when only the page named the recipient or named several (ADR 0060).
   **Questions** Dool2 puts to the person (permission, a draft to confirm, a choice; ADR 0063) open as one sheet, and
   **Stop everything** above the composer stops everything at once while Dool2 works (ADR 0064).
4. **Sign-in sheets**: when a task needs a login Dool2 does not have, the ID and password go from the phone straight
   into the PC vault (the AI never sees them).
5. **Remote screen**: a tab Dool2 handed over for a CAPTCHA or an identity check (ADR 0056) is shown live; taps,
   typing and scrolling go into that tab only, and [Done] gives it back.
6. **Settings** (menu): payment check, theme, language, the AI (picked on the PC, ADR 0067), the PC link, the vault
   (masked list) and my info.
7. **Look around without a PC**: a pretend PC in the app answers, for store review (`src/app/review.ts`). Long press an
   answer → Report this answer posts it to the Dool2 team (`dool2.com/api/report`).

## What it guarantees

- This phone's link key is created as non-extractable and kept in IndexedDB; approval keys stay in the Android
  Keystore (StrongBox when the phone has it).
- Only the PC and this phone can open what is exchanged. The relay passes ciphertext only.
- Notifications (ADR 0042, 0080) are asked for only when the person presses [Turn on] in Settings. The PC wakes the
  phone with one generic line per kind ("approval needed"), sealed with a key this phone made (`PushKeys.java`) and sent
  through the official relay as an FCM data message; the content comes over the encrypted link once the app opens.
  `android/app/google-services.json` is the store app's public Firebase client config; a build without it still builds
  with notifications off.

## Android builds

- **Debug = test build.** `./gradlew assembleDebug` makes `com.dool2.app.test` named "두리 테스트" (`src/debug`), so it
  installs next to the store app (a debug signature can't update the Play install) and pairs on its own. Its Firebase
  client entry is `src/debug/google-services.json`. Release builds stay `com.dool2.app`, versionCode 77+.

```bash
pnpm turbo run build --filter=@dool2/phone-app && (cd apps/phone && pnpm exec cap sync android)
cd apps/phone/android
./gradlew assembleDebug                      # test APK (debug key)
```

Needs JDK 21 and the Android SDK (`ANDROID_HOME`). Every pull request that touches the phone app builds the debug APK
in CI (`.github/workflows/android.yml`).

**Smoke screenshots** (a running emulator or a phone with USB debugging): `scripts/smoke-android.sh` installs the debug
APK, opens the demo and saves screenshots to `apps/phone/out/` (demo data only).

**Release** (Google Play): Actions tab → **Android** → Run workflow with a `version_code` higher than the last upload
and a `version_name`. It builds the AAB and APK signed with the upload key (repo secrets `ANDROID_KEYSTORE_B64`,
`ANDROID_KEYSTORE_PASSWORD`) and attaches them to the run. Play re-signs the AAB for users (Play App Signing).
Locally:

```bash
DOOL2_ANDROID_KEYSTORE=<upload.jks> DOOL2_ANDROID_KEYSTORE_PASSWORD=<password> \
  ./gradlew bundleRelease assembleRelease -PversionCode=77 -PversionName=0.3.0
```

The defaults in `android/app/build.gradle` are the current release (versionName 0.3.0, versionCode 77). A phone with the
debug-signed test app cannot update to a release-signed one (different signature): uninstall first, which also drops
the PC pairing.
