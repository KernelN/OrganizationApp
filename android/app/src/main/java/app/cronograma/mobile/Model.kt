package app.cronograma.mobile

import androidx.compose.ui.graphics.Color
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/** What the engine's `view` says, read for the screens. */

data class Item(
    val title: String, val icon: String, val kind: String, val color: String,
    val start: String, val end: String,
    val taskId: String, val itemKey: String, val sessionId: String, val eventId: String,
    val locked: Boolean, val current: Boolean
) {
    val label get() = if (icon.isEmpty()) title else "$icon $title"
    val isTask get() = kind.isEmpty()
    /** Time set aside that has not begun, so it can still be cancelled. */
    val isBooking get() = kind == "exception" && eventId.isNotEmpty() && Instant.parse(start).isAfter(Instant.now())

    /** What an action needs to know which block was meant. */
    fun args(): JSONObject = JSONObject().put("task_id", taskId).put("item_key", itemKey).put("start", start).put("end", end)
        .put("session_id", sessionId).put("event_id", eventId)
}

data class Question(val sessionId: String, val title: String, val until: String)
data class Morning(val first: Item, val fullness: String, val minutes: Int, val fixed: List<Item>, val meals: List<Item>)
data class Late(val taskId: String, val title: String, val recurring: Boolean)
data class Meal(val id: String, val name: String, val icon: String, val minutes: Int, val suggested: Boolean)
data class Task(
    val id: String, val title: String, val color: String, val minutes: Int, val priority: Int,
    val deadline: String, val tagIds: List<String>, val recurring: Boolean, val locked: Boolean,
    /** On hold with a paused tag, or waiting for the task named here, which is */
    val paused: Boolean, val waitingId: String, val waitingFor: String
) {
    val held get() = paused || waitingId.isNotEmpty()
}
data class Tag(val id: String, val name: String, val color: String, val paused: Boolean = false)

data class ModeInfo(val id: String, val name: String, val icon: String, val color: String, val builtin: Boolean)

data class TodayMode(
    val modeId: String = "normal",
    val name: String = "Normal",
    val icon: String = "☀️",
    val color: String = "#6366F1",
    val label: String = "Normal",
    val source: String = "default",
    val untilDate: String = "",
    val isPaused: Boolean = false
)

data class DaySlot(
    val date: LocalDate,
    val items: List<Item>,
    val isPaused: Boolean = false,
    val modeId: String = "normal",
    val modeIcon: String = "",
    val modeLabel: String = ""
)

data class MonthItem(
    val taskId: String,
    val title: String,
    val color: String,
    val start: String,
    val end: String,
    val locked: Boolean
)

data class MonthTagGroup(
    val tagId: String,
    val name: String,
    val color: String,
    val items: List<MonthItem>
)

data class MonthDay(
    val date: LocalDate,
    val modeId: String = "normal",
    val modeName: String = "Normal",
    val modeIcon: String = "",
    val modeColor: String = "#6366F1",
    val modeLabel: String = "",
    val isPaused: Boolean = false,
    val tagGroups: List<MonthTagGroup> = emptyList(),
    val looseItems: List<MonthItem> = emptyList()
) {
    /** Flat list of display chips (tag-colored tasks + loose/fixed tasks) for fit-to-width cells. */
    val allItems: List<MonthItem>
        get() = tagGroups.flatMap { it.items } + looseItems
}

data class RoomOption(val id: String, val title: String, val cost: String, val recommended: Boolean, val action: JSONObject)
data class RoomItem(val key: String, val taskId: String, val title: String, val minutes: Int, val kind: String, val occurrenceId: String, val cost: String)
data class RoomPlan(
    val fits: Boolean, val minutes: Int, val title: String, val neededMinutes: Int, val summary: String,
    val slot: JSONObject, val options: List<RoomOption>, val customizable: List<RoomItem>
)

fun roomPlanOf(data: JSONObject): RoomPlan = RoomPlan(
    fits = data.getBoolean("fits"),
    minutes = data.getInt("minutes"),
    title = data.getString("title"),
    neededMinutes = data.getInt("needed_minutes"),
    summary = data.getString("summary"),
    slot = data.getJSONObject("slot"),
    options = data.getJSONArray("options").map { o ->
        RoomOption(o.getString("id"), o.getString("title"), o.getString("cost"), o.optBoolean("recommended"), o.getJSONObject("action"))
    },
    customizable = data.getJSONArray("customizable").map { c ->
        RoomItem(c.getString("key"), c.getString("task_id"), c.getString("title"), c.getInt("minutes"), c.getString("kind"), c.optString("occurrence_id"), c.getString("cost"))
    }
)

data class View(
    val current: Item? = null,
    val upcoming: List<Item> = emptyList(),
    val question: Question? = null,
    val morning: Morning? = null,
    /** null on an ordinary day; true once it has been closed */
    val lightClosed: Boolean? = null,
    val late: List<Late> = emptyList(),
    val breakUsed: Int? = null,
    val breakTotal: Int = 0,
    val meals: List<Meal> = emptyList(),
    val days: List<DaySlot> = emptyList(),
    val monthDays: List<MonthDay> = emptyList(),
    val modes: List<ModeInfo> = emptyList(),
    val todayMode: TodayMode = TodayMode(),
    val tasks: List<Task> = emptyList(),
    val tags: List<Tag> = emptyList()
)

private fun <T> JSONArray.map(read: (JSONObject) -> T): List<T> = (0 until length()).map { read(getJSONObject(it)) }

