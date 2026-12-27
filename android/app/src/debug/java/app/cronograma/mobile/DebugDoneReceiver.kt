package app.cronograma.mobile

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import kotlinx.coroutines.launch

/** The same work as tapping Done on the widget, started from a PC to time it. */
class DebugDoneReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val pending = goAsync()
        ProofScope.launch {
            try {
                Day.run(context.applicationContext, "done")
            } finally {
                pending.finish()
            }
        }
    }
}
