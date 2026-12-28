package app.cronograma.mobile

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneId

/**
 * Alarms and notifications. The engine says when to wake and what there is to say;
 * this only schedules and shows it. Which kinds are on belongs to this phone alone.
 */
object Alerts {
    private const val NOTICE = 1
    private const val TIMER = 2
    const val ANSWERED = 3
    private const val KICKOFF = 4

    /** An alarm this late is old news: the phone was off, say. */
    private const val STALE_MS = 10 * 60_000L
    private const val KICKOFF_STALE_MS = 60 * 60_000L

    private fun prefs(context: Context) = context.getSharedPreferences("alerts", Context.MODE_PRIVATE)

    fun timersOn(context: Context) = prefs(context).getBoolean("timers", true)
    fun blocksOn(context: Context) = prefs(context).getBoolean("blocks", true)
    fun kickoffOn(context: Context) = prefs(context).getBoolean("kickoff", false)
    fun kickoffTime(context: Context): LocalTime = LocalTime.parse(prefs(context).getString("kickoff_time", "08:00"))

    fun set(context: Context, name: String, on: Boolean) {
        prefs(context).edit().putBoolean(name, on).apply()
        if (!on) NotificationManagerCompat.from(context).cancel(
            when (name) { "timers" -> TIMER; "kickoff" -> KICKOFF; else -> NOTICE }
        )
    }

    fun setKickoffTime(context: Context, time: LocalTime) {
        prefs(context).edit().putString("kickoff_time", time.toString()).remove("kickoff_at").apply()
    }

    fun allowed(context: Context) = Build.VERSION.SDK_INT < 33 ||
        ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    /** What has come due and not been dealt with. Cleared once `apply` commits the pass. */
    class Due(val wake: String?, val kickoff: Boolean, val wakeAt: Long, val kickoffAt: Long)

    fun due(context: Context): Due {
        val now = System.currentTimeMillis()
        val wake = prefs(context).getLong("wake_at", 0)
        val kickoff = prefs(context).getLong("kickoff_at", 0)
        return Due(
            if (wake in 1..now && now - wake < STALE_MS) Instant.ofEpochMilli(wake).toString() else null,
            kickoff in 1..now && now - kickoff < KICKOFF_STALE_MS,
            if (wake in 1..now) wake else 0,
            if (kickoff in 1..now) kickoff else 0
        )
    }

    /** After every pass of the engine: set the next alarm and bring the notifications up to date. */
    fun apply(context: Context, output: JSONObject, due: Due, acted: Boolean) {
        val edit = prefs(context).edit()
        if (due.wakeAt > 0 && prefs(context).getLong("wake_at", 0) == due.wakeAt) edit.remove("wake_at")
        if (due.kickoffAt > 0 && prefs(context).getLong("kickoff_at", 0) == due.kickoffAt) edit.remove("kickoff_at")
        edit.apply()
        val alerts = output.getJSONObject("alerts")
        channels(context)
        schedule(context, "wake", if (alerts.isNull("wake")) null else Instant.parse(alerts.getString("wake")).toEpochMilli())
        schedule(context, "kickoff", if (kickoffOn(context)) nextKickoff(context) else null)

        takeDown(context, alerts, acted)
        alerts.optJSONObject("notice")?.let { notice(context, it) }
        countdown(context, alerts.optJSONObject("timer"))
        if (due.kickoff && kickoffOn(context)) morning(context, output.getJSONObject("view").getJSONObject("now").optJSONObject("morning"))
    }

    private fun nextKickoff(context: Context): Long {
        var at = LocalDateTime.of(LocalDate.now(), kickoffTime(context))
        if (!at.isAfter(LocalDateTime.now())) at = at.plusDays(1)
        return at.atZone(ZoneId.systemDefault()).toInstant().toEpochMilli()
    }

