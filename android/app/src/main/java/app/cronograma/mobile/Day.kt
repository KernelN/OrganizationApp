package app.cronograma.mobile

import android.content.Context
import android.os.SystemClock
import android.util.Log
import androidx.glance.appwidget.updateAll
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
    suspend fun run(context: Context, action: String? = null) {
        lock.withLock {
            withContext(Dispatchers.IO) {
                seed(context)
                val started = SystemClock.elapsedRealtime()
                val store = Store.get(context)
                withEngine(context) { js ->
                    // Redone if sync or a web screen wrote while this was being worked out
                    for (attempt in 1..3) {
                        val seen = store.version
                        val records = JSONObject()
                        for (name in COLLECTIONS) records.put(name, JSONArray(store.records().all(name).map { it.json() }))
                        val input = JSONObject()
                            .put("records", records)
                            .put("settings", store.records().get("settings", "user_settings")!!.json())
                            .put("action", action ?: JSONObject.NULL)
                            .put("now", Instant.now().toString())
                        val output = JSONObject(js.evaluate<String>("cronograma.run(${JSONObject.quote(input.toString())})"))

                        val changes = JSONArray()
                        val ops = output.getJSONArray("ops")
                        for (i in 0 until ops.length()) {
                            val op = ops.getJSONObject(i)
                            changes.put(JSONObject().put("collection", op.getString("collection")).put("id", op.getString("id")).put("data", op.getJSONObject("after")))
                        }
                        val summary = JSONObject().put("current", output.opt("current")).put("next", output.opt("next"))
                        changes.put(JSONObject().put("collection", "widget").put("id", "summary").put("data", summary))
                        if (!store.writeIf(changes, seen)) continue

                        Log.i(TAG, "action=$action changes=${ops.length()} total=${SystemClock.elapsedRealtime() - started}ms utcOffset=${output.getInt("utcOffsetMinutes")}")
                        break
                    }
                }
                NowWidget().updateAll(context)
            }
        }
        // Outside the lock: note what changed, with the time it happened, and send it when possible
        if (Sync.linked(context) && Sync.run(context, "capture") > 0) Sync.soon(context)
    }

    /** A new install starts with the web app's default settings and meals. */
    private suspend fun seed(context: Context) {
        val store = Store.get(context)
        if (store.records().get("settings", "user_settings") != null) return
        val defaults = withEngine(context) { JSONObject(it.evaluate<String>("cronograma.defaults()")) }
        val changes = JSONArray().put(JSONObject().put("collection", "settings").put("id", "user_settings").put("data", defaults.getJSONObject("settings")))
        val meals = defaults.getJSONArray("meals")
        for (i in 0 until meals.length()) {
            val meal = meals.getJSONObject(i)
            changes.put(JSONObject().put("collection", "meal_slots").put("id", meal.getString("id")).put("data", meal))
        }
        store.write(changes)
    }
}
