package app.cronograma.mobile

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.SystemClock
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.datastore.preferences.core.intPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.glance.*
import androidx.glance.action.ActionParameters
import androidx.glance.action.actionParametersOf
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetManager
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.lazy.LazyColumn
import androidx.glance.appwidget.lazy.items
import androidx.glance.appwidget.provideContent
import androidx.glance.appwidget.state.updateAppWidgetState
import androidx.glance.appwidget.updateAll
import androidx.glance.layout.*
import androidx.glance.semantics.contentDescription
import androidx.glance.semantics.semantics
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextAlign
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.time.LocalDate
import java.time.YearMonth
import java.time.format.DateTimeFormatter
import java.util.Locale

/** What a widget draws: the engine's view, any cached extra months, and the last undoable change. */
data class Shown(
    val view: View = View(),
    val undoable: String = "",
    val extraMonths: Map<String, List<MonthDay>> = emptyMap()
)

private const val UNDO_FOR_MS = 10 * 60_000L

private fun shownOf(rows: List<Record>): Shown {
    val change = rows.firstOrNull { it.id == "change" }?.json()
    val fresh = change != null && change.getJSONArray("undo").length() > 0 && System.currentTimeMillis() - change.getLong("at") < UNDO_FOR_MS
    val extras = rows.filter { it.id.startsWith("month_") }
        .associate { it.id to monthDaysOf(it.json().optJSONArray("days")) }
    return Shown(viewOf(rows.firstOrNull { it.id == "view" }), if (fresh) change!!.getString("label") else "", extras)
}

/** Keeps a widget drawn from the database for as long as Android keeps it alive. */
private suspend fun GlanceAppWidget.show(context: Context, content: @Composable ColumnScope.(Shown) -> Unit): Nothing {
    val records = Store.get(context).records()
    val first = withContext(Dispatchers.IO) { shownOf(records.all("widget")) }
    val updates = records.observe("widget").map(::shownOf)
    provideContent {
        val shown by updates.collectAsState(first)
        GlanceTheme {
            Column(GlanceModifier.fillMaxSize().background(GlanceTheme.colors.widgetBackground).cornerRadius(20.dp).padding(10.dp)) {
                content(shown)
            }
        }
    }
}

suspend fun updateWidgets(context: Context) {
    NowWidget().updateAll(context)
    DayWidget().updateAll(context)
    TodoWidget().updateAll(context)
    MonthWidget().updateAll(context)
}

private val ACTION = ActionParameters.Key<String>("action")
private val ARGS = ActionParameters.Key<String>("args")

private fun press(action: String, args: JSONObject = JSONObject()) =
    actionRunCallback<PressAction>(actionParametersOf(ACTION to action, ARGS to args.toString()))

/** A button on a widget does its work without opening the app. */
class PressAction : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        val action = parameters[ACTION] ?: return
        if (action == "undo") return Day.undoNow(context)
        val args = parameters[ARGS] ?: "{}"
        // A widget redraws slowly enough to be tapped twice; once is meant
        val now = SystemClock.elapsedRealtime()
        synchronized(recent) {
            if (now - (recent[action + args] ?: -10_000L) < 4_000) return
            recent[action + args] = now
        }
        Day.run(context, action, JSONObject(args))
    }

    private companion object {
        val recent = mutableMapOf<String, Long>()
    }
}

/** The small sheet over the home screen, for what needs typing or choosing. */
private fun sheet(context: Context, kind: String, id: String = "") = actionStartActivity(
    Intent(context, SheetActivity::class.java)
        .setData(Uri.parse("cronograma:sheet/$kind/$id"))
        .putExtra("kind", kind).putExtra("id", id)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
)

private fun openApp(context: Context) =
    actionStartActivity(Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))

@Composable
private fun Words(text: String, size: Int = 14, bold: Boolean = false, quiet: Boolean = false, lines: Int = 1, modifier: GlanceModifier = GlanceModifier) =
    Text(
        text, modifier, maxLines = lines,
        style = TextStyle(
            color = if (quiet) GlanceTheme.colors.onSurfaceVariant else GlanceTheme.colors.onSurface,
            fontSize = size.sp, fontWeight = if (bold) FontWeight.Bold else FontWeight.Normal
        )
    )

