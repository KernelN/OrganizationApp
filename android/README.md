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
| Tag screen offline inside the app, saving to the phone's database | Works; the native list updates at once. Its requests to outside addresses are refused |

So QuickJS is good enough and the engine is not ported to Kotlin. Still unmeasured: a real-sized database, and a release build. A debug-only broadcast runs the widget's Done from a PC:

```
adb shell am broadcast -n app.cronograma.mobile/.DebugDoneReceiver
adb logcat -s CronoProof
```

## Sign-in and sync

The build reads `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` from the repository's `.env.local`, the same file the web app uses. In Supabase, under **Authentication → URL Configuration → Redirect URLs**, add:

```
app.cronograma.mobile://auth
```

Email links work with only that. The Google button appears once the Google provider is switched on in Supabase (**Authentication → Sign In / Providers**), which needs an OAuth client from Google Cloud and is needed for the web app too.

- The sync rules are the web's (`src/data/cloud-sync.js`), run by QuickJS over the phone's database (`src/android/phone-sync.js`). Kotlin only signs in and makes the two network calls.
- It syncs when the app opens, soon after a change made on the phone (waiting for a connection if needed), and every 15 minutes, which is the shortest Android allows. Changes from other devices do not arrive instantly while the app is closed; that needs push messages.
- Sign-in tokens are in the app's private storage, which backups leave out.

To try sync without a real account, run a stand-in server on the PC, forward its port with `adb reverse`, and point a debug build at it:

```
adb shell am broadcast -n app.cronograma.mobile/.DebugCloudReceiver --es url http://127.0.0.1:54321 --es key test --es user <uuid>
```

`adb shell pm clear app.cronograma.mobile` removes the test setting and data.

## Screens

Now, Day, Tasks and More are native (`*Screen.kt`, `TaskSheet.kt`). They only show what the engine's `view` says (`src/android/engine-entry.js`, read by `Model.kt`) and send a button's name back with `Day.press`. What a button does is decided in JavaScript, mostly by the web's own `live-actions.js`, and checked by `test/phone-engine-test.js`.

Tags, the full task editor, history and settings are the web's own screens in a WebView (`WebScreenActivity.kt`), opened from More. Files leave through Android's share sheet (`src/utils/save-file.js`) and come back through its file picker. Restoring a backup signs the phone out, so the account isn't merged over it.

## Alerts

`engine-entry.js` returns `alerts`: the next moment to wake, what to say if an alarm is due, and the running countdown. `Alerts.kt` sets one alarm at a time and shows the notifications; `AlertReceiver.kt` handles the alarm, the notification buttons and restarts. Which kinds are on is stored on the phone only.

Without touching the screen: `adb shell "am broadcast -n <package>/app.cronograma.mobile.DebugDoneReceiver --es do cameUp --es args '{\"minutes\":1}'"` starts a one-minute timer (debug builds).

## Instant sync

After the web app saves changes it calls the `notify` Edge Function (`supabase/functions/notify`), which pings the account's phones through Firebase; `Push.kt` then syncs. It needs `app/google-services.json` (not in git) and the steps at the end of `SUPABASE_SETUP.md`. Without them the app builds and syncs every 15 minutes.

## Widgets

Now, Day and To-do are in `Widgets.kt`, drawn from the same `view` as the screens. Buttons run the engine without opening the app; typing and choosing happen in `SheetActivity`, a sheet over the home screen. `TodoConfigActivity` picks each To-do widget's list.

To try them without using a home screen (debug builds): `adb shell am start -n <package>/app.cronograma.mobile.DebugWidgetHost --es show now,day` (or `todo`), and allow it on the phone the first time.

## Testing without touching real data

`gradlew.bat installDebug -Puitest` installs a second copy (`app.cronograma.mobile.uitest`) with its own empty database, beside the signed-in one. Uninstall it afterwards.

## Still to do
- `USE_EXACT_ALARM` needs a declaration in Play Console (allowed for calendar and timer apps).
- The package id `app.cronograma.mobile` becomes permanent on the first upload to Google Play.
- The web screens load fonts from Google on the web; inside the app they fall back to the system font.
