package app.cronograma.mobile

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant

/** Made-up data for the proofs; real data arrives with sign-in and sync. */
object DemoData {
    fun seedIfEmpty(context: Context) {
        val store = Store.get(context)
        if (store.records().get("settings", "user_settings") != null) return

        val now = Instant.now().toString()
        val changes = JSONArray()
        fun put(collection: String, id: String, data: JSONObject) =
            changes.put(JSONObject().put("collection", collection).put("id", id).put("data", data.put(if (collection == "settings") "key" else "id", id)))

        // Work hours all day, so there is something to show whenever it is tried
        val windows = JSONObject()
        for (day in listOf("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")) {
            windows.put(day, JSONArray().put(JSONObject().put("start", "00:00").put("end", "23:45")))
        }
        put("settings", "user_settings", JSONObject()
            .put("work_windows", windows)
            .put("break_windows", JSONObject())
            .put("scheduling_horizon_days", 7)
            .put("slot_granularity_minutes", 15)
            .put("completed_history_limit", 100)
            .put("break_pool", JSONObject().put("minutes_per_day", 0).put("typical_minutes", 15).put("days", JSONArray())))

        listOf("work" to "#10B981", "home" to "#F59E0B", "study" to "#8B5CF6").forEach { (name, color) ->
            put("tags", name, JSONObject().put("name", name.replaceFirstChar { it.uppercase() }).put("color", color)
                .put("time_window_mode", "none").put("time_windows", JSONObject()).put("archived", false)
                .put("needs_dedicated_timeslot", false).put("created_at", now).put("updated_at", now))
        }
        listOf("Write the report" to 9, "Call the dentist" to 7, "Water the plants" to 5, "Review notes" to 3, "Tidy the desk" to 1)
            .forEachIndexed { i, (title, priority) ->
                put("tasks", "demo$i", JSONObject().put("title", title).put("priority", priority).put("duration_hours", 0.5)
                    .put("status", "active").put("splittable", true).put("tag_ids", JSONArray()).put("color", "#6366F1")
                    .put("created_at", now).put("updated_at", now))
            }
        store.write(changes)
    }
}
