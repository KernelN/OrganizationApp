package app.cronograma.mobile

import org.json.JSONObject
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/** What the widget and the first screen say, from the engine's last run. */
data class Summary(val title: String, val detail: String, val next: String)

private val TIME = DateTimeFormatter.ofPattern("HH:mm").withZone(ZoneId.systemDefault())
private fun time(iso: String) = TIME.format(Instant.parse(iso))

fun summaryOf(record: Record?): Summary {
    val data = record?.json() ?: return Summary("Open Cronograma", "", "")
    val current: JSONObject? = data.optJSONObject("current")
    val next: JSONObject? = data.optJSONObject("next")
    return Summary(
        title = current?.getString("title") ?: next?.let { "Free until ${time(it.getString("start"))}" } ?: "Nothing else planned today",
        detail = current?.let { "until ${time(it.getString("end"))}" } ?: "",
        next = next?.let { "Next: ${it.getString("title")} at ${time(it.getString("start"))}" } ?: ""
    )
}