/** A compact button. `say` is what a screen reader hears for a symbol. */
@Composable
private fun Chip(text: String, onClick: androidx.glance.action.Action, say: String = text, strong: Boolean = false, modifier: GlanceModifier = GlanceModifier) {
    Box(modifier.padding(2.dp)) {
        Box(
            GlanceModifier.fillMaxWidth().height(36.dp).cornerRadius(18.dp)
                .background(if (strong) GlanceTheme.colors.primary else GlanceTheme.colors.secondaryContainer)
                .padding(horizontal = 4.dp).semantics { contentDescription = say }.clickable(onClick),
            contentAlignment = Alignment.Center
        ) {
            Text(text, maxLines = 1, style = TextStyle(color = if (strong) GlanceTheme.colors.onPrimary else GlanceTheme.colors.onSecondaryContainer, fontSize = 13.sp))
        }
    }
}

@Composable
private fun UndoRow(shown: Shown) {
    if (shown.undoable.isEmpty()) return
    Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Words(shown.undoable, 12, quiet = true, modifier = GlanceModifier.defaultWeight())
        Chip("Undo", press("undo"), modifier = GlanceModifier.width(72.dp))
    }
}

/** A title with a button or two beside it. */
@Composable
private fun Header(title: String, onTitle: androidx.glance.action.Action, add: androidx.glance.action.Action) {
    Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Words(title, 16, bold = true, modifier = GlanceModifier.defaultWeight().padding(start = 4.dp).clickable(onTitle))
        Chip("+", add, say = "Add a task", modifier = GlanceModifier.width(48.dp))
    }
}

/* ── Now ── */

class NowWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact

    override suspend fun provideGlance(context: Context, id: GlanceId) = show(context) { shown ->
        val view = shown.view
        val question = view.question
        val morning = view.morning
        val current = view.current
        val roomy = LocalSize.current.height >= 170.dp && LocalSize.current.width >= 230.dp

        Column(GlanceModifier.defaultWeight().fillMaxWidth().clickable(openApp(context))) {
            val next = view.upcoming.firstOrNull()
            when {
                question != null -> {
                    Words("Until ${clock(question.until)} you had", 12, quiet = true)
                    Words(question.title, 18, bold = true, lines = 2)
                }
                morning != null -> {
                    Words("${morning.fullness}. First:", 12, quiet = true)
                    Words(morning.first.label, 18, bold = true, lines = 2)
                    Words("at ${clock(morning.first.start)}", quiet = true)
                }
                current != null -> {
                    Words(current.label, 18, bold = true, lines = 2)
                    Words("until ${clock(current.end)}")
                    if (next != null) Words("Then ${next.label} at ${clock(next.start)}", 12, quiet = true)
                }
                next != null -> {
                    Words("Free until ${clock(next.start)}", 18, bold = true)
                    Words("Then ${next.label}", 12, quiet = true)
                }
                else -> Words("Nothing else planned today", 16, bold = true, lines = 2)
            }
        }
        UndoRow(shown)

        Row(GlanceModifier.fillMaxWidth()) {
            val share = GlanceModifier.defaultWeight()
            if (question != null) {
                val args = JSONObject().put("session_id", question.sessionId)
                Chip("Done", press("done", args), strong = true, modifier = share)
                Chip("More time", press("moreTime", args), modifier = share)
                if (roomy) Chip("Didn't start", press("didNotStart", args), modifier = share)
            } else {
                if (morning != null) Chip("Looks good", press("lookGood"), strong = true, modifier = share)
                else if (current != null && current.eventId.isNotEmpty()) {
                    Chip("Finish early", press("adjustEvent", JSONObject().put("event_id", current.eventId).put("minutes", 0)), strong = true, modifier = share)
                } else if (current != null && current.isTask) Chip("Done", press("done", current.args()), strong = true, modifier = share)
                Chip("Start fresh", press("startFresh"), modifier = share)
            }
            if (!roomy) Chip("More", openApp(context), modifier = share)
        }
        if (roomy) Row(GlanceModifier.fillMaxWidth()) {
            val share = GlanceModifier.defaultWeight()
            val meal = view.meals.firstOrNull { it.suggested }
            Chip("🍽️ Eat", press("startMeal", JSONObject().put("meal_id", meal?.id ?: JSONObject.NULL)), modifier = share)
            Chip("☕ Break", press("startBreak"), modifier = share)
            Chip("📌 Came up", sheet(context, "cameup"), say = "Something came up", modifier = share)
        }
    }
}

