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
