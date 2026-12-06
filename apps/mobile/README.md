# Vicoa Mobile

Flutter app (iOS/Android) for running AI coding agents from your phone —
continue a session started on your laptop, get notified when it needs input,
review diffs and reply from anywhere.

See
`AGENTS.md` for the architecture, coding conventions, and page-building
patterns; this file only covers getting a build running.

## Prerequisites

- Flutter, managed via [FVM](https://fvm.app/) — `.fvmrc` pins the exact
  version (`3.47.9`); invoke `flutter` through FVM (`fvm flutter ...`) or
  install that Flutter version directly.
- Xcode (iOS) / Android Studio + an Android SDK (Android).
- CocoaPods for iOS (`cd ios && pod install`).

## Setup

```bash
flutter pub get
cd ios && pod install && cd ..   # iOS only
```

Supabase is configured at build time via `--dart-define` (`SUPABASE_URL`,
`SUPABASE_ANON_KEY`) — there are no defaults in the source, so a bare
`flutter run` fails with "Supabase is not configured". Point these at your own
Supabase project (see `SELF_HOSTING.md`):

```bash
cp env.example.json env.json     # then fill in your URL + anon key
```

Android also needs a Firebase config (push notifications, crash reporting). The
real file is not in the repo: register your Android app in your own Firebase
project, download its `google-services.json` into `android/app/`, and make
`applicationId` in `android/app/build.gradle` match the package name you
registered. `android/app/google-services.json.example` shows the shape. The
file is gitignored.

## Running

`flutter run` can't read dart-defines from a file on its own, so use the wrapper
`run.sh`, which injects `env.json` via `--dart-define-from-file` and passes any
extra arguments straight through:

```bash
./run.sh                   # like `flutter run` (debug, connected device)
./run.sh -d chrome         # extra flags pass through to `flutter run`
./run.sh build apk         # any other flutter subcommand works too
```

For `run`, the wrapper points debug builds at a local dev stack
(`--dart-define=VICOA_API_URL=http://localhost:8000` and
`--dart-define=VICOA_WS_URL=ws://localhost:8080/ws`); use
`DEBUG_BACKEND=prod ./run.sh` to stay on production. Pass your own
`VICOA_API_URL` and `VICOA_WS_URL` to point at another backend, such as a
branch preview. Release builds ignore both and always use production. The
defines are compile-time, so switching backends takes a fresh `./run.sh`, not
a hot restart.

Or invoke Flutter directly with the flag:

```bash
flutter run --dart-define-from-file=env.json
flutter build apk --dart-define-from-file=env.json
flutter build ios --dart-define-from-file=env.json   # then archive via Xcode
```

## Testing

```bash
flutter test
flutter analyze
```

## Structure

- `lib/` — production Dart code: `pages/`, `auth/`, `backend/`, `onboarding/`,
  `profile/`; FlutterFlow-generated scaffolding in `flutter_flow/`; hand-written
  business logic and widgets in `custom_code/`.
- `assets/` — media, declared in `pubspec.yaml`.
- `android/`, `ios/`, `web/` — platform shells.
- `test/` — unit/widget tests, mirroring `lib/`.
