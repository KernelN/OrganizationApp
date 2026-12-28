package app.cronograma.mobile

import android.appwidget.AppWidgetManager
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.unit.dp
import androidx.glance.appwidget.GlanceAppWidgetManager
import androidx.glance.appwidget.state.updateAppWidgetState
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

/** Which list one To-do widget shows. */
class TodoConfigActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val widget = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
        val result = Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widget)
        // Backing out while adding the widget cancels it
        setResult(RESULT_CANCELED, result)
        if (widget == AppWidgetManager.INVALID_APPWIDGET_ID) return finish()
        val views = Store.get(this).records().observe("widget").map { rows -> viewOf(rows.firstOrNull { it.id == "view" }) }

        fun choose(list: String) {
            lifecycleScope.launch {
                val id = GlanceAppWidgetManager(this@TodoConfigActivity).getGlanceIdBy(widget)
                updateAppWidgetState(this@TodoConfigActivity, id) { it[TODO_LIST] = list }
                TodoWidget().update(this@TodoConfigActivity, id)
                setResult(RESULT_OK, result)
                finish()
            }
        }

        setContent {
            val view by views.collectAsState(View())
            MaterialTheme(colorScheme = Colors) {
                Surface(Modifier.fillMaxSize()) {
                    Column(
                        Modifier.safeDrawingPadding().verticalScroll(rememberScrollState()).padding(24.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Text("What should this list show?", style = MaterialTheme.typography.titleLarge)
                        for (list in listOf("today", "inbox")) {
                            FilledTonalButton(onClick = { choose(list) }, modifier = Modifier.fillMaxWidth()) {
                                Text(if (list == "today") "Today" else todoTitle(view, list))
                            }
                        }
                        for (tag in view.tags.sortedBy { it.paused }) {
                            FilledTonalButton(
                                onClick = { choose("tag:${tag.id}") },
                                modifier = Modifier.fillMaxWidth().alpha(if (tag.paused) 0.55f else 1f)
                            ) {
                                Text(if (tag.paused) "${tag.name} · Paused" else tag.name)
                            }
                        }
                    }
                }
            }
        }
    }
}
