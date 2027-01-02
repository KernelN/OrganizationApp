package app.cronograma.mobile

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate

@Composable
fun NowScreen(view: View, now: Instant, busy: Boolean, onChangeSomething: () -> Unit, onWholeDay: () -> Unit) {
    val context = LocalContext.current
    fun press(action: String, args: JSONObject = JSONObject()) = Day.press(context, action, args)

    var chooser by remember { mutableStateOf("") }
    var justOne by remember { mutableStateOf(false) }
    var modeSheetOpen by remember { mutableStateOf(false) }
    val closed = view.lightClosed == true
    val focus = justOne && view.lightClosed == false
    val todayMode = view.todayMode
    val isPausedToday = todayMode.isPaused
    val isCustomMode = todayMode.modeId != "normal" && !isPausedToday
    val todayIso = LocalDate.now().toString()

    @Composable
    fun Primary(text: String, onClick: () -> Unit) = Button(onClick = onClick, enabled = !busy) { Text(text) }

    @Composable
    fun Secondary(text: String, onClick: () -> Unit) = FilledTonalButton(onClick = onClick, enabled = !busy) { Text(text) }

    @Composable
    fun Heading(text: String) = Text(text, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.SemiBold)

    @Composable
    fun Question(question: Question) = Panel {
        Text("Until ${clock(question.until)} you had", color = Muted)
        Heading(question.title)
        val args = JSONObject().put("session_id", question.sessionId)
        Actions {
            Primary("Done") { press("done", args) }
            Secondary("15 more minutes") { press("moreTime", args) }
            Secondary("Didn't start") { press("didNotStart", args) }
        }
    }

    @Composable
    fun Current(block: Item?) = Panel {
        if (block == null) {
            val next = view.upcoming.firstOrNull()
            Heading(if (next != null) "Free until ${clock(next.start)}" else "Nothing else planned today")
            if (next != null && next.isTask) Actions { Secondary("Start ${next.title} now") { press("startTask", next.args()) } }
            return@Panel
        }
        val end = Instant.parse(block.end)
        val length = (end.epochSecond - Instant.parse(block.start).epochSecond).coerceAtLeast(1)
        val left = ((end.epochSecond - now.epochSecond + 59) / 60).coerceAtLeast(0).toInt()
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            ColorStrip(block.color, 56)
            Column {
                Heading(block.label)
                Text("${duration(left)} left, until ${clock(block.end)}", color = MaterialTheme.colorScheme.primary)
            }
        }
        LinearProgressIndicator(
            progress = { ((now.epochSecond - Instant.parse(block.start).epochSecond).toFloat() / length).coerceIn(0f, 1f) },
            modifier = Modifier.fillMaxWidth()
        )
        val nextTask = view.upcoming.firstOrNull { it.isTask && !it.locked }
        Actions {
            when {
                block.eventId.isNotEmpty() -> {
                    fun adjust(minutes: Int) = press("adjustEvent", JSONObject().put("event_id", block.eventId).put("minutes", minutes))
                    Primary("Finish early") { adjust(0) }
                    Secondary("15 min less") { adjust(-15) }
                    Secondary("15 min more") { adjust(15) }
                }
                !block.isTask -> {
                    if (nextTask != null) Primary("Start ${nextTask.title} now") { press("startTask", nextTask.args()) }
                    Secondary("Skip rest") { press("skipRest") }
                }
                else -> {
                    Primary("Done") { press("done", block.args()) }
                    if (block.sessionId.isNotEmpty()) {
                        Secondary("More time") { press("moreTime", block.args()) }
                        Secondary("Not doing this") { press("notToday", block.args()) }
                    }
                }
            }
        }
    }

    @Composable
    fun MorningPanel(morning: Morning) = Panel {
        fun list(items: List<Item>) = items.joinToString { "${it.label} at ${clock(it.start)}" }
        Text("Today starts with", color = Muted)
        Heading(morning.first.label)
        Text("at ${clock(morning.first.start)}", color = MaterialTheme.colorScheme.primary)
        Text("${morning.fullness}: ${duration(morning.minutes)} planned.", color = Muted)
        if (morning.fixed.isNotEmpty()) Text("Fixed: ${list(morning.fixed)}", color = Muted)
        if (morning.meals.isNotEmpty()) Text("Meals: ${list(morning.meals)}", color = Muted)
        Actions {
            Primary("Looks good") { press("lookGood") }
            Secondary("Make it lighter") { press("makeLighter") }
            Secondary("Change something", onChangeSomething)
        }
    }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text("${dayName(LocalDate.now())}, ${clock(now.toString())}", Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
            if (!focus && !isPausedToday) TextButton(onClick = { press("startFresh") }, enabled = !busy) { Text("Start fresh") }
        }

        // Active mode / Pause today strip
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            if (isPausedToday || isCustomMode) {
                AssistChip(
                    onClick = { modeSheetOpen = true },
                    label = { Text("${todayMode.icon} ${todayMode.label}") }
                )
            }
            if (isPausedToday) {
                FilledTonalButton(onClick = { press("unpauseDay", JSONObject().put("date", todayIso)) }, enabled = !busy) { Text("Resume today") }
            } else {
                OutlinedButton(onClick = { press("pauseDay", JSONObject().put("date", todayIso)) }, enabled = !busy) { Text("⏸ Pause today") }
                if (view.modes.size > 2 || isCustomMode) {
                    TextButton(onClick = { modeSheetOpen = true }, enabled = !busy) { Text(if (isCustomMode) "Switch mode" else "Modes") }
                }
            }
        }

        val question = view.question
        if (question != null) Question(question)

        if (focus) {
            if (question == null) Current(view.current)
            Secondary("Show the whole day again") { justOne = false }
            return@Column
        }

        if (isPausedToday) {
            Panel {
                Text("⏸️ ${todayMode.label}", color = Muted)
                Heading("Today is paused")
                Text("Flexible tasks moved around today and routines are skipped without backlog.", color = Muted)
                Actions {
                    Primary("Resume today") { press("unpauseDay", JSONObject().put("date", todayIso)) }
                }
            }
        } else {
            val morning = view.morning
            if (morning != null) MorningPanel(morning) else Current(view.current)

            for (late in view.late) Panel {
                Text("“${late.title}” is due and doesn't fit in the time left.")
                Actions {
                    if (!late.recurring) Secondary("Do 30 minutes of it") {
                        press("startTask", JSONObject().put("task_id", late.taskId).put("item_key", late.taskId)
                            .put("start", Instant.now().toString()).put("end", Instant.now().plusSeconds(1800).toString()))
                    }
                    Secondary("Move the deadline a day") { press("moveDeadline", JSONObject().put("task_id", late.taskId)) }
                }
            }

            if (closed) Panel {
                Text("That's it for today. The rest is planned for later.")
                Actions { Secondary("Actually, a bit more") { press("changeFullness", JSONObject().put("direction", 1)) } }
            } else if (view.lightClosed == false) Actions {
                Secondary("Just one thing") { justOne = true }
                Secondary("A bit less") { press("changeFullness", JSONObject().put("direction", -1)) }
                Secondary("A bit more") { press("changeFullness", JSONObject().put("direction", 1)) }
                Secondary("That's it for today") { press("closeDay") }
            }

            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                @Composable
                fun DayButton(text: String, onClick: () -> Unit) = FilledTonalButton(
                    onClick = onClick, enabled = !busy, modifier = Modifier.weight(1f).height(64.dp),
                    shape = MaterialTheme.shapes.medium, contentPadding = PaddingValues(4.dp)
                ) { Text(text, textAlign = androidx.compose.ui.text.style.TextAlign.Center) }
                DayButton("🍽️ Eat") { chooser = if (chooser == "eat") "" else "eat" }
                DayButton("☕ Break") { chooser = ""; press("startBreak") }
                DayButton("📌 Came up") { chooser = if (chooser == "busy") "" else "busy" }
            }

            if (chooser == "eat") Panel {
                fun eat(id: String?) {
                    chooser = ""
                    press("startMeal", JSONObject().put("meal_id", id ?: JSONObject.NULL))
                }
                Actions {
                    for (meal in view.meals.sortedByDescending { it.suggested }) {
                        val text = "${meal.icon} ${meal.name}"
                        if (meal.suggested) Primary("$text, ${duration(meal.minutes)}") { eat(meal.id) } else Secondary(text) { eat(meal.id) }
                    }
                    Secondary("Just something") { eat(null) }
                }
            }

            if (chooser == "busy") Panel {
                SomethingCameUpContent(busy) { action, args ->
                    chooser = ""
                    press(action, args)
                }
            }

            if (view.breakUsed != null) Text("Break time used: ${view.breakUsed} of ${view.breakTotal} min", color = Muted, style = MaterialTheme.typography.bodySmall)
        }

        val rest = view.upcoming.take(3)
        if (rest.isNotEmpty()) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Next", Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                TextButton(onClick = onWholeDay) { Text("See the whole day") }
            }
            for (item in rest) BlockRow(item) {
                if (item.isTask && !item.locked) TextButton(onClick = { press("startTask", item.args()) }, enabled = !busy) { Text("Start") }
                if (item.isBooking) TextButton(onClick = { press("cancelEvent", item.args()) }, enabled = !busy) { Text("Cancel") }
            }
        }

        QuickAdd { title, minutes -> press("addTask", JSONObject().put("title", title).put("minutes", minutes)) }
    }

    if (modeSheetOpen) {
        @OptIn(ExperimentalMaterial3Api::class)
        ModalBottomSheet(onDismissRequest = { modeSheetOpen = false }) {
            Column(Modifier.padding(start = 24.dp, end = 24.dp, bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text("Switch mode", style = MaterialTheme.typography.titleLarge)
                Text("Tasks outside the active mode pause cleanly without backlog.", color = Muted)
                Actions {
                    for (m in view.modes) {
                        val active = todayMode.modeId == m.id
                        if (active) {
                            Button(onClick = { modeSheetOpen = false }) { Text("${m.icon} ${m.name}") }
                        } else {
                            FilledTonalButton(enabled = !busy, onClick = {
                                modeSheetOpen = false
                                press("activateMode", JSONObject().put("mode_id", m.id))
                            }) { Text("${m.icon} ${m.name}") }
                        }
                    }
                }
            }
        }
    }
}
