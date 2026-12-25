# FieldSync

[Türkçe anlatım](docs/nasil-calisir.md)

A React Native app for maintenance crews who lose signal. Take a task, update it, write notes and add photos offline. Everything reaches the server later, exactly once.

![Two phones side by side: one works offline, both edit the same note, both versions are kept](docs/demo.gif)

**1,000 random fault scenarios, 39,838 saved operations, 3,241 simulated app crashes: nothing lost, nothing applied twice.**

The demo was recorded in the browser build of the app.

## How it is tested

Each scenario runs three phones (two people, one of them on two devices) against the real API and a real PostgreSQL. While they work, the harness injects faults:

| Fault | Times in 1,000 scenarios |
|---|---:|
| Request never arrives | 5,907 |
| Server applies it, but the answer is lost | 4,639 |
| Same request delivered twice | 4,055 |
| Request arrives late and out of order | 3,371 |
| Access token rejected | 2,136 |
| App dies before or after any SQL statement, `COMMIT` included | 3,241 |

When the network returns, the harness checks that:

1. every saved operation is on the server once, with its note text and photo bytes intact;
2. every conflict (6,247) and refusal (7,823) is shown to its author;
3. every phone holds the same data as the server;
4. no note was overwritten by someone who had not seen it.

`npm run test:mutations` then tests the tests. It plants seven realistic bugs, such as skipping the duplicate check, and fails unless every one is caught. A separate test kills a writing process with `SIGKILL` and checks that every confirmed write is on disk.

These tests run the shared sync code on Node's SQLite, not on a phone. They do not cover power loss or bugs in the phone's own SQLite build.

## How it works

```mermaid
flowchart LR
  UI[Screen] -->|one transaction| DB[(Encrypted SQLite<br/>tasks + outbox + photos)]
  DB --> Engine[Sync engine]
  Engine -->|1. photo bytes| API[Fastify API]
  Engine -->|2. operations, in order| API
  API -->|3. changes since cursor| Engine
  API --> PG[(PostgreSQL)]
```

- **Outbox.** An action is saved as an operation, not as a changed row. The screen shows confirmed data with unsent operations replayed on top, so there is nothing to roll back when the server disagrees.
- **Exactly once.** Each operation has an id made on the phone. The server stores the id and the result in the same transaction as the change, and answers a repeat with the stored result.
- **No skipped changes.** Phones ask for changes after a cursor. With a normal database sequence, a slow transaction can commit a lower number after the phone has moved on. Here the counter is a locked row per site, so numbers appear in commit order. The cost is that writes within one site run one at a time.
- **Conflicts.** The first person to claim a task gets it. Notes carry the version the author saw; if it changed, both texts are kept and the author chooses.
- **Lost token refresh.** If the answer to a refresh is lost, the phone still holds the old token. The server accepts it until a replacement has been used, so bad signal does not sign people out. See the [threat model](docs/threat-model.md).

| Folder | Contents |
|---|---|
| `packages/sync-core` | Offline store and sync engine, no React or Expo code |
| `apps/server` | API, database schema, all tests |
| `apps/mobile` | Expo app |

## Run it

You need Node 22 and Docker.

```bash
npm ci
docker compose up -d --wait
export JWT_SECRET=$(openssl rand -hex 32)
DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres SEED_DEMO=true npm run server
```

In a second terminal, start the app on an Android emulator. Encryption needs a native build, so Expo Go will not work.

```bash
cd apps/mobile
EXPO_PUBLIC_API_URL=http://10.0.2.2:3000 npx expo run:android
```

Sign in as `ada` or `deniz` with the password `demo1234`.

To run the tests:

```bash
docker compose exec db createdb -U postgres fieldsync_test
npm test
npm run test:chaos       # SCENARIOS=1000 SEED=1 by default
npm run test:mutations
```

The **Android APK** workflow builds an installable file. Give it the HTTPS address of your server.

## Not done yet

- Sync runs only while the app is open.
- If Android closes the app while the camera is open, that photo is not recovered.
- Photos can be added and counted, but not viewed.
- Tasks come from the database; there is no screen for creating them.
