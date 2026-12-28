# Plandera for the desktop

Calendar and to-dos as a native app, in Rust with [iced](https://iced.rs). It uses the same account as
the web and phone apps and the same end-to-end encryption: the server never sees a readable entry.

```sh
nix run .#desktop            # build and start (from the repository's root)
nix develop .#desktop        # a shell with everything to work on it
cd apps/desktop && cargo run
```

## Parts

- `core/` (`plandera-core`): encryption, server, local copy, repeating events, reminders, to-do rules. No
  window, so everything in it can be tested alone.
- `app/` (`plandera-desktop`, program `plandera`): the window.
  - `app.rs`: state and messages; `pages.rs`: pages; `dialogs.rs`: windows inside the window; `grid.rs`:
    the calendar, drawn on a canvas; `carry.rs`: to-dos that are dragged into it from beside it
  - `fx.rs`: all animations; `theme.rs`: the style guide's colours; `t.rs`: texts in three languages
- `package.nix`: the Nix package with menu entry and icon

## What it keeps on the computer

- **Session and crypt key** in the system's keychain, nowhere else. Without a keychain the app asks for the
  password at each start.
- **A copy of the account** in `~/.local/share/plandera-desktop`, encrypted as on the server. Changes made
  offline wait in it until they can be sent.
- **Preferences** in the same folder. They hold no entries.

Only one app runs at a time, since two would overwrite each other's copy.

## Rules shared with the web app

The core does in Rust what `apps/frontend/utils` does in TypeScript. After changing encryption, repeating
events, reminders or quick entry there, change it here too. `core/tests/web-vectors.json` holds results of the
web app's own code; `core/tests/web-vectors.ts` makes it.

## Not in here

Import and export, password, recovery phrase and account deletion are in the web app, and so are the entries
of calendars subscribed to by address. Reminders come while the app is open.

## Tests

```sh
cargo test --workspace
PLANDERA_SHOTS=/tmp/shots ICED_TEST_BACKEND=tiny-skia cargo test shots   # also draws every page
```

`core/tests/server.rs` and `everything_arrives_at_the_server` in `app/src/shots.rs` need a test server and an
account on it, never a real one:

```sh
PLANDERA_TEST_SERVER=http://localhost:3001 PLANDERA_TEST_APP=http://localhost:3000 \
PLANDERA_TEST_EMAIL=… PLANDERA_TEST_PASSWORD=… cargo test --workspace
```

Test against a server behind HTTPS too, since that brings HTTP/2 (`SSL_CERT_FILE` names the certificate of a
local one). Self-hosted servers may be older than the app: whatever was added after 3.14 has to be optional.

For tests, `PLANDERA_DATA_DIR` moves the folder and `PLANDERA_KEYCHAIN=none` leaves the keychain alone.