/* ── Day ── */

class DayWidget : GlanceAppWidget() {
    override suspend fun provideGlance(context: Context, id: GlanceId) = show(context) { shown ->
        val items = shown.view.days.firstOrNull { it.date == LocalDate.now() }?.items.orEmpty()
        Header("Today", openApp(context), sheet(context, "add"))
        UndoRow(shown)
        if (items.isEmpty()) Words("Nothing else planned today", quiet = true, modifier = GlanceModifier.padding(4.dp))
        else LazyColumn(GlanceModifier.fillMaxSize()) {
            items(items) { item -> DayRow(context, item) }
        }
    }

    @Composable
    private fun DayRow(context: Context, item: Item) {
        Row(GlanceModifier.fillMaxWidth().padding(vertical = 2.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(GlanceModifier.width(4.dp).height(28.dp).cornerRadius(2.dp).background(colorOf(item.color, androidx.compose.ui.graphics.Color.Gray))) {}
            Words(clock(item.start), 12, quiet = true, modifier = GlanceModifier.width(48.dp).padding(start = 6.dp))
            val tap = if (item.isTask) sheet(context, "task", item.taskId) else openApp(context)
            Words(item.label, quiet = !item.isTask, bold = item.current, lines = 2, modifier = GlanceModifier.defaultWeight().clickable(tap))
            if (item.isTask) {
                Chip("✓", press("done", item.args()), say = "Done with ${item.title}", modifier = GlanceModifier.width(44.dp))
                if (!item.locked) Chip("✕", press("notToday", item.args()), say = "Not today: ${item.title}", modifier = GlanceModifier.width(44.dp))
            }
        }
    }
}

/* ── To-do ── */

/** "today", "inbox" or "tag:<id>", chosen for each widget on its own. */
val TODO_LIST = stringPreferencesKey("list")

fun todoTitle(view: View, list: String) = when {
    list == "today" -> "To do today"
    list == "inbox" -> "Inbox"
    else -> view.tags.firstOrNull { "tag:${it.id}" == list }?.name ?: "To do today"
}

private fun todoTasks(view: View, list: String): List<Task> {
    val today = LocalDate.now()
    val tag = list.removePrefix("tag:").takeIf { id -> view.tags.any { it.id == id } }
    val tasks = when {
        list == "inbox" -> view.tasks.filter { it.minutes == 0 && !it.recurring }
        tag != null -> view.tasks.filter { tag in it.tagIds }
        else -> {
            val planned = view.days.firstOrNull { it.date == today }?.items.orEmpty().filter { it.isTask }.map { it.taskId }.toSet()
            view.tasks.filter { it.id in planned || (it.deadline.isNotEmpty() && !local(it.deadline).toLocalDate().isAfter(today)) }
        }
    }
    return tasks.filterNot { it.held }.sortedWith(compareByDescending<Task> { it.priority }.thenBy { it.deadline.ifEmpty { "9999" } }.thenBy { it.title.lowercase() })
}

class TodoWidget : GlanceAppWidget() {
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val widget = GlanceAppWidgetManager(context).getAppWidgetId(id)
        show(context) { shown ->
            val list = currentState(TODO_LIST) ?: "today"
            val tasks = todoTasks(shown.view, list)
            Header(
                "${todoTitle(shown.view, list)} ▾",
                actionStartActivity(
                    Intent(context, TodoConfigActivity::class.java)
                        .setData(Uri.parse("cronograma:todo/$widget"))
                        .putExtra(android.appwidget.AppWidgetManager.EXTRA_APPWIDGET_ID, widget)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
                ),
                sheet(context, "add", if (list.startsWith("tag:")) list.removePrefix("tag:") else "")
            )
            UndoRow(shown)
            val pausedTag = list.startsWith("tag:") && shown.view.tags.firstOrNull { "tag:${it.id}" == list }?.paused == true
            if (tasks.isEmpty()) Words(if (pausedTag) "This tag is paused" else "Nothing to do here", quiet = true, modifier = GlanceModifier.padding(4.dp))
            else LazyColumn(GlanceModifier.fillMaxSize()) {
                items(tasks) { task -> TodoRow(context, task) }
            }
        }
    }

