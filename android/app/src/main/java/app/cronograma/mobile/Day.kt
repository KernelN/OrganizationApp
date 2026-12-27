package app.cronograma.mobile

import android.content.Context
import android.os.SystemClock
import android.util.Log
import androidx.glance.appwidget.updateAll
import com.dokar.quickjs.QuickJs
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant

/** Runs the shared engine over the phone's database and refreshes what shows it. */
object Day {
    private const val TAG = "CronoProof"
    private val COLLECTIONS = listOf("tasks", "tags", "dependencies", "work_sessions", "day_events", "meal_slots", "occurrences")
    private val lock = Mutex()

    /** @param action null to only replan, or "done" */
    suspend fun run(context: Context, action: String? = null) = lock.withLock {
        withContext(Dispatchers.IO) {
            val started = SystemClock.elapsedRealtime()
            val store = Store.get(context)
            val records = JSONObject()
            for (name in COLLECTIONS) records.put(name, JSONArray(store.records().all(name).map { it.json() }))
            val input = JSONObject()
                .put("records", records)
                .put("settings", store.records().get("settings", "user_settings")?.json() ?: return@withContext)
                .put("action", action ?: JSONObject.NULL)
                .put("now", Instant.now().toString())
            val read = SystemClock.elapsedRealtime()

            val script = context.assets.open("engine.js").bufferedReader().use { it.readText() }
            val output = QuickJs.create(Dispatchers.Default).use { js ->
                js.evaluate<Any?>(script + "\n;undefined")
                JSONObject(js.evaluate<String>("cronograma.run(${JSONObject.quote(input.toString())})"))
            }
            val computed = SystemClock.elapsedRealtime()

            val changes = JSONArray()
            val ops = output.getJSONArray("ops")
            for (i in 0 until ops.length()) {
                val op = ops.getJSONObject(i)
                changes.put(JSONObject().put("collection", op.getString("collection")).put("id", op.getString("id")).put("data", op.getJSONObject("after")))
            }
            val summary = JSONObject().put("current", output.opt("current")).put("next", output.opt("next"))
            changes.put(JSONObject().put("collection", "widget").put("id", "summary").put("data", summary))
            store.write(changes)
            NowWidget().updateAll(context)

            Log.i(TAG, "action=$action changes=${ops.length()} read=${read - started}ms engine=${computed - read}ms " +
                "save+widget=${SystemClock.elapsedRealtime() - computed}ms total=${SystemClock.elapsedRealtime() - started}ms " +
                "utcOffset=${output.getInt("utcOffsetMinutes")}")
        }
    }
}
