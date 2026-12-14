# Gloopy

A soft-body merge puzzle for Android, with blobs that flow like thick water, and daily challenges.

- Three blobs float on a **shelf** above the jar. **Drag** from one and **stretch the arrow**: 4 notches = 4 power levels.
- Shoot **down** to push it into the jar; shoot **sideways/up** into a matching shelf blob to **mix** them. The mix stays on the shelf until you shoot it.
- Two blobs with the same number merge into the next one (2 → 4 → 8 → … → 2048 and beyond).
- Two spring **bumpers** stick out of the jar's side walls. The pile presses them back into the walls (they turn red as they go); if **both** are pushed all the way in at the same time, you lose.
- **Daily challenge:** a new goal with a twist every day (narrow jar, no flicks, slam-only, chain reactions, point rush…), the same blob sequence for that day, and a streak counter.
- Blob faces can be switched on in the pause menu.

## Install

Download `release/Gloopy-1.5.apk` on your phone and open it (allow "install unknown apps" for your browser/files app when asked).

## How it's built

- The game is HTML5 canvas + JavaScript in `app/src/main/assets/` (`game.js` holds the soft-body physics:
  each blob is a ring of Verlet points with a pressure (volume) constraint, a slack membrane (surface tension), depth-dependent
  spreading (liquid weight), viscosity and very weak shape matching, with frictionless-ish point-vs-polygon collisions;
  the bumpers are spring pistons the blobs push against).
- `MainActivity.java` hosts it in a full-screen WebView and gives it saved data (best score, paused game) and vibration.
- Build: `./gradlew assembleRelease` (needs the Android SDK; set `sdk.dir` in `local.properties`).
- `app/gloopy-sideload.keystore` is a shared hobby signing key so new builds install over old ones. Don't use it for the Play Store.

Font: [Unbounded](https://github.com/googlefonts/unbounded), SIL Open Font License (`app/src/main/assets/fonts/OFL.txt`).
