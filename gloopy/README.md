# Gloopy

A squishy soft-body merge puzzle for Android.

- **Drag** to aim the blob, **let go** to drop it gently, **flick down** to slam it in.
- Two blobs with the same number merge into the next one (2 → 4 → 8 → … → 2048 and beyond).
- Don't let the jar overflow the red line.

## Install

Download `release/Gloopy-1.0.apk` on your phone and open it (allow "install unknown apps" for your browser/files app when asked).

## How it's built

- The game is HTML5 canvas + JavaScript in `app/src/main/assets/` (`game.js` holds the soft-body physics:
  each blob is a ring of Verlet points kept round by shape matching, with point-vs-polygon collisions).
- `MainActivity.java` hosts it in a full-screen WebView and gives it saved data (best score, paused game) and vibration.
- Build: `./gradlew assembleRelease` (needs the Android SDK; set `sdk.dir` in `local.properties`).
- `app/gloopy-sideload.keystore` is a shared hobby signing key so new builds install over old ones. Don't use it for the Play Store.
