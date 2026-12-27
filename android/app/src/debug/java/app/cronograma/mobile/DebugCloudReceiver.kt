package app.cronograma.mobile

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Uses a test server and account, so sync can be tried without real data. */
class DebugCloudReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val url = intent.getStringExtra("url") ?: return
        Cloud.useForTest(context, url, intent.getStringExtra("key").orEmpty(), intent.getStringExtra("user").orEmpty())
    }
}