    private fun schedule(context: Context, name: String, at: Long?) {
        val alarms = context.getSystemService(AlarmManager::class.java)
        val intent = broadcast(context, name.hashCode(), Intent(context, AlertReceiver::class.java).setAction(AlertReceiver.WAKE))
        if (at == null) {
            alarms.cancel(intent)
            prefs(context).edit().remove("${name}_at").apply()
            return
        }
        prefs(context).edit().putLong("${name}_at", at).apply()
        if (Build.VERSION.SDK_INT < 31 || alarms.canScheduleExactAlarms()) {
            alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, intent)
        } else {
            alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, intent)
        }
    }

    private fun channels(context: Context) {
        val manager = NotificationManagerCompat.from(context)
        listOf(
            Triple("timers", "Meal and break timers", NotificationManagerCompat.IMPORTANCE_HIGH),
            Triple("blocks", "Task blocks", NotificationManagerCompat.IMPORTANCE_DEFAULT),
            Triple("kickoff", "Morning summary", NotificationManagerCompat.IMPORTANCE_DEFAULT),
            Triple("answered", "What a button did", NotificationManagerCompat.IMPORTANCE_LOW)
        ).forEach { (id, name, importance) ->
            manager.createNotificationChannel(NotificationChannelCompat.Builder(id, importance).setName(name).build())
        }
        // Android keeps low-priority notifications off the lock screen, so this one is
        // normal priority with its sound and vibration taken away
        manager.createNotificationChannel(
            NotificationChannelCompat.Builder("running", NotificationManagerCompat.IMPORTANCE_DEFAULT)
                .setName("Countdown while a timer runs").setSound(null, null).setVibrationEnabled(false).build()
        )
        manager.deleteNotificationChannel("countdown")
    }

    private fun broadcast(context: Context, code: Int, intent: Intent) =
        PendingIntent.getBroadcast(context, code, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

    private fun base(context: Context, channel: String) = NotificationCompat.Builder(context, channel)
        .setSmallIcon(R.drawable.ic_alert)
        .setContentIntent(PendingIntent.getActivity(context, 0, Intent(context, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE))
        .setAutoCancel(true)

    /** A button that does its work without opening the app. */
    private fun NotificationCompat.Builder.button(context: Context, label: String, action: String, args: JSONObject = JSONObject()) =
        addAction(
            0, label,
            broadcast(
                context, "$action$args".hashCode(),
                Intent(context, AlertReceiver::class.java).setAction(AlertReceiver.PRESS)
                    // Buttons with different arguments must not share one intent
                    .setData(android.net.Uri.parse("cronograma:$action/${args.toString().hashCode()}"))
                    .putExtra("action", action).putExtra("args", args.toString())
            )
        )

    @SuppressLint("MissingPermission")
    private fun post(context: Context, id: Int, notification: NotificationCompat.Builder) {
        if (allowed(context)) NotificationManagerCompat.from(context).notify(id, notification.build())
    }

    private fun until(item: JSONObject) = "${item.getString("title")} until ${clock(item.getString("end"))}"

    private fun notice(context: Context, notice: JSONObject) {
        val type = notice.getString("type")
        val timer = type == "timer"
        if (if (timer) !timersOn(context) else !blocksOn(context)) return
        val title = notice.getString("title")
        val next = notice.optJSONObject("next")?.let { "Next: ${until(it)}" }.orEmpty()
        val builder = base(context, if (timer) "timers" else "blocks")
        when (type) {
            "timer" -> builder.setContentTitle("$title is over").setContentText(next.ifEmpty { null })
                .button(context, "Start next", "startNext")
                .button(context, "15 more minutes", "extendEvent", JSONObject().put("event_id", notice.getString("event_id")).put("minutes", 15))
            "appointment" -> builder.setContentTitle(title).setContentText("Until ${clock(notice.getString("end"))}")
            else -> {
                val session = JSONObject().put("session_id", notice.getString("session_id"))
                if (type == "ended") builder.setContentTitle("$title: time's up").setContentText(next.ifEmpty { null })
                else builder.setContentTitle("Now: $title").setContentText("Until ${clock(notice.getString("end"))}")
                builder.button(context, "Done", "done", session)
                    .button(context, "More time", "moreTime", session)
                    .button(context, "Didn't start", "didNotStart", session)
            }
        }
        prefs(context).edit().putString("notice_session", notice.optString("session_id")).apply()
        Log.i("CronoProof", "notify $type")
        post(context, NOTICE, builder)
    }

    /** A notification already answered, on a screen or on the phone's other buttons, goes away. */
    private fun takeDown(context: Context, alerts: JSONObject, acted: Boolean) {
        val session = prefs(context).getString("notice_session", null) ?: return
        val open = alerts.getJSONArray("open")
        val waiting = (0 until open.length()).any { open.getString(it) == session }
        // One with nothing to answer (a timer, an appointment) goes at the next button press
        if (if (session.isEmpty()) acted else !waiting) {
            NotificationManagerCompat.from(context).cancel(NOTICE)
            prefs(context).edit().remove("notice_session").apply()
        }
    }

    private fun countdown(context: Context, timer: JSONObject?) {
        if (timer == null || !timersOn(context)) return NotificationManagerCompat.from(context).cancel(TIMER)
        val end = Instant.parse(timer.getString("end")).toEpochMilli()
        post(
            context, TIMER,
            base(context, "running").setContentTitle(until(timer))
                .setOngoing(true).setOnlyAlertOnce(true).setAutoCancel(false)
                .setWhen(end).setShowWhen(true).setUsesChronometer(true).setChronometerCountDown(true)
                .setTimeoutAfter(maxOf(1000, end - System.currentTimeMillis()))
                .button(context, "Finish early", "adjustEvent", JSONObject().put("event_id", timer.getString("event_id")).put("minutes", 0))
        )
    }

    private fun morning(context: Context, morning: JSONObject?) {
        val first = morning?.optJSONObject("first") ?: return
        post(
            context, KICKOFF,
            base(context, "kickoff").setContentTitle(morning.getString("fullness"))
                .setContentText("First: ${first.getString("title")} at ${clock(first.getString("start"))}")
        )
    }

    /** After a button on a notification: what it did, and a way back for a minute. */
    fun answered(context: Context, change: Change?) {
        NotificationManagerCompat.from(context).cancel(NOTICE)
        if (change == null) return
        val moved = change.moved.firstOrNull()
        val builder = base(context, "answered").setContentTitle(change.label).setTimeoutAfter(60_000)
        if (moved != null) builder.setContentText("${moved.first} ${moved.second?.let { "moves to ${clock(it)}" } ?: "leaves the plan"}")
        if (change.undo.length() > 0) builder.button(context, "Undo", AlertReceiver.UNDO)
        post(context, ANSWERED, builder)
    }
}