    @Composable
    private fun TodoRow(context: Context, task: Task) {
        val args = JSONObject().put("id", task.id)
        Row(GlanceModifier.fillMaxWidth().padding(vertical = 2.dp), verticalAlignment = Alignment.CenterVertically) {
            Chip("○", press("completeTask", args), say = "Complete ${task.title}", modifier = GlanceModifier.width(44.dp))
            Words(task.title, lines = 2, modifier = GlanceModifier.defaultWeight().padding(horizontal = 6.dp).clickable(sheet(context, "task", task.id)))
            Chip("✕", press("deleteTask", args), say = "Delete ${task.title}", modifier = GlanceModifier.width(44.dp))
        }
    }
}

class NowWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = NowWidget()
}

class DayWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = DayWidget()
}

class TodoWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = TodoWidget()
}

/* ── Month ── */

private val MONTH_OFFSET = intPreferencesKey("month_offset")
private val MONTH_DELTA = ActionParameters.Key<Int>("delta")
private val WIDGET_MONTH_FMT = DateTimeFormatter.ofPattern("MMMM yyyy", Locale.US)
private val WIDGET_WEEKDAYS = listOf("M", "T", "W", "T", "F", "S", "S")

private fun openDayInApp(context: Context, date: LocalDate) = actionStartActivity(
    Intent(context, MainActivity::class.java)
        .setData(Uri.parse("cronograma:day/$date"))
        .putExtra("open_date", date.toString())
        .putExtra("open_mode", "day")
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
)

/** Steps a MonthWidget instance forward/back by months and computes future months on demand. */
class MonthNavAction : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        val delta = parameters[MONTH_DELTA] ?: 0
        var nextOffset = 0
        updateAppWidgetState(context, glanceId) { prefs ->
            val current = prefs[MONTH_OFFSET] ?: 0
            nextOffset = if (delta == 0) 0 else (current + delta).coerceIn(-12, 24)
            prefs[MONTH_OFFSET] = nextOffset
        }
        val ym = YearMonth.now().plusMonths(nextOffset.toLong())
        if (nextOffset != 0) {
            runCatching { Day.loadMonth(context.applicationContext, ym.year, ym.monthValue, cacheForWidget = true) }
        }
        MonthWidget().update(context, glanceId)
    }
}

private fun widgetGridDates(ym: YearMonth): List<LocalDate> {
    val first = ym.atDay(1)
    val startOffset = first.dayOfWeek.value - 1
    val totalWeeks = (startOffset + ym.lengthOfMonth() + 6) / 7
    val start = first.minusDays(startOffset.toLong())
    return (0 until totalWeeks * 7).map { start.plusDays(it.toLong()) }
}

class MonthWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact

    override suspend fun provideGlance(context: Context, id: GlanceId) = show(context) { shown ->
        val offset = currentState(MONTH_OFFSET) ?: 0
        val today = LocalDate.now()
        val ym = YearMonth.from(today).plusMonths(offset.toLong())
        val extraKey = "month_%04d_%02d".format(ym.year, ym.monthValue)
        val byDate = (shown.extraMonths[extraKey] ?: shown.view.monthDays).associateBy { it.date }
        val weeks = widgetGridDates(ym).chunked(7)

        // Header: Month title, prev/next arrows, quick add
        Row(GlanceModifier.fillMaxWidth().padding(bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Words(
                ym.format(WIDGET_MONTH_FMT), 14, bold = true,
                modifier = GlanceModifier.defaultWeight().padding(start = 4.dp)
                    .clickable(actionRunCallback<MonthNavAction>(actionParametersOf(MONTH_DELTA to 0)))
            )
            Chip("◀", actionRunCallback<MonthNavAction>(actionParametersOf(MONTH_DELTA to -1)), say = "Previous month", modifier = GlanceModifier.width(36.dp))
            Chip("▶", actionRunCallback<MonthNavAction>(actionParametersOf(MONTH_DELTA to 1)), say = "Next month", modifier = GlanceModifier.width(36.dp))
            Chip("+", sheet(context, "add"), say = "Add a task", modifier = GlanceModifier.width(36.dp))
        }

        // Mon..Sun header
        Row(GlanceModifier.fillMaxWidth().padding(bottom = 2.dp)) {
            for (dayLabel in WIDGET_WEEKDAYS) {
                Text(
                    dayLabel,
                    GlanceModifier.defaultWeight(),
                    maxLines = 1,
                    style = TextStyle(
                        color = GlanceTheme.colors.onSurfaceVariant,
                        fontSize = 10.sp,
                        fontWeight = FontWeight.Bold,
                        textAlign = TextAlign.Center
                    )
                )
            }
        }

        // Vertically scrollable week rows: each week expands to show wrappable task names cleanly
        LazyColumn(GlanceModifier.fillMaxSize()) {
            items(weeks, itemId = { week -> week.first().toEpochDay() }) { week ->
                Row(GlanceModifier.fillMaxWidth().padding(vertical = 1.dp)) {
                    for (date in week) {
                        val info = byDate[date] ?: MonthDay(date = date)
                        val isToday = date == today
                        val inMonth = date.month == ym.month
                        val cellBg = when {
                            info.isPaused -> androidx.compose.ui.graphics.Color(0xFF232634)
                            info.modeId != "normal" -> colorOf(info.modeColor, androidx.compose.ui.graphics.Color(0xFFF59E0B)).copy(alpha = 0.16f)
                            isToday -> androidx.compose.ui.graphics.Color(0xFF2C2F54)
                            else -> androidx.compose.ui.graphics.Color(0xFF171820)
                        }

                        Column(
                            GlanceModifier.defaultWeight()
                                .padding(1.dp)
                                .cornerRadius(6.dp)
                                .background(cellBg)
                                .clickable(openDayInApp(context, date))
                                .padding(horizontal = 2.dp, vertical = 2.dp)
                        ) {
                            Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                                Text(
                                    date.dayOfMonth.toString(),
                                    maxLines = 1,
                                    style = TextStyle(
                                        color = ColorProvider(
                                            when {
                                                isToday -> androidx.compose.ui.graphics.Color(0xFF818CF8)
                                                inMonth -> androidx.compose.ui.graphics.Color(0xFFE4E5F0)
                                                else -> androidx.compose.ui.graphics.Color(0xFF6B7085)
                                            }
                                        ),
                                        fontSize = 10.sp,
                                        fontWeight = if (isToday) FontWeight.Bold else FontWeight.Medium
                                    )
                                )
                                if (info.modeId != "normal") {
                                    Text(
                                        info.modeIcon.ifEmpty { "⏸" },
                                        GlanceModifier.padding(start = 1.dp),
                                        maxLines = 1,
                                        style = TextStyle(color = GlanceTheme.colors.onSurfaceVariant, fontSize = 8.sp)
                                    )
                                }
                            }

                            val items = info.allItems
                            if (info.isPaused && items.isEmpty()) {
                                Box(
                                    GlanceModifier.fillMaxWidth().padding(top = 1.dp)
                                        .cornerRadius(3.dp)
                                        .background(androidx.compose.ui.graphics.Color(0xFF2E3142))
                                        .padding(horizontal = 2.dp, vertical = 1.dp)
                                ) {
                                    Text(
                                        info.modeLabel.ifEmpty { "Off" },
                                        maxLines = 2,
                                        style = TextStyle(color = GlanceTheme.colors.onSurfaceVariant, fontSize = 8.sp)
                                    )
                                }
                            } else {
                                for (it in items.take(6)) {
                                    val c = colorOf(it.color, androidx.compose.ui.graphics.Color(0xFF6366F1))
                                    Box(
                                        GlanceModifier.fillMaxWidth().padding(top = 1.dp)
                                            .cornerRadius(3.dp)
                                            .background(c.copy(alpha = 0.28f))
                                            .padding(horizontal = 2.dp, vertical = 1.dp)
                                    ) {
                                        Text(
                                            it.title,
                                            maxLines = 3,
                                            style = TextStyle(
                                                color = ColorProvider(androidx.compose.ui.graphics.Color(0xFFF1F2F8)),
                                                fontSize = 8.sp
                                            )
                                        )
                                    }
                                }
                                if (items.size > 6) {
                                    Text(
                                        "+${items.size - 6}",
                                        maxLines = 1,
                                        style = TextStyle(color = GlanceTheme.colors.onSurfaceVariant, fontSize = 8.sp)
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

class MonthWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = MonthWidget()
}
