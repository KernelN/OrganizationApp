package app.cronograma.mobile

import android.content.Context
import android.os.SystemClock
import android.util.Log
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant

/** For work that should finish even if the screen that started it closes. */
val AppScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

/** What the last button did: said on screen, with a way back. */
data class Change(val label: String, val moved: List<Pair<String, String?>>, val undo: JSONArray)

/** Runs the shared engine over the phone's database and refreshes what shows it. */
object Day {
    private const val TAG = "CronoProof"
    private val COLLECTIONS = listOf("tasks", "tags", "dependencies", "time_logs", "work_sessions", "day_events", "meal_slots", "occurrences")
    private val lock = Mutex()

    val change = MutableStateFlow<Change?>(null)
    val busy = MutableStateFlow(false)

    /** A button on a screen. A second tap while the first is still being worked out is ignored. */
    fun press(context: Context, action: String, args: JSONObject = JSONObject()) {
        if (!busy.compareAndSet(expect = false, update = true)) return
        AppScope.launch {
            try {
                run(context.applicationContext, action, args)
            } catch (error: Exception) {
                Log.e(TAG, "$action failed", error)
                change.value = Change("That didn't work: ${error.message}", emptyList(), JSONArray())
            } finally {
                busy.value = false
            }
        }
    }

    fun undo(context: Context) {
        AppScope.launch { undoNow(context.applicationContext) }
    }

    /** Evaluates "Help me make room" options via the shared JS engine without mutating storage. */
    suspend fun planRoom(context: Context, minutes: Int, title: String): RoomPlan = withContext(Dispatchers.IO) {
        seed(context)
        val store = Store.get(context)
        val records = JSONObject()
        for (name in COLLECTIONS) records.put(name, JSONArray(store.records().all(name).map { it.json() }))
        val input = JSONObject()
            .put("records", records)
            .put("settings", store.records().get("settings", "user_settings")!!.json())
            .put("minutes", minutes)
            .put("title", title)
            .put("now", Instant.now().toString())
        val raw = withEngine(context) { js -> js.evaluate<String>("cronograma.room(${JSONObject.quote(input.toString())})") }
        roomPlanOf(JSONObject(raw))
    }

    /** Computes any calendar month grid (year, 1-based month) on demand without mutating storage. */
    suspend fun loadMonth(context: Context, year: Int, month: Int, cacheForWidget: Boolean = false): List<MonthDay> = withContext(Dispatchers.IO) {
        seed(context)
        val store = Store.get(context)
        val records = JSONObject()
        for (name in COLLECTIONS) records.put(name, JSONArray(store.records().all(name).map { it.json() }))
        val input = JSONObject()
            .put("records", records)
            .put("settings", store.records().get("settings", "user_settings")!!.json())
            .put("year", year)
            .put("month", month)
            .put("now", Instant.now().toString())
        val raw = withEngine(context) { js -> js.evaluate<String>("cronograma.month(${JSONObject.quote(input.toString())})") }
        val parsed = JSONObject(raw)
        if (cacheForWidget) {
            val key = "month_%04d_%02d".format(year, month)
            store.write(JSONArray().put(record("widget", key, parsed)))
        }
        monthDaysOf(parsed.optJSONArray("days"))
    }

    /** Undoes the last change, whether it was made on a screen or, maybe long ago, on a widget. */
    suspend fun undoNow(context: Context) {
        val inMemory = change.value?.undo?.takeIf { it.length() > 0 }
        change.value = null
        val undone = withContext(Dispatchers.IO) {
            val store = Store.get(context)
            val undo = inMemory ?: store.records().get("widget", "change")?.json()?.getJSONArray("undo") ?: return@withContext false
            store.write(JSONArray().put(record("widget", "change", null)))
            store.write(undo)
            true
        }
        if (undone) run(context, repack = true)
    }

