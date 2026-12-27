package app.cronograma.mobile

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import kotlinx.coroutines.launch
import org.json.JSONObject

/**
 * A button pressed from a PC: the widget's Done by default, to time it, or with
 * `--es do <action> --es args <json>` any other, to try alarms without the screen.
 */
class DebugDoneReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val pending = goAsync()
        AppScope.launch {
            try {
                val args = JSONObject(intent.getStringExtra("args") ?: "{}")
                Day.run(context.applicationContext, intent.getStringExtra("do") ?: "done", args)
            } finally {
                pending.finish()
            }
        }
    }
}
