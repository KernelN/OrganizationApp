package app.cronograma.mobile

import android.app.Application
import android.content.Context
import android.util.Log
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Instant sync: when something changes on another device, the server pings this
 * phone through Firebase and it syncs at once. Without google-services.json the
 * app is built without it and syncs every 15 minutes.
 */
object Push {
    private val configured = BuildConfig.FIREBASE_APP_ID.isNotEmpty()

    fun init(context: Context) {
        if (!configured || FirebaseApp.getApps(context).isNotEmpty()) return
        FirebaseApp.initializeApp(
            context,
            FirebaseOptions.Builder()
                .setApplicationId(BuildConfig.FIREBASE_APP_ID)
                .setApiKey(BuildConfig.FIREBASE_API_KEY)
                .setProjectId(BuildConfig.FIREBASE_PROJECT_ID)
                .setGcmSenderId(BuildConfig.FIREBASE_SENDER_ID)
                .build()
        )
    }

    /** Tells the signed-in account how to reach this phone. Safe to repeat. */
    fun register(context: Context) {
        if (!configured || Cloud.userId(context) == null) return
        FirebaseMessaging.getInstance().token
            .addOnSuccessListener { token ->
                AppScope.launch {
                    runCatching { Cloud.addDevice(context.applicationContext, token) }
                        .onSuccess { Log.i("CronoProof", "push registered") }
                        .onFailure { Log.w("CronoProof", "push not registered: ${it.message}") }
                }
            }
            .addOnFailureListener { Log.w("CronoProof", "no push token: ${it.message}") }
    }

    /** Before signing out, so the account stops pinging this phone. Gives up quietly offline. */
    suspend fun unregister(context: Context) {
        if (!configured) return
        runCatching {
            withTimeoutOrNull(5_000) { FirebaseMessaging.getInstance().token.await() }
                ?.let { Cloud.removeDevice(context, it) }
        }
    }
}

class CronogramaApp : Application() {
    override fun onCreate() {
        super.onCreate()
        Push.init(this)
    }
}

class PushService : FirebaseMessagingService() {
    override fun onNewToken(token: String) = Push.register(applicationContext)

    /** Android allows a few seconds here; syncing also resets the alarms. */
    override fun onMessageReceived(message: RemoteMessage) {
        Log.i("CronoProof", "push received, priority ${message.priority}")
        runBlocking { withTimeoutOrNull(15_000) { Sync.now(applicationContext) } } ?: Sync.soon(applicationContext)
    }
}
