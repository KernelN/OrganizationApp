package app.cronograma.mobile

import android.content.Intent
import android.os.Bundle
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

/** A stand-in for the native screens: what is now, sign-in, and the tags. */
class MainActivity : ComponentActivity() {
    private var account by mutableStateOf<String?>(null)
    private var google by mutableStateOf(false)
    /** The last thing sign-in had to say; stays on screen. */
    private var notice by mutableStateOf("")

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        Sync.every15Minutes(this)
        val records = Store.get(this).records()
        val summaries = records.observe("widget").map { summaryOf(it.firstOrNull()) }
        val tags = records.observe("tags").map { rows -> rows.map { it.json() }.sortedBy { it.optString("name") } }

        setContent {
            val summary by summaries.collectAsState(Summary("", "", ""))
            val list by tags.collectAsState(emptyList())
            MaterialTheme(colorScheme = darkColorScheme(primary = Color(0xFF6366F1), onPrimary = Color.White, background = Color(0xFF121318))) {
                Surface(Modifier.fillMaxSize()) {
                    Column(Modifier.safeDrawingPadding().padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        Text(summary.title, style = MaterialTheme.typography.headlineSmall)
                        Text(listOf(summary.detail, summary.next).filter { it.isNotEmpty() }.joinToString(" · "))
                        CloudSection()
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
        handle(intent)
    }

    @Composable
    private fun CloudSection() {
        val status by Sync.status.collectAsState()
        var address by remember { mutableStateOf("") }
        if (!Cloud.configured(this@MainActivity)) {
            Text("Cloud sync is not set up in this build.")
            return
        }
        if (notice.isNotEmpty()) Text(notice)
        if (account == null) {
            if (google) Button(onClick = { Cloud.signInWithGoogle(this@MainActivity) }) { Text("Sign in with Google") }
            OutlinedTextField(value = address, onValueChange = { address = it }, label = { Text("Email") }, singleLine = true)
            OutlinedButton(onClick = {
                attempt("Check your email, and open the link on this phone.") { Cloud.signInWithEmail(this@MainActivity, address.trim()) }
            }) { Text("Email me a sign-in link") }
        } else {
            Text("Signed in as $account")
            if (status.isNotEmpty()) Text(status)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = { lifecycleScope.launch { Sync.now(applicationContext) } }) { Text("Sync now") }
                TextButton(onClick = {
                    attempt(null) {
                        Sync.run(applicationContext, "unlink")
                        Cloud.signOut(this@MainActivity)
                        account = null
                    }
                }) { Text("Sign out") }
            }
        }
    }

    private fun attempt(success: String?, task: suspend () -> Unit) {
        lifecycleScope.launch {
            notice = ""
            val message = runCatching { task() }.fold({ success }, {
                Log.w("CronoProof", "sign-in failed: ${it.message}")
                "That didn't work: ${it.message}"
            })
            notice = message.orEmpty()
        }
    }

    /** The end of a sign-in: the browser or the email link opens the app with a code. */
    private fun handle(intent: Intent) {
        val address = intent.data?.takeIf { it.scheme == "app.cronograma.mobile" } ?: return
        intent.data = null
        attempt(null) {
            Cloud.finishSignIn(applicationContext, address)
            account = Cloud.email(this)
            Sync.now(applicationContext)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handle(intent)
    }

    override fun onResume() {
        super.onResume()
        account = if (Cloud.userId(this) != null) Cloud.email(this) else null
        lifecycleScope.launch {
            if (account == null) google = Cloud.googleEnabled(applicationContext)
            Day.run(applicationContext)
            Sync.now(applicationContext)
        }
    }
}