    /**
     * @param action null to only replan
     * @param repack lay the day out afresh instead of keeping blocks where they were
     */
    suspend fun run(context: Context, action: String? = null, args: JSONObject = JSONObject(), repack: Boolean = false) {
        lock.withLock {
            withContext(Dispatchers.IO) {
                seed(context)
                val started = SystemClock.elapsedRealtime()
                val store = Store.get(context)
                val due = Alerts.due(context)
                withEngine(context) { js ->
                    // Redone if sync or a web screen wrote while this was being worked out
                    for (attempt in 1..3) {
                        val seen = store.version
                        val records = JSONObject()
                        for (name in COLLECTIONS) records.put(name, JSONArray(store.records().all(name).map { it.json() }))
                        val previous = if (repack) null else store.records().get("widget", "plan")?.json()?.optJSONArray("blocks")
                        val input = JSONObject()
                            .put("records", records)
                            .put("settings", store.records().get("settings", "user_settings")!!.json())
                            .put("previous", previous ?: JSONArray())
                            .put("action", action?.let { JSONObject().put("name", it).put("args", args) } ?: JSONObject.NULL)
                            .put("fired", due.wake ?: JSONObject.NULL)
                            .put("now", Instant.now().toString())
                        val output = JSONObject(js.evaluate<String>("cronograma.run(${JSONObject.quote(input.toString())})"))

                        val changes = JSONArray()
                        val ops = output.getJSONArray("ops")
                        for (i in 0 until ops.length()) {
                            val op = ops.getJSONObject(i)
                            changes.put(record(op.getString("collection"), op.getString("id"), op.opt("after")))
                        }
                        val view = output.getJSONObject("view")
                        val now = view.getJSONObject("now")
                        val summary = JSONObject()
                            .put("current", now.opt("current") ?: JSONObject.NULL)
                            .put("next", now.getJSONArray("upcoming").opt(0) ?: JSONObject.NULL)
                        changes.put(record("widget", "summary", summary))
                        changes.put(record("widget", "view", view))
                        changes.put(record("widget", "plan", JSONObject().put("blocks", output.getJSONArray("plan"))))
                        if (!store.writeIf(changes, seen)) continue

                        output.optJSONObject("change")?.let { done ->
                            val moved = done.getJSONArray("moved")
                            val undo = done.getJSONArray("undo")
                            change.value = Change(
                                done.getString("label"),
                                (0 until moved.length()).map { i ->
                                    val item = moved.getJSONObject(i)
                                    item.getString("title") to if (item.isNull("to")) null else item.getString("to")
                                },
                                JSONArray((0 until undo.length()).map { i ->
                                    val item = undo.getJSONObject(i)
                                    record(item.getString("collection"), item.getString("id"), item.opt("data"))
                                })
                            )
                            // Widgets offer the same undo, even after the app has been put away
                            store.write(JSONArray().put(record("widget", "change", JSONObject()
                                .put("label", change.value!!.label).put("undo", change.value!!.undo).put("at", System.currentTimeMillis()))))
                        }
                        Alerts.apply(context, output, due, acted = action != null)
                        Log.i(TAG, "action=$action changes=${ops.length()} total=${SystemClock.elapsedRealtime() - started}ms utcOffset=${output.getInt("utcOffsetMinutes")}")
                        break
                    }
                }
                updateWidgets(context)
            }
        }
        // Outside the lock: note what changed, with the time it happened, and send it when possible
        if (Sync.linked(context) && Sync.run(context, "capture") > 0) Sync.soon(context)
    }

    private fun record(collection: String, id: String, data: Any?) =
        JSONObject().put("collection", collection).put("id", id).put("data", data ?: JSONObject.NULL)

    /** A new install starts with the web app's default settings and meals. */
    private suspend fun seed(context: Context) {
        val store = Store.get(context)
        if (store.records().get("settings", "user_settings") != null) return
        val defaults = withEngine(context) { JSONObject(it.evaluate<String>("cronograma.defaults()")) }
        val changes = JSONArray().put(record("settings", "user_settings", defaults.getJSONObject("settings")))
        val meals = defaults.getJSONArray("meals")
        for (i in 0 until meals.length()) {
            val meal = meals.getJSONObject(i)
            changes.put(record("meal_slots", meal.getString("id"), meal))
        }
        store.write(changes)
    }
}