private fun item(o: JSONObject) = Item(
    o.getString("title"), o.getString("icon"), o.getString("kind"), o.getString("color"),
    o.getString("start"), o.getString("end"),
    o.optString("task_id"), o.getString("item_key"), o.getString("session_id"), o.getString("event_id"),
    o.getBoolean("locked"), o.getBoolean("current")
)

private fun monthItem(o: JSONObject) = MonthItem(
    taskId = o.optString("task_id"),
    title = o.optString("title", "Task"),
    color = o.optString("color", "#6366F1"),
    start = o.optString("start"),
    end = o.optString("end"),
    locked = o.optBoolean("locked")
)

fun monthDaysOf(arr: JSONArray?): List<MonthDay> = arr?.map { d ->
    MonthDay(
        date = LocalDate.parse(d.getString("date")),
        modeId = d.optString("mode_id", "normal"),
        modeName = d.optString("mode_name", "Normal"),
        modeIcon = d.optString("mode_icon"),
        modeColor = d.optString("mode_color", "#6366F1"),
        modeLabel = d.optString("mode_label"),
        isPaused = d.optBoolean("is_paused"),
        tagGroups = d.optJSONArray("tag_groups")?.map { g ->
            MonthTagGroup(
                tagId = g.optString("tag_id"),
                name = g.optString("name", "Tag"),
                color = g.optString("color", "#3B82F6"),
                items = g.optJSONArray("items")?.map(::monthItem).orEmpty()
            )
        }.orEmpty(),
        looseItems = d.optJSONArray("loose_items")?.map(::monthItem).orEmpty()
    )
}.orEmpty()

fun viewOf(record: Record?): View {
    val data = record?.json() ?: return View()
    val now = data.getJSONObject("now")
    val tm = data.optJSONObject("today_mode")
    return View(
        current = now.optJSONObject("current")?.let(::item),
        upcoming = now.getJSONArray("upcoming").map(::item),
        question = now.optJSONObject("question")?.let { Question(it.getString("session_id"), it.getString("title"), it.getString("until")) },
        morning = now.optJSONObject("morning")?.let { m ->
            Morning(item(m.getJSONObject("first")), m.getString("fullness"), m.getInt("minutes"), m.getJSONArray("fixed").map(::item), m.getJSONArray("meals").map(::item))
        },
        lightClosed = now.optJSONObject("light")?.getBoolean("closed"),
        late = now.getJSONArray("late").map { Late(it.getString("task_id"), it.getString("title"), it.getBoolean("recurring")) },
        breakUsed = now.optJSONObject("breaks")?.getInt("used"),
        breakTotal = now.optJSONObject("breaks")?.getInt("total") ?: 0,
        meals = data.getJSONArray("meals").map { Meal(it.getString("id"), it.getString("name"), it.getString("icon"), it.getInt("minutes"), it.getBoolean("suggested")) },
        days = data.getJSONArray("days").map { d ->
            DaySlot(
                date = LocalDate.parse(d.getString("date")),
                items = d.getJSONArray("items").map(::item),
                isPaused = d.optBoolean("is_paused"),
                modeId = d.optString("mode_id", "normal"),
                modeIcon = d.optString("mode_icon"),
                modeLabel = d.optString("mode_label")
            )
        },
        monthDays = monthDaysOf(data.optJSONArray("month")),
        modes = data.optJSONArray("modes")?.map { m ->
            ModeInfo(m.getString("id"), m.getString("name"), m.optString("icon"), m.optString("color", "#6366F1"), m.optBoolean("builtin"))
        }.orEmpty(),
        todayMode = if (tm != null) TodayMode(
            modeId = tm.optString("mode_id", "normal"),
            name = tm.optString("name", "Normal"),
            icon = tm.optString("icon", "☀️"),
            color = tm.optString("color", "#6366F1"),
            label = tm.optString("label", "Normal"),
            source = tm.optString("source", "default"),
            untilDate = tm.optString("until_date"),
            isPaused = tm.optBoolean("is_paused")
        ) else TodayMode(),
        tasks = data.getJSONArray("tasks").map { t ->
            val tagIds = t.getJSONArray("tag_ids")
            Task(
                t.getString("id"), t.getString("title"), t.getString("color"), t.getInt("minutes"), t.getInt("priority"),
                t.getString("deadline"), (0 until tagIds.length()).map { tagIds.getString(it) }, t.getBoolean("recurring"), t.getBoolean("locked"),
                t.optBoolean("paused"), t.optString("waiting_id"), t.optString("waiting_for")
            )
        },
        tags = data.getJSONArray("tags").map { Tag(it.getString("id"), it.getString("name"), it.getString("color"), it.optBoolean("paused")) }
    )
}

private val CLOCK = DateTimeFormatter.ofPattern("HH:mm")
private val DAY = DateTimeFormatter.ofPattern("EEE d MMM", Locale.US)

fun local(iso: String) = Instant.parse(iso).atZone(ZoneId.systemDefault())
fun clock(iso: String): String = local(iso).format(CLOCK)
fun dayName(date: LocalDate): String = when (date) {
    LocalDate.now() -> "Today"
    LocalDate.now().plusDays(1) -> "Tomorrow"
    else -> date.format(DAY)
}

fun duration(minutes: Int): String = when {
    minutes < 60 -> "$minutes min"
    minutes % 60 == 0 -> "${minutes / 60} h"
    else -> "${minutes / 60} h ${minutes % 60} min"
}

fun colorOf(hex: String, fallback: Color = Color.Gray): Color =
    if (hex.isEmpty()) fallback else runCatching { Color(android.graphics.Color.parseColor(hex)) }.getOrDefault(fallback)
