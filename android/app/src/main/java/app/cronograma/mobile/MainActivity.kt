package app.cronograma.mobile

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** The proof's native screen: what is now, and the tags as the database holds them. */
class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val records = Store.get(this).records()
        val summaries = records.observe("widget").map { summaryOf(it.firstOrNull()) }
        val tags = records.observe("tags").map { rows -> rows.map { it.json() }.sortedBy { it.optString("name") } }

        setContent {
            val summary by summaries.collectAsState(Summary("", "", ""))
            val list by tags.collectAsState(emptyList())
            MaterialTheme(colorScheme = darkColorScheme(primary = Color(0xFF6366F1), background = Color(0xFF121318))) {
                Surface(Modifier.fillMaxSize()) {
                    Column(Modifier.safeDrawingPadding().padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        Text(summary.title, style = MaterialTheme.typography.headlineSmall)
                        Text(listOf(summary.detail, summary.next).filter { it.isNotEmpty() }.joinToString(" · "))
                        Button(onClick = { startActivity(Intent(this@MainActivity, WebScreenActivity::class.java).putExtra("route", "tags")) }) {
                            Text("Tag setup")
                        }
                        Text("Tags", style = MaterialTheme.typography.titleMedium)
                        LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            items(list, key = { it.getString("id") }) { tag ->
                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    val color = runCatching { Color(android.graphics.Color.parseColor(tag.optString("color"))) }.getOrDefault(Color.Gray)
                                    Box(Modifier.size(12.dp).background(color, CircleShape))
                                    Text(tag.optString("name") + if (tag.optBoolean("archived")) " (archived)" else "")
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        lifecycleScope.launch {
            withContext(Dispatchers.IO) { DemoData.seedIfEmpty(applicationContext) }
            Day.run(applicationContext)
        }
    }
}
