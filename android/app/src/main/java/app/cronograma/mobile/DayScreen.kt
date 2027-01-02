package app.cronograma.mobile

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import org.json.JSONObject
import java.time.LocalDate

/** The Calendar tab: Day timeline and native Month view one tap apart. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DayScreen(
    view: View,
    busy: Boolean,
    initialMode: String = "day",
    jumpDate: String? = null,
    onConsumedJump: () -> Unit = {},
    onEdit: (String) -> Unit
) {
    val context = LocalContext.current
    var mode by remember { mutableStateOf(initialMode) }
    var day by remember { mutableIntStateOf(0) }
    var monthJumpDate by remember { mutableStateOf<LocalDate?>(null) }
    var chosen by remember { mutableStateOf<Item?>(null) }

    // Handle deep-links from Month Widget or "See the whole day"
    LaunchedEffect(jumpDate, view.days) {
        if (!jumpDate.isNullOrEmpty()) {
            val target = runCatching { LocalDate.parse(jumpDate) }.getOrNull()
            if (target != null) {
                val idx = view.days.indexOfFirst { it.date == target }
                if (idx >= 0) {
                    day = idx
                    mode = "day"
                    monthJumpDate = null
                } else {
                    monthJumpDate = target
                    mode = "month"
                }
            }
            onConsumedJump()
        }
    }

    Column(Modifier.fillMaxSize()) {
        // Day | Month switcher bar
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            FilterChip(selected = mode == "day", onClick = { mode = "day" }, label = { Text("Day") })
            FilterChip(selected = mode == "month", onClick = { mode = "month"; monthJumpDate = null }, label = { Text("Month") })
        }

        if (mode == "month") {
            MonthScreen(
                view = view,
                busy = busy,
                initialDate = monthJumpDate,
                onOpenDay = { date ->
                    val idx = view.days.indexOfFirst { it.date == date }
                    if (idx >= 0) {
                        day = idx
                        mode = "day"
                    }
                },
                onEditTask = onEdit
            )
            return@Column
        }

        val slot = view.days.getOrNull(day) ?: return@Column
        val items = slot.items

        Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            view.days.forEachIndexed { index, d ->
                val prefix = if (d.isPaused) "⏸ " else if (d.modeId != "normal" && d.modeIcon.isNotEmpty()) "${d.modeIcon} " else ""
                FilterChip(selected = index == day, onClick = { day = index }, label = { Text("$prefix${dayName(d.date)}") })
            }
        }

        // Inline Pause / Resume toggle for the selected day
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Text(
                when {
                    slot.isPaused -> "⏸ ${slot.modeLabel.ifEmpty { "Paused day" }}"
                    slot.modeId != "normal" -> "${slot.modeIcon} ${slot.modeLabel}"
                    else -> dayName(slot.date)
                },
                color = Muted,
                style = MaterialTheme.typography.bodySmall
            )
            if (slot.isPaused) {
                TextButton(
                    enabled = !busy,
                    onClick = { Day.press(context, "unpauseDay", JSONObject().put("date", slot.date.toString())) }
                ) { Text("▶ Resume day") }
            } else {
                TextButton(
                    enabled = !busy,
                    onClick = { Day.press(context, "pauseDay", JSONObject().put("date", slot.date.toString())) }
                ) { Text("⏸ Pause day") }
            }
        }

        LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            if (items.isEmpty()) item {
                Text(
                    when {
                        slot.isPaused -> "This day is paused. Flexible work moved around it."
                        day == 0 -> "Nothing else planned today."
                        else -> "Nothing planned."
                    },
                    color = Muted
                )
            }
            items(items) { block ->
                BlockRow(block, onClick = { chosen = block }) {
                    Text(if (block.current) "Now" else if (block.locked) "Fixed" else "until ${clock(block.end)}", color = Muted, style = MaterialTheme.typography.labelMedium)
                }
            }
        }
    }

    val block = chosen ?: return
    ModalBottomSheet(onDismissRequest = { chosen = null }) {
        Column(Modifier.padding(start = 24.dp, end = 24.dp, bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(block.label, style = MaterialTheme.typography.titleLarge)
            Text("${clock(block.start)} to ${clock(block.end)}", color = Muted)
            fun press(action: String, args: JSONObject) {
                chosen = null
                Day.press(context, action, args)
            }
            Actions {
                if (block.isTask) {
                    Button(onClick = { press("done", block.args()) }, enabled = !busy) { Text("Done") }
                    if (day == 0 && !block.current && !block.locked) FilledTonalButton(onClick = { press("startTask", block.args()) }, enabled = !busy) { Text("Start now") }
                    if (!block.locked) FilledTonalButton(onClick = { press("notToday", block.args()) }, enabled = !busy) { Text("Not doing this") }
                    FilledTonalButton(onClick = { chosen = null; onEdit(block.taskId) }) { Text("Edit") }
                } else if (block.isBooking) {
                    Button(onClick = { press("cancelEvent", block.args()) }, enabled = !busy) { Text("Cancel booking") }
                } else if (block.eventId.isNotEmpty()) {
                    Button(onClick = { press("adjustEvent", JSONObject().put("event_id", block.eventId).put("minutes", 0)) }, enabled = !busy) { Text("Finish early") }
                } else if (block.kind == "meal" && day == 0) {
                    val meal = view.meals.firstOrNull { it.name == block.title }
                    Button(onClick = { press("startMeal", JSONObject().put("meal_id", meal?.id ?: JSONObject.NULL)) }, enabled = !busy) { Text("Eat now") }
                } else {
                    Text("Reserved time. It moves if something else needs to happen.", color = Muted)
                }
            }
        }
    }
}
