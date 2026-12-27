package app.cronograma.mobile

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.core.app.NotificationManagerCompat
import kotlinx.coroutines.launch
import org.json.JSONObject

/**
 * Alarms, notification buttons, and the moments Android forgets alarms: a restart,
 * an update or a change of clock. Each comes down to running the engine again.
 */
class AlertReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val app = context.applicationContext
        val pending = goAsync()
        AppScope.launch {
            try {
                if (intent.action != PRESS) {
                    Day.run(app)
                } else if (intent.getStringExtra("action") == UNDO) {
                    NotificationManagerCompat.from(app).cancel(Alerts.ANSWERED)
                    Day.undoNow(app)
                } else {
                    Day.change.value = null
                    Day.run(app, intent.getStringExtra("action"), JSONObject(intent.getStringExtra("args") ?: "{}"))
                    Alerts.answered(app, Day.change.value)
                }
            } catch (error: Exception) {
                Log.e("CronoProof", "alert ${intent.action} failed", error)
            } finally {
                pending.finish()
            }
        }
    }

    companion object {
        const val WAKE = "app.cronograma.mobile.WAKE"
        const val PRESS = "app.cronograma.mobile.PRESS"
        const val UNDO = "undo"
    }
}
