package app.cronograma.mobile

import android.Manifest
import android.app.TimePickerDialog
import android.content.Intent
import android.graphics.Color as Argb
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.text.format.DateFormat
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.glance.appwidget.GlanceAppWidgetManager
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.LocalTime

private val TABS = listOf("Now" to "⏱️", "Calendar" to "📅", "Tasks" to "✅", "More" to "⚙️")

val Colors = darkColorScheme(
    primary = Color(0xFF6366F1), onPrimary = Color.White, primaryContainer = Color(0xFF34365E), onPrimaryContainer = Color.White,
    secondaryContainer = Color(0xFF2A2D3D), onSecondaryContainer = Color(0xFFE4E5F0),
    background = Color(0xFF121318), surface = Color(0xFF121318), onSurfaceVariant = Color(0xFFA2A4B4),
    surfaceContainerLow = Color(0xFF171820), surfaceContainer = Color(0xFF1B1C24), surfaceContainerHigh = Color(0xFF20222C),
    surfaceContainerHighest = Color(0xFF272936)
)

/** The daily screens: Now, the day's timeline and the task list; setup lives under More. */
class MainActivity : ComponentActivity() {
    private var account by mutableStateOf<String?>(null)
    private var google by mutableStateOf(false)
    /** The last thing sign-in had to say; stays on screen. */
    private var notice by mutableStateOf("")
    private var tab by mutableIntStateOf(0)
    private var openDate by mutableStateOf<String?>(null)
    private var openCalendarMode by mutableStateOf("day")
    private var notificationsAllowed by mutableStateOf(true)

    private val askToNotify = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        notificationsAllowed = granted
        // Posts anything already running, such as a countdown
        if (granted) lifecycleScope.launch { Day.run(applicationContext) }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(SystemBarStyle.dark(Argb.TRANSPARENT), SystemBarStyle.dark(Argb.TRANSPARENT))
        tab = savedInstanceState?.getInt("tab") ?: 0
        Sync.every15Minutes(this)
        // Asked once; after that it's the button under More
        if (savedInstanceState == null && Build.VERSION.SDK_INT >= 33 && !Alerts.allowed(this)) {
            val prefs = getSharedPreferences("alerts", MODE_PRIVATE)
            if (!prefs.getBoolean("asked", false)) {
                prefs.edit().putBoolean("asked", true).apply()
                askToNotify.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
        val views = Store.get(this).records().observe("widget").map { rows -> viewOf(rows.firstOrNull { it.id == "view" }) }

        // While on screen, replan as each minute starts: blocks begin and time runs out
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.RESUMED) {
                while (true) {
                    delay(60_000 - System.currentTimeMillis() % 60_000)
                    Day.run(applicationContext)
                }
            }
        }

