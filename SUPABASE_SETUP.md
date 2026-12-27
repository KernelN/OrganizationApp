# Setting up Cloud Sync

One Supabase project serves all your devices. The free plan is enough. It pauses after about a week without use; the app keeps working and says sync is paused until you resume the project.

## 1. Create the project
1. At supabase.com, create an account and a new project. Keep the database password to yourself.
2. Open **SQL Editor**, paste all of `supabase/migrations/001_sync.sql`, and run it once.

## 2. Allow sign-in
1. **Authentication → URL Configuration**: set **Site URL** to the address where you use the app, and add it to **Redirect URLs** (for local use, also `http://localhost:3000/`). The addresses must match exactly, including the trailing slash.
2. **Email link** works as is. Supabase's built-in mail is rate limited and meant for testing, so use the address your Supabase account uses.
3. **Google** (optional): in Google Cloud, create an OAuth client of type *Web application* with the redirect URI shown under **Authentication → Providers → Google**, then paste its ID and secret there.

## 3. Connect the app
In the app, open **Settings → Cloud Sync → Supabase project** and enter the **Project URL** and the **publishable** (or `anon`) key. Never use the secret or `service_role` key; the app refuses it.

To build them in instead, put them in `.env.local` (not committed):

```
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
```

## 4. Move your data
1. On the device with the most up-to-date data, **export a backup** (Settings → Backup).
2. Sign in, then choose **Upload this device's data**.
3. Check the table that appears: both columns should match, including dependencies and locked times.
4. On every other device, export a backup, sign in and choose **Use only the cloud copy**. Choose **Combine both** only if that device has things the first one lacks.

Connecting switches the old Vercel sync off on that device and leaves the Redis copy as it was. Keep it for at least two weeks.

Restoring a backup disconnects Cloud Sync on that device, so you can choose again how to combine it with the cloud.

## Instant alerts on the phone (optional)

Without this, the phone learns of changes made elsewhere at its next sync, within 15 minutes.

**Firebase** (free), at https://console.firebase.google.com

1. Create a project. Google Analytics is not needed.
2. Add an Android app with the package name `app.cronograma.mobile`. Download `google-services.json` and put it in `android/app/`. Skip the other setup steps it suggests.
3. In Project settings, under Service accounts, choose **Generate new private key**. This file is a password: keep it out of the project folder.

**Supabase**, in your project's dashboard

4. SQL editor: run `supabase/migrations/002_devices.sql`.
5. Edge Functions, **Deploy a new function**, **Via Editor**. Name it `notify`, replace the sample with `supabase/functions/notify/index.js`, and deploy. Then in the function's **Settings**, turn **Verify JWT with legacy secret** off: it rejects sign-ins made with the project's newer signing keys. The function itself refuses callers who aren't signed in.
6. Edge Functions, Secrets: add `FIREBASE_SERVICE_ACCOUNT` with the whole contents of the file from step 3. Then delete that file.

Rebuild and install the Android app, and open it once while signed in.
