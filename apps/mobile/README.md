# Plandera mobile app

The app for Android and iPhone: React Native with Expo, started from the template
`preset-reactnative-expo-frontend-rust-backend-e2ee-github`. It signs in to the same account as the web
app and shows the calendar and the to-dos, also without a connection. Reminders are set on the phone
itself, so they come with the app closed and no server knows about them.

## Working on it

This folder is its own pnpm project (own lockfile, `node_modules` without symlinks, which React Native
needs). The root workspace leaves it out.

```bash
nix develop .#mobile               # in the repository root
cd apps/mobile
npx -y pnpm@9.15.0 install
npx tsc --noEmit                   # types
npx vitest run                     # unit tests
npx expo run:android               # on an emulator or phone
```

To use a local server, start the web app and backend, run `adb reverse tcp:3000 tcp:3000` and
`adb reverse tcp:3001 tcp:3001`, and enter `http://localhost:3000` in the app under "Server"
(only while signed out). Plain `http` is only accepted for this computer's own address, and Android
blocks it in release builds.

## How it is built

- `app/`: routes only, one line each. `src/screens/`: the screens.
- `@/…` is `apps/frontend/…`: encryption, API client, offline copy, recurrence rules, reminders and texts
  are the web app's own code, not a copy. `metro.config.js` maps two packages to the phone's versions in
  `src/platform/`, where everything browser code expects is filled in (`globals.ts`).
- `src/platform/record-cache.ts`: decrypting a few hundred entries takes long on a phone, so decrypted
  entries are kept, sealed again with a key from the account's key. Signing out empties it.
- `src/data/store.ts`: the screens only show what is stored on the phone. A refresh fills that copy.
- `src/notifications/reminders.ts`: the reminders of the next 60 days. Android keeps their texts in the
  app's private storage until they are shown.
- `locales/`: only the texts the web app does not have, under `mobile.*`.

## Release

Raise `version` and `versionCode` in `app.json` and push to `main`: GitLab CI builds and signs the app and
uploads it to the Open App Store (see `apps/docs/deployment/GITLAB-CI.md`). The store takes each version
code only once.

`nix develop .#mobile --command apps/mobile/scripts/build-release-apk.sh` builds the same signed APK in
`dist/` here. The key is outside of the repository in `~/.local/share/plandera/`, with a copy in the CI
variables. An app signed with another key cannot update an installed one, so never make a new one.