        setContent {
            val view by views.collectAsState(View())
            MaterialTheme(colorScheme = Colors) { App(view) }
        }
        handle(intent)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putInt("tab", tab)
    }

    @Composable
    private fun App(view: View) {
        val busy by Day.busy.collectAsState()
        var editing by remember { mutableStateOf<String?>(null) }
        val now by produceState(Instant.now()) {
            while (true) {
                value = Instant.now()
                delay(10_000)
            }
        }
        BackHandler(enabled = tab != 0) { tab = 0 }

        Scaffold(
            bottomBar = {
                NavigationBar {
                    TABS.forEachIndexed { index, (name, icon) ->
                        NavigationBarItem(selected = tab == index, onClick = { tab = index }, icon = { Text(icon) }, label = { Text(name) })
                    }
                }
            }
        ) { padding ->
            Box(Modifier.padding(padding).consumeWindowInsets(padding).imePadding()) {
                when (tab) {
                    0 -> NowScreen(view, now, busy, onChangeSomething = { tab = 2 }, onWholeDay = { openCalendarMode = "day"; tab = 1 })
                    1 -> DayScreen(
                        view = view,
                        busy = busy,
                        initialMode = openCalendarMode,
                        jumpDate = openDate,
                        onConsumedJump = { openDate = null },
                        onEdit = { editing = it }
                    )
                    2 -> TasksScreen(view, busy, onEdit = { editing = it })
                    else -> More()
                }
                // Floats over the bottom, so nothing moves under a finger when it comes or goes
                ChangeBar(Modifier.align(Alignment.BottomCenter))
            }
        }

        view.tasks.firstOrNull { it.id == editing }?.let { task ->
            TaskSheet(task, onClose = { editing = null }, onFullEditor = { editing = null; openWeb("tasks") })
        }
    }

    /** What the last button did, what it moved, and a way back. */
    @Composable
    private fun ChangeBar(modifier: Modifier) {
        val change by Day.change.collectAsState()
        val done = change ?: return
        LaunchedEffect(done) {
            delay(12_000)
            if (Day.change.value === done) Day.change.value = null
        }
        Surface(modifier.padding(12.dp), shape = MaterialTheme.shapes.medium, color = MaterialTheme.colorScheme.surfaceContainerHighest, shadowElevation = 6.dp) {
            Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(done.label, Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
                if (done.undo.length() > 0) TextButton(onClick = { Day.undo(applicationContext) }) { Text("Undo") }
                TextButton(onClick = { Day.change.value = null }) { Text("✕") }
            }
            for ((title, to) in done.moved.take(3)) {
                val where = when {
                    to == null -> "leaves the plan"
                    local(to).toLocalDate() == java.time.LocalDate.now() -> "moves to ${clock(to)}"
                    else -> "moves to ${dayName(local(to).toLocalDate())} ${clock(to)}"
                }
                Text("$title $where", color = Muted, style = MaterialTheme.typography.bodySmall)
            }
            if (done.moved.size > 3) Text("and ${done.moved.size - 3} more", color = Muted, style = MaterialTheme.typography.bodySmall)
            }
        }
    }

    @Composable
    private fun More() {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Panel {
                Text("Account", style = MaterialTheme.typography.titleMedium)
                CloudSection()
            }
            Panel { AlertSettings() }
            Panel {
                Text("Setup", style = MaterialTheme.typography.titleMedium)
                Actions {
                    FilledTonalButton(onClick = { openWeb("tags") }) { Text("Tags") }
                    FilledTonalButton(onClick = { openWeb("tasks") }) { Text("Full task editor") }
                    FilledTonalButton(onClick = { openWeb("history") }) { Text("History") }
                    FilledTonalButton(onClick = { openWeb("settings") }) { Text("Settings and backup") }
                }
            }
            Panel {
                Text("Add to home screen", style = MaterialTheme.typography.titleMedium)
                Actions {
                    for ((name, receiver) in listOf(
                        "Now" to NowWidgetReceiver::class.java,
                        "Day" to DayWidgetReceiver::class.java,
                        "Month" to MonthWidgetReceiver::class.java,
                        "To-do" to TodoWidgetReceiver::class.java
                    )) {
                        FilledTonalButton(onClick = {
                            lifecycleScope.launch { GlanceAppWidgetManager(applicationContext).requestPinGlanceAppWidget(receiver) }
                        }) { Text("$name widget") }
                    }
                }
            }
        }
    }

    @Composable
    private fun AlertSettings() {
        var timers by remember { mutableStateOf(Alerts.timersOn(this@MainActivity)) }
        var blocks by remember { mutableStateOf(Alerts.blocksOn(this@MainActivity)) }
        var kickoff by remember { mutableStateOf(Alerts.kickoffOn(this@MainActivity)) }
        var time by remember { mutableStateOf(Alerts.kickoffTime(this@MainActivity)) }
        // Switching one on or off changes which alarms are needed
        val apply = { lifecycleScope.launch { Day.run(applicationContext) }; Unit }

        Text("Alerts on this phone", style = MaterialTheme.typography.titleMedium)
        if (!notificationsAllowed) {
            Text("Notifications are off for Cronograma.")
            Button(onClick = {
                startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName))
            }) { Text("Turn them on") }
        }
        Toggle("Meal and break timers", timers) { timers = it; Alerts.set(this@MainActivity, "timers", it); apply() }
        Toggle("When a task block starts or ends", blocks) { blocks = it; Alerts.set(this@MainActivity, "blocks", it); apply() }
        Toggle("Morning summary", kickoff) { kickoff = it; Alerts.set(this@MainActivity, "kickoff", it); apply() }
        if (kickoff) OutlinedButton(onClick = {
            TimePickerDialog(this@MainActivity, { _, hour, minute ->
                time = LocalTime.of(hour, minute)
                Alerts.setKickoffTime(this@MainActivity, time)
                apply()
            }, time.hour, time.minute, DateFormat.is24HourFormat(this@MainActivity)).show()
        }) { Text("At $time") }
    }

    @Composable
    private fun Toggle(label: String, on: Boolean, change: (Boolean) -> Unit) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(label, Modifier.weight(1f))
            Switch(checked = on, onCheckedChange = change)
        }
    }

    private fun openWeb(route: String) = startActivity(Intent(this, WebScreenActivity::class.java).putExtra("route", route))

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
                        Push.unregister(applicationContext)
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

    /** The end of a sign-in, or a deep-link from a widget (e.g. Month widget day tap). */
    private fun handle(intent: Intent) {
        val jump = intent.getStringExtra("open_date")
        if (!jump.isNullOrEmpty()) {
            intent.removeExtra("open_date")
            openDate = jump
            openCalendarMode = intent.getStringExtra("open_mode") ?: "day"
            intent.removeExtra("open_mode")
            tab = 1
        }
        val address = intent.data?.takeIf { it.scheme == "app.cronograma.mobile" } ?: return
        intent.data = null
        tab = 3
        attempt(null) {
            Cloud.finishSignIn(applicationContext, address)
            account = Cloud.email(this)
            Push.register(applicationContext)
            Sync.now(applicationContext)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handle(intent)
    }

    override fun onResume() {
        super.onResume()
        notificationsAllowed = Alerts.allowed(this)
        Push.register(applicationContext)
        account = if (Cloud.userId(this) != null) Cloud.email(this) else null
        lifecycleScope.launch {
            if (account == null) google = Cloud.googleEnabled(applicationContext)
            Day.run(applicationContext)
            Sync.now(applicationContext)
        }
    }
}
