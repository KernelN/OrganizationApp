package app.cronograma.mobile

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.flow.map
import org.json.JSONObject

/**
 * A sheet over the home screen, opened from a widget: edit a task, add one, or say
 * how long something that came up will take. Widgets can't take typing themselves.
 */
class SheetActivity : ComponentActivity() {
    @OptIn(ExperimentalMaterial3Api::class)
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val kind = intent.getStringExtra("kind") ?: return finish()
        val id = intent.getStringExtra("id").orEmpty()
        val views = Store.get(this).records().observe("widget").map { rows -> viewOf(rows.firstOrNull { it.id == "view" }) }

        fun press(action: String, args: JSONObject) {
            Day.press(applicationContext, action, args)
            finish()
        }

        setContent {
            val view by views.collectAsState(null)
            MaterialTheme(colorScheme = Colors) {
                if (kind == "task") {
                    val loaded = view ?: return@MaterialTheme
                    val task = loaded.tasks.firstOrNull { it.id == id }
                    if (task == null) LaunchedEffect(Unit) { finish() }
                    else TaskSheet(task, onClose = ::finish, onFullEditor = {
                        startActivity(Intent(this, WebScreenActivity::class.java).putExtra("route", "tasks"))
                        finish()
                    })
                } else ModalBottomSheet(onDismissRequest = ::finish, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
                    Column(Modifier.padding(start = 24.dp, end = 24.dp, bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (kind == "cameup") {
                            Text("Something came up. About how long?")
                            var what by remember { mutableStateOf("") }
                            Actions {
                                for (minutes in listOf(30, 60, 120, 180)) FilledTonalButton(onClick = {
                                    press("cameUp", JSONObject().put("minutes", minutes).put("title", what.trim()))
                                }) { Text(duration(minutes)) }
                            }
                            OutlinedTextField(value = what, onValueChange = { what = it }, modifier = Modifier.fillMaxWidth(), singleLine = true,
                                label = { Text("What is it? (optional)") })
                        } else {
                            val tag = view?.tags?.firstOrNull { it.id == id }
                            if (tag != null) Text("In ${tag.name}", color = Muted)
                            QuickAdd { title, minutes ->
                                press("addTask", JSONObject().put("title", title).put("minutes", minutes).put("tag_id", tag?.id ?: JSONObject.NULL))
                            }
                        }
                    }
                }
            }
        }
    }
}
