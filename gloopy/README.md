# Gloopy

A squishy soft-body merge puzzle for Android, with a stark flat look and daily challenges.

- **Drag** to aim the blob, **let go** to drop it gently, **flick down** to slam it in.
- Two blobs with the same number merge into the next one (2 → 4 → 8 → … → 2048 and beyond).
- A blob resting past the **bumpers** at the top of the jar fills them up; when they're full, you lose.
- **Daily challenge:** a new goal with a twist every day (narrow jar, no flicks, slam-only, chain reactions, point rush…), the same blob sequence for that day, and a streak counter.
- Blob faces can be switched on in the pause menu.

## Install

Download `release/Gloopy-1.2.apk` on your phone and open it (allow "install unknown apps" for your browser/files app when asked).

## How it's built

- The game is HTML5 canvas + JavaScript in `app/src/main/assets/` (`game.js` holds the soft-body physics:
  each blob is a ring of Verlet points with a pressure (volume) constraint, a membrane and weak shape matching, with point-vs-polygon collisions).
- `MainActivity.java` hosts it in a full-screen WebView and gives it saved data (best score, paused game) and vibration.
- Build: `./gradlew assembleRelease` (needs the Android SDK; set `sdk.dir` in `local.properties`).
- `app/gloopy-sideload.keystore` is a shared hobby signing key so new builds install over old ones. Don't use it for the Play Store.

Font: [Unbounded](https://github.com/googlefonts/unbounded), SIL Open Font License (`app/src/main/assets/fonts/OFL.txt`).
