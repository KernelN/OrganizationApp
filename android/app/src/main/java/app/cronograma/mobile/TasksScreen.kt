package app.cronograma.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import org.json.JSONObject

/** Inbox first, then by priority and deadline. */
@Composable
fun TasksScreen(view: View, busy: Boolean, onEdit: (String) -> Unit) {
    val context = LocalContext.current
    var tag by remember { mutableStateOf<String?>(null) }
    val shown = view.tasks.filter { tag == null || tag in it.tagIds }
    // Paused and waiting tasks go to the bottom
    val held = shown.filter { it.held }
    val open = shown - held.toSet()
    val inbox = open.filter { it.minutes == 0 && !it.recurring }
    val planned = (open - inbox.toSet()).sortedWith(
        compareByDescending<Task> { it.priority }.thenBy { it.deadline.ifEmpty { "9999" } }.thenBy { it.title.lowercase() }
    )
    fun press(action: String, args: JSONObject) = Day.press(context, action, args)

    @Composable
    fun Row(task: Task, extra: @Composable () -> Unit = {}) {
        Column(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp)).background(MaterialTheme.colorScheme.surfaceContainer)
                .clickable { onEdit(task.id) }.padding(end = 12.dp, top = 4.dp, bottom = 4.dp)
                .alpha(if (task.held) 0.55f else 1f)
        ) {
            androidx.compose.foundation.layout.Row(verticalAlignment = Alignment.CenterVertically) {
                RadioButton(selected = false, enabled = !busy, onClick = { press("completeTask", JSONObject().put("id", task.id)) },
                    modifier = Modifier.semantics { contentDescription = "Complete ${task.title}" })
                Column(Modifier.weight(1f)) {
                    Text(task.title)
                    val details = listOfNotNull(
                        if (task.paused) "Paused" else null,
                        if (task.minutes > 0) duration(task.minutes) else null,
                        if (task.recurring) "Repeats" else null,
                        if (task.locked) "Fixed time" else null,
                        if (task.deadline.isNotEmpty()) "Due ${dayName(local(task.deadline).toLocalDate())}" else null
                    ) + view.tags.filter { it.id in task.tagIds }.map { it.name }
                    if (details.isNotEmpty()) Text(details.joinToString(" · "), color = Muted, style = MaterialTheme.typography.bodySmall)
                }
                ColorStrip(if (task.held) "" else task.color)
            }
            if (task.waitingId.isNotEmpty()) androidx.compose.foundation.layout.Row(Modifier.padding(start = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("Waiting for ${task.waitingFor} (paused)", Modifier.weight(1f), color = Muted, style = MaterialTheme.typography.bodySmall)
                TextButton(enabled = !busy, onClick = { press("unlink", JSONObject().put("task_id", task.id).put("depends_on_id", task.waitingId)) }) { Text("Unlink") }
            }
            extra()
        }
    }

    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        item { QuickAdd { title, minutes -> press("addTask", JSONObject().put("title", title).put("minutes", minutes).put("tag_id", tag ?: JSONObject.NULL)) } }
        if (view.tags.isNotEmpty()) item {
            androidx.compose.foundation.layout.Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                FilterChip(selected = tag == null, onClick = { tag = null }, label = { Text("All") })
                for (option in view.tags.sortedBy { it.paused }) FilterChip(
                    selected = tag == option.id,
                    onClick = { tag = option.id },
                    modifier = Modifier.alpha(if (option.paused) 0.55f else 1f),
                    label = { Text(if (option.paused) "${option.name} · Paused" else option.name) }
                )
            }
        }
        if (inbox.isNotEmpty()) {
            item { Text("Inbox (${inbox.size})", style = MaterialTheme.typography.titleMedium) }
            items(inbox, key = { it.id }) { task ->
                Row(task) {
                    androidx.compose.foundation.layout.Row(Modifier.padding(start = 48.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        for (minutes in listOf(15, 30, 60)) SuggestionChip(
                            enabled = !busy,
                            onClick = {
                                press("saveTask", JSONObject().put("id", task.id).put("title", task.title).put("minutes", minutes)
                                    .put("priority", task.priority).put("deadline", task.deadline))
                            },
                            label = { Text(duration(minutes)) }
                        )
                    }
                }
            }
        }
        if (planned.isNotEmpty()) item { Text("Tasks (${planned.size})", style = MaterialTheme.typography.titleMedium) }
        items(planned, key = { it.id }) { Row(it) }
        if (held.isNotEmpty()) item { Text("On hold (${held.size})", style = MaterialTheme.typography.titleMedium, color = Muted) }
        items(held, key = { it.id }) { Row(it) }
        if (shown.isEmpty()) item { Text("Nothing to do here.", color = Muted) }
    }
}
