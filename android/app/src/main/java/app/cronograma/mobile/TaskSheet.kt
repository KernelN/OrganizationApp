package app.cronograma.mobile

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.compose.foundation.text.KeyboardOptions
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset

/** The short editor: name, length, priority, deadline. Everything else is in the full editor. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TaskSheet(task: Task, onClose: () -> Unit, onFullEditor: () -> Unit) {
    val context = LocalContext.current
    var title by remember(task.id) { mutableStateOf(task.title) }
    var minutes by remember(task.id) { mutableIntStateOf(task.minutes) }
    var priority by remember(task.id) { mutableIntStateOf(task.priority) }
    var deadline by remember(task.id) { mutableStateOf(task.deadline) }
    var picking by remember { mutableStateOf(false) }

    val dueDay = deadline.takeIf { it.isNotEmpty() }?.let { local(it).toLocalDate() }
    // A date picked here means the end of that day
    fun endOf(date: LocalDate) = date.atTime(23, 59).atZone(ZoneId.systemDefault()).toInstant().toString()

    fun press(action: String, args: JSONObject) {
        Day.press(context, action, args)
        onClose()
    }

    ModalBottomSheet(onDismissRequest = onClose, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(
            Modifier.verticalScroll(rememberScrollState()).padding(start = 24.dp, end = 24.dp, bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            OutlinedTextField(value = title, onValueChange = { title = it }, modifier = Modifier.fillMaxWidth(), label = { Text("Task") },
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences))

            Text("How long?", color = Muted)
            Actions {
                val base = if (task.recurring || task.locked) listOf(15, 30, 60, 120) else listOf(0, 15, 30, 60, 120)
                for (option in (base + task.minutes).filter { it > 0 || (!task.recurring && !task.locked) }.distinct().sorted()) {
                    FilterChip(selected = minutes == option, onClick = { minutes = option }, label = { Text(if (option == 0) "Not sure" else duration(option)) })
                }
            }

            Text("Priority", color = Muted)
            Actions {
                val names = mapOf(0 to "Normal", 50 to "High", 100 to "Urgent")
                for (option in (names.keys + task.priority).distinct().sorted()) {
                    FilterChip(selected = priority == option, onClick = { priority = option }, label = { Text(names[option] ?: "$option") })
                }
            }

            Text("Deadline", color = Muted)
            Actions {
                val today = LocalDate.now()
                FilterChip(selected = dueDay == null, onClick = { deadline = "" }, label = { Text("None") })
                FilterChip(selected = dueDay == today, onClick = { deadline = endOf(today) }, label = { Text("Today") })
                FilterChip(selected = dueDay == today.plusDays(1), onClick = { deadline = endOf(today.plusDays(1)) }, label = { Text("Tomorrow") })
                val other = dueDay != null && dueDay != today && dueDay != today.plusDays(1)
                FilterChip(selected = other, onClick = { picking = true }, label = { Text(if (other) dayName(dueDay!!) else "Pick a date") })
            }

            Actions {
                Button(enabled = title.isNotBlank(), onClick = {
                    press("saveTask", JSONObject().put("id", task.id).put("title", title.trim()).put("minutes", minutes)
                        .put("priority", priority).put("deadline", deadline))
                }) { Text("Save") }
                FilledTonalButton(onClick = { press("completeTask", JSONObject().put("id", task.id)) }) { Text("Done") }
                TextButton(onClick = { press("deleteTask", JSONObject().put("id", task.id)) }) { Text("Delete") }
                TextButton(onClick = onFullEditor) { Text("Full editor") }
            }
        }
    }

    if (picking) {
        val state = rememberDatePickerState(initialSelectedDateMillis = (dueDay ?: LocalDate.now()).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli())
        DatePickerDialog(
            onDismissRequest = { picking = false },
            confirmButton = {
                TextButton(onClick = {
                    state.selectedDateMillis?.let { deadline = endOf(Instant.ofEpochMilli(it).atZone(ZoneOffset.UTC).toLocalDate()) }
                    picking = false
                }) { Text("OK") }
            },
            dismissButton = { TextButton(onClick = { picking = false }) { Text("Cancel") } }
        ) { DatePicker(state) }
    }
}
