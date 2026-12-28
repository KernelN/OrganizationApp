package app.cronograma.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

val Muted @Composable get() = MaterialTheme.colorScheme.onSurfaceVariant

/** The web app's raised card. */
@Composable
fun Panel(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    Surface(modifier.fillMaxWidth(), shape = RoundedCornerShape(12.dp), color = MaterialTheme.colorScheme.surfaceContainer) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp), content = content)
    }
}

/** Buttons that wrap onto more lines on a narrow phone. */
@Composable
fun Actions(content: @Composable FlowRowScope.() -> Unit) {
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), content = content)
}

@Composable
fun ColorStrip(color: String, height: Int = 32) {
    Box(Modifier.width(4.dp).height(height.dp).clip(RoundedCornerShape(2.dp)).background(colorOf(color, MaterialTheme.colorScheme.outlineVariant)))
}

/** One line of a timeline or list: colour, time, name. */
@Composable
fun BlockRow(item: Item, onClick: (() -> Unit)? = null, trailing: @Composable () -> Unit = {}) {
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp))
            .background(if (item.isTask) MaterialTheme.colorScheme.surfaceContainer else MaterialTheme.colorScheme.surfaceContainerLow)
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
            .heightIn(min = 52.dp).padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        ColorStrip(item.color)
        Text(clock(item.start), color = Muted, style = MaterialTheme.typography.labelLarge)
        Text(item.label, Modifier.weight(1f), maxLines = 2, overflow = TextOverflow.Ellipsis, color = if (item.isTask) MaterialTheme.colorScheme.onSurface else Muted)
        trailing()
    }
}

/** A title is enough: with no length it waits in the Inbox. */
@Composable
fun QuickAdd(onAdd: (title: String, minutes: Int) -> Unit) {
    var title by remember { mutableStateOf("") }
    var minutes by remember { mutableIntStateOf(0) }
    fun add() {
        if (title.isBlank()) return
        onAdd(title.trim(), minutes)
        title = ""
        minutes = 0
    }
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        OutlinedTextField(
            value = title, onValueChange = { title = it }, modifier = Modifier.fillMaxWidth(), singleLine = true,
            placeholder = { Text("What needs doing?") },
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { add() }),
            trailingIcon = { TextButton(onClick = ::add, enabled = title.isNotBlank()) { Text("Add") } }
        )
        if (title.isNotBlank()) {
            Actions {
                for (option in listOf(15, 30, 60)) {
                    FilterChip(selected = minutes == option, onClick = { minutes = if (minutes == option) 0 else option }, label = { Text(duration(option)) })
                }
            }
            if (minutes == 0) Text("No length: it waits in the Inbox.", color = Muted, style = MaterialTheme.typography.bodySmall)
        }
    }
}

/** "Something came up": either happening now (default) or "Help me make room". */
@Composable
fun SomethingCameUpContent(busy: Boolean = false, onAction: (action: String, args: JSONObject) -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var mode by remember { mutableStateOf("now") }
    var title by remember { mutableStateOf("") }
    var checking by remember { mutableStateOf(false) }
    var plan by remember { mutableStateOf<RoomPlan?>(null) }
    var customizing by remember { mutableStateOf(false) }
    var selected by remember { mutableStateOf<Set<String>>(emptySet()) }

    Actions {
        FilterChip(selected = mode == "now", onClick = { mode = "now"; plan = null }, label = { Text("It's happening now") })
        FilterChip(selected = mode == "room", onClick = { mode = "room"; plan = null }, label = { Text("Help me make room") })
    }

    OutlinedTextField(
        value = title, onValueChange = { title = it }, modifier = Modifier.fillMaxWidth(), singleLine = true,
        label = { Text("What is it? (optional)") },
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences)
    )

    // The title as typed now, even if it was written after the suggestions came up
    fun apply(choice: JSONObject) {
        val typed = title.trim()
        onAction("makeRoom", if (typed.isEmpty()) choice else JSONObject(choice.toString()).put("title", typed))
    }

    if (mode == "now") {
        Text("About how long?")
        Actions {
            for (minutes in listOf(30, 60, 120, 180)) FilledTonalButton(
                enabled = !busy,
                onClick = { onAction("cameUp", JSONObject().put("minutes", minutes).put("title", title.trim())) }
            ) { Text(duration(minutes)) }
        }
        return
    }

    Text("How much time do you want today?")
    Actions {
        for (minutes in listOf(30, 60, 120, 180)) {
            FilterChip(
                selected = plan?.minutes == minutes,
                enabled = !busy && !checking,
                onClick = {
                    checking = true
                    scope.launch {
                        val result = runCatching { Day.planRoom(context.applicationContext, minutes, title.trim()) }.getOrNull()
                        checking = false
                        if (result == null) return@launch
                        if (result.fits) {
                            onAction("makeRoom", JSONObject()
                                .put("kind", "direct")
                                .put("minutes", result.minutes)
                                .put("title", result.title)
                                .put("slot", result.slot))
                        } else {
                            plan = result
                            customizing = false
                            selected = emptySet()
                        }
                    }
                },
                label = { Text(duration(minutes)) }
            )
        }
    }
    val currentPlan = plan ?: return
    val order = if (currentPlan.options.size > 1) " Best option first:" else ""
    Text(currentPlan.summary + order, color = Muted, style = MaterialTheme.typography.bodySmall)
    for (option in currentPlan.options) {
        Surface(
            modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).clickable(enabled = !busy) { apply(option.action) },
            color = if (option.recommended) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceContainerHigh
        ) {
            Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(option.title, fontWeight = FontWeight.SemiBold)
                Text(option.cost, color = Muted, style = MaterialTheme.typography.bodySmall)
            }
        }
    }

    if (currentPlan.customizable.isNotEmpty()) {
        TextButton(onClick = { customizing = !customizing }) { Text(if (customizing) "Hide Customize" else "Customize") }
        if (customizing) {
            val freed = currentPlan.customizable.filter { it.key in selected }.sumOf { it.minutes }
            for (item in currentPlan.customizable) {
                val checked = item.key in selected
                Row(
                    Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp))
                        .clickable { selected = if (checked) selected - item.key else selected + item.key }
                        .padding(vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Checkbox(checked = checked, onCheckedChange = { selected = if (checked) selected - item.key else selected + item.key })
                    Column(Modifier.weight(1f)) {
                        Text("${item.title} (${duration(item.minutes)})", style = MaterialTheme.typography.bodyMedium)
                        Text(item.cost, color = Muted, style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("Freed ${duration(freed)} of ${duration(currentPlan.neededMinutes)}", Modifier.weight(1f), color = Muted, style = MaterialTheme.typography.bodySmall)
                Button(enabled = !busy && selected.isNotEmpty(), onClick = {
                    val chosen = currentPlan.customizable.filter { it.key in selected }
                    val taskIds = JSONArray(chosen.filter { it.kind == "move" }.map { it.taskId })
                    val occs = JSONArray(chosen.filter { it.kind == "skip" && it.occurrenceId.isNotEmpty() }.map {
                        JSONObject().put("id", it.occurrenceId).put("task_id", it.taskId)
                    })
                    val catchups = JSONArray(chosen.filter { it.kind == "catchup" }.map { it.taskId })
                    apply(JSONObject()
                        .put("kind", "custom")
                        .put("minutes", currentPlan.minutes)
                        .put("title", currentPlan.title)
                        .put("slot", currentPlan.slot)
                        .put("task_ids", taskIds)
                        .put("catchup_task_ids", catchups)
                        .put("occurrences", occs))
                }) { Text("Apply") }
            }
        }
    }
}
