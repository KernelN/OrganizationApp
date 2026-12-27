package app.cronograma.mobile

import android.content.Context
import android.util.Log
import androidx.work.*
import com.dokar.quickjs.binding.asyncFunction
import com.dokar.quickjs.binding.define
import com.dokar.quickjs.binding.function
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.time.LocalTime
import java.time.format.DateTimeFormatter
import java.util.concurrent.TimeUnit

/** Runs the web's sync logic over the phone's database. */
object Sync {
    private val lock = Mutex()
    val status = MutableStateFlow("")

    suspend fun linked(context: Context): Boolean = withContext(Dispatchers.IO) {
        Store.get(context).records().get("sync_state", "state")?.json()?.let { !it.isNull("userId") } ?: false
    }

    /** @param task "capture", "sync", "link" or "unlink". Returns how many changes are waiting. */
    suspend fun run(context: Context, task: String): Int = lock.withLock {
        withContext(Dispatchers.IO) {
            val store = Store.get(context)
            withEngine(context) { js ->
                js.define("host") {
                    function("load") {
                        synchronized(store) {
                            val rows = JSONArray()
                            for (name in SYNCED) for (record in store.records().all(name)) {
                                rows.put(JSONObject().put("collection", name).put("id", record.id).put("data", record.json()))
                            }
                            JSONObject().put("version", store.version).put("rows", rows).toString()
                        }
                    }
                    function("save") { args -> store.writeIf(JSONArray(args[0] as String), (args[1] as Number).toLong()) }
                    asyncFunction("push") { args -> Cloud.push(context, args[0] as String) }
                    asyncFunction("pull") { args -> Cloud.pull(context, (args[0] as Number).toLong(), (args[1] as Number).toLong()) }
                }
                val user = JSONObject.quote(Cloud.userId(context).orEmpty())
                JSONObject(js.evaluate<String>("await cronograma.sync(host, '$task', $user)")).getInt("pending")
            }
        }
    }

    /** Sends and fetches now, then replans with what arrived. Never throws. */
    suspend fun now(context: Context): Boolean {
        if (Cloud.userId(context) == null) return true
        return try {
            status.value = "Syncing…"
            val started = System.currentTimeMillis()
            run(context, if (linked(context)) "sync" else "link")
            status.value = "Synced at ${LocalTime.now().format(DateTimeFormatter.ofPattern("HH:mm"))}"
            Log.i("CronoProof", "sync ok in ${System.currentTimeMillis() - started}ms")
            Day.run(context)
            true
        } catch (error: Exception) {
            Log.w("CronoProof", "sync failed: ${error.message}")
            status.value = "Not synced: ${error.message}. Changes are kept here."
            false
        }
    }

    private val online = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()

    /** As soon as there is a network, even if the app is closed. */
    fun soon(context: Context) {
        val work = OneTimeWorkRequestBuilder<SyncWorker>().setConstraints(online)
            .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST).build()
        WorkManager.getInstance(context).enqueueUniqueWork("sync-soon", ExistingWorkPolicy.APPEND_OR_REPLACE, work)
    }

    fun every15Minutes(context: Context) {
        val work = PeriodicWorkRequestBuilder<SyncWorker>(15, TimeUnit.MINUTES).setConstraints(online).build()
        WorkManager.getInstance(context).enqueueUniquePeriodicWork("sync", ExistingPeriodicWorkPolicy.KEEP, work)
    }

    private val SYNCED = listOf("tasks", "tags", "dependencies", "time_logs", "work_sessions", "day_events",
        "meal_slots", "occurrences", "settings", "sync_state")
}

class SyncWorker(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
    override suspend fun doWork() = if (Sync.now(applicationContext)) Result.success() else Result.retry()
}
