# Cronograma for Android

Native Kotlin for the daily screens, the web app's screens inside it for setup, and the same scheduling engine as the web (run by QuickJS). See `CRONOGRAMA_V2_PLAN.md`, section 5.

## Build

From the repository root, build what the app ships inside it (web screens and `engine.js`) after any change under `src/`:

```
npm run build:android
```

Then, in `android/`, with `JAVA_HOME` set to Android Studio's `jbr` folder and `sdk.dir` in `local.properties`:

```
gradlew.bat installDebug
```

## Proofs (2026-12-27, Pixel 9, Android 17, debug build, 5 small tasks)

| Proof | Result |
|---|---|
| Done with the app's process stopped: save, run the engine, refresh | About 1.9 s from the broadcast; 1.2 s of it in the app (engine 0.9 s on a cold start) |
| The same with the app already running | About 40 ms |
| Tag screen offline inside the app, saving to the phone's database | Works; the native list updates at once. The app has no internet permission |

So QuickJS is good enough and the engine is not ported to Kotlin. Still unmeasured: a real-sized database, and a release build. A debug-only broadcast runs the widget's Done from a PC:

```
adb shell am broadcast -n app.cronograma.mobile/.DebugDoneReceiver
adb logcat -s CronoProof
```

## Proof-only parts, to replace in the next steps
- `DemoData.kt` fills the database with made-up data. Real data arrives with sign-in and sync.
- `MainActivity.kt` is a stand-in for the native screens.
- The package id `app.cronograma.mobile` becomes permanent on the first upload to Google Play.
- The web screens load fonts from Google on the web; inside the app they fall back to the system font.
