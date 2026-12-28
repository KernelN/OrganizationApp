package app.cronograma.mobile

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import org.json.JSONObject

/** The timeline from the current time onward; other days a tap away. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DayScreen(view: View, busy: Boolean, onEdit: (String) -> Unit) {
    val context = LocalContext.current
    var day by remember { mutableIntStateOf(0) }
    var chosen by remember { mutableStateOf<Item?>(null) }
    val (_, items) = view.days.getOrNull(day) ?: return

    Column(Modifier.fillMaxSize()) {
        Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            view.days.forEachIndexed { index, (date, _) ->
                FilterChip(selected = index == day, onClick = { day = index }, label = { Text(dayName(date)) })
            }
        }
        LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            if (items.isEmpty()) item { Text(if (day == 0) "Nothing else planned today." else "Nothing planned.", color = Muted) }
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
