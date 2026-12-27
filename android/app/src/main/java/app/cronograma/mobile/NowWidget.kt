package app.cronograma.mobile

import android.content.Context
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.*
import androidx.glance.action.ActionParameters
import androidx.glance.action.clickable
import androidx.glance.action.actionStartActivity
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.provideContent
import androidx.glance.layout.*
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.withContext

class NowWidget : GlanceAppWidget() {
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val records = Store.get(context).records()
        val first = withContext(Dispatchers.IO) { summaryOf(records.get("widget", "summary")) }
        val updates = records.observe("widget").map { rows -> summaryOf(rows.firstOrNull { it.id == "summary" }) }
        provideContent {
            val summary by updates.collectAsState(first)
            GlanceTheme {
                Column(
                    modifier = GlanceModifier.fillMaxSize().background(GlanceTheme.colors.widgetBackground).padding(12.dp)
                        .clickable(actionStartActivity<MainActivity>())
                ) {
                    Text(summary.title, style = TextStyle(color = GlanceTheme.colors.onSurface, fontSize = 18.sp, fontWeight = FontWeight.Bold), maxLines = 2)
                    if (summary.detail.isNotEmpty()) Text(summary.detail, style = TextStyle(color = GlanceTheme.colors.primary))
                    if (summary.next.isNotEmpty()) Text(summary.next, style = TextStyle(color = GlanceTheme.colors.onSurfaceVariant), maxLines = 1)
                    Spacer(GlanceModifier.defaultWeight())
                    Button(text = "Done", onClick = actionRunCallback<DoneAction>())
                }
            }
        }
    }
}

class DoneAction : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) = Day.run(context, "done")
}

class NowWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = NowWidget()
}
