package app.cronograma.mobile

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.json.JSONObject
import java.time.LocalDate
import java.time.YearMonth
import java.time.format.DateTimeFormatter
import java.util.Locale

private val WEEKDAYS_SHORT = listOf("M", "T", "W", "T", "F", "S", "S")
private val WEEKDAYS_FULL = listOf("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")
private val MONTH_HEADER_FMT = DateTimeFormatter.ofPattern("MMM yyyy", Locale.US)
private val SHEET_DATE_FMT = DateTimeFormatter.ofPattern("EEE, d MMM yyyy", Locale.US)

/** Builds the 35- or 42-day Mon..Sun date list for a calendar month. */
private fun calendarGridDates(ym: YearMonth): List<LocalDate> {
    val first = ym.atDay(1)
    val startOffset = first.dayOfWeek.value - 1 // Mon = 0 .. Sun = 6
    val totalWeeks = ((startOffset + ym.lengthOfMonth() + 6) / 7)
    val start = first.minusDays(startOffset.toLong())
    return (0 until totalWeeks * 7).map { start.plusDays(it.toLong()) }
}

/**
 * Native Month View:
 * - Fit-to-width by default: equal-height week rows filling the viewport, with
 *   wrappable task names and vertically scrollable day entries inside each cell.
 * - Expand/Wide toggle (⤢): horizontally scrollable 7-column web-style grid with
 *   nested tag-window containers, auto-scrolled to Today.
 * - Tap any day for a full nested detail sheet with "Open day" and "Pause day".
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MonthScreen(
    view: View,
    busy: Boolean,
    initialDate: LocalDate? = null,
    onOpenDay: (LocalDate) -> Unit,
    onEditTask: (String) -> Unit
) {
    val context = LocalContext.current
    val today = LocalDate.now()
    var displayedMonth by remember { mutableStateOf(YearMonth.from(initialDate ?: today)) }
    var wideMode by remember { mutableStateOf(false) }
    var selectedDate by remember { mutableStateOf<LocalDate?>(initialDate) }
    var fetchedDays by remember { mutableStateOf<Map<LocalDate, MonthDay>>(emptyMap()) }
    var loadingMonth by remember { mutableStateOf(false) }

    val gridDates = remember(displayedMonth) { calendarGridDates(displayedMonth) }
    val precomputed = remember(view.monthDays) { view.monthDays.associateBy { it.date } }

    // Fetch on-demand when browsing a month beyond the precomputed horizon
    LaunchedEffect(displayedMonth, view.monthDays) {
        val missing = gridDates.any { it !in precomputed }
        if (missing) {
            loadingMonth = true
            val loaded = runCatching {
                Day.loadMonth(context.applicationContext, displayedMonth.year, displayedMonth.monthValue)
            }.getOrDefault(emptyList())
            fetchedDays = loaded.associateBy { it.date }
            loadingMonth = false
        } else {
            fetchedDays = emptyMap()
        }
    }

    fun dayData(date: LocalDate): MonthDay =
        precomputed[date] ?: fetchedDays[date] ?: MonthDay(date = date)

    Column(Modifier.fillMaxSize()) {
        // Month navigation + Wide toggle toolbar
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            FilledTonalIconButton(
                onClick = { displayedMonth = displayedMonth.minusMonths(1) },
                modifier = Modifier.size(34.dp)
            ) { Text("◀", fontSize = 12.sp) }

            Text(
                displayedMonth.format(MONTH_HEADER_FMT),
                Modifier.weight(1f),
                textAlign = TextAlign.Center,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold
            )

            FilledTonalIconButton(
                onClick = { displayedMonth = displayedMonth.plusMonths(1) },
                modifier = Modifier.size(34.dp)
            ) { Text("▶", fontSize = 12.sp) }

            if (displayedMonth != YearMonth.from(today)) {
                TextButton(
                    onClick = { displayedMonth = YearMonth.from(today) },
                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 0.dp)
                ) { Text("Today", fontSize = 12.sp) }
            }

            FilledTonalButton(
                onClick = { wideMode = !wideMode },
                contentPadding = PaddingValues(horizontal = 10.dp, vertical = 0.dp),
                modifier = Modifier.height(34.dp)
            ) {
                Text(if (wideMode) "Fit" else "⤢ Wide", fontSize = 12.sp)
            }
        }

        if (loadingMonth) {
            LinearProgressIndicator(Modifier.fillMaxWidth().height(2.dp))
        }

        if (wideMode) {
            WideMonthGrid(
                displayedMonth = displayedMonth,
                gridDates = gridDates,
                today = today,
                dayData = ::dayData,
                onSelect = { selectedDate = it }
            )
        } else {
            FitMonthGrid(
                displayedMonth = displayedMonth,
                gridDates = gridDates,
                today = today,
                dayData = ::dayData,
                onSelect = { selectedDate = it }
            )
        }
    }

    val picked = selectedDate ?: return
    val info = dayData(picked)
    val inDayTimeline = view.days.any { it.date == picked }
    ModalBottomSheet(onDismissRequest = { selectedDate = null }) {
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState())
                .padding(start = 20.dp, end = 20.dp, bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(picked.format(SHEET_DATE_FMT), Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
                if (info.modeId != "normal") {
                    Surface(
                        shape = RoundedCornerShape(8.dp),
                        color = colorOf(info.modeColor, Color.Gray).copy(alpha = 0.22f)
                    ) {
                        Text(
                            "${info.modeIcon} ${info.modeLabel.ifEmpty { info.modeName }}",
                            Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                            style = MaterialTheme.typography.labelMedium,
                            color = if (info.isPaused) Muted else colorOf(info.modeColor, Color.White)
                        )
                    }
                }
            }

            Actions {
                if (inDayTimeline) {
                    Button(onClick = {
                        selectedDate = null
                        onOpenDay(picked)
                    }) { Text("Open day") }
                }
                if (info.isPaused) {
                    FilledTonalButton(
                        enabled = !busy,
                        onClick = {
                            selectedDate = null
                            Day.press(context, "unpauseDay", JSONObject().put("date", picked.toString()))
                        }
                    ) { Text("▶ Resume day") }
                } else {
                    FilledTonalButton(
                        enabled = !busy,
                        onClick = {
                            selectedDate = null
                            Day.press(context, "pauseDay", JSONObject().put("date", picked.toString()))
                        }
                    ) { Text("⏸ Pause day") }
                }
            }

            if (info.tagGroups.isEmpty() && info.looseItems.isEmpty()) {
                Text(
                    if (info.isPaused) "Paused day — flexible tasks shift around this date."
                    else "Nothing scheduled on this day.",
                    color = Muted
                )
            }

            // Nested tag-window containers (matching web month view)
            for (group in info.tagGroups) {
                val tagColor = colorOf(group.color, Color(0xFF3B82F6))
                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(10.dp),
                    color = tagColor.copy(alpha = 0.14f),
                    border = BorderStroke(1.dp, tagColor.copy(alpha = 0.7f))
                ) {
                    Column(Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text("🏷️ ${group.name}", color = tagColor, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold)
                        if (group.items.isEmpty()) {
                            Text("Reserved window", color = Muted, style = MaterialTheme.typography.bodySmall)
                        } else {
                            for (it in group.items) {
                                SheetTaskRow(it) {
                                    if (it.taskId.isNotEmpty()) {
                                        selectedDate = null
                                        onEditTask(it.taskId)
                                    }
                                }
                            }
                        }
                    }
                }
            }

            if (info.looseItems.isNotEmpty()) {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    for (it in info.looseItems) {
                        SheetTaskRow(it) {
                            if (it.taskId.isNotEmpty()) {
                                selectedDate = null
                                onEditTask(it.taskId)
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SheetTaskRow(item: MonthItem, onClick: () -> Unit) {
    val dotColor = colorOf(item.color, Color(0xFF6366F1))
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp))
            .background(MaterialTheme.colorScheme.surfaceContainerHigh)
            .clickable(onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        Box(Modifier.size(8.dp).clip(CircleShape).background(dotColor))
        Text(item.title, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
        if (item.start.isNotEmpty()) {
            Text(clock(item.start), color = Muted, style = MaterialTheme.typography.labelSmall)
        }
        if (item.locked) {
            Text("Fixed", color = Muted, style = MaterialTheme.typography.labelSmall)
        }
    }
}

/**
 * Default fit-to-width grid: 5–6 equal-height week rows fill the viewport so each day
 * cell scrolls its own wrappable task chips cleanly without gesture conflicts.
 */
@Composable
private fun FitMonthGrid(
    displayedMonth: YearMonth,
    gridDates: List<LocalDate>,
    today: LocalDate,
    dayData: (LocalDate) -> MonthDay,
    onSelect: (LocalDate) -> Unit
) {
    val weeks = remember(gridDates) { gridDates.chunked(7) }
    val borderColor = MaterialTheme.colorScheme.surfaceContainerHighest

    // Weekday header
    Row(
        Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceContainer).padding(vertical = 4.dp)
    ) {
        for (label in WEEKDAYS_SHORT) {
            Text(
                label, Modifier.weight(1f),
                textAlign = TextAlign.Center,
                style = MaterialTheme.typography.labelSmall,
                color = Muted,
                fontWeight = FontWeight.SemiBold
            )
        }
    }

    // Equal-height week rows filling the remaining screen height
    Column(Modifier.fillMaxSize()) {
        for (week in weeks) {
            Row(Modifier.fillMaxWidth().weight(1f)) {
                for (date in week) {
                    val info = dayData(date)
                    val isToday = date == today
                    val inMonth = date.month == displayedMonth.month
                    val cellBg = when {
                        info.isPaused -> Color(0xFF1F222C)
                        info.modeId != "normal" -> colorOf(info.modeColor, Color(0xFFF59E0B)).copy(alpha = 0.12f)
                        isToday -> MaterialTheme.colorScheme.primary.copy(alpha = 0.09f)
                        else -> MaterialTheme.colorScheme.surfaceContainerLow
                    }

                    Column(
                        Modifier.weight(1f).fillMaxHeight()
                            .background(cellBg)
                            .border(if (isToday) 1.5.dp else 0.5.dp, if (isToday) MaterialTheme.colorScheme.primary else borderColor)
                            .alpha(if (inMonth) 1f else 0.42f)
                            .clickable { onSelect(date) }
                            .padding(horizontal = 2.dp, vertical = 2.dp)
                    ) {
                        // Day number + optional mode/pause icon
                        Row(
                            Modifier.fillMaxWidth().padding(bottom = 2.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Box(
                                Modifier
                                    .clip(CircleShape)
                                    .background(if (isToday) MaterialTheme.colorScheme.primary else Color.Transparent)
                                    .padding(horizontal = if (isToday) 4.dp else 1.dp, vertical = 0.5.dp)
                            ) {
                                Text(
                                    date.dayOfMonth.toString(),
                                    fontSize = 10.sp,
                                    lineHeight = 11.sp,
                                    fontWeight = if (isToday) FontWeight.Bold else FontWeight.SemiBold,
                                    color = if (isToday) Color.White else MaterialTheme.colorScheme.onSurface
                                )
                            }
                            if (info.modeId != "normal") {
                                Text(info.modeIcon.ifEmpty { "⏸" }, fontSize = 8.sp, lineHeight = 9.sp)
                            }
                        }

                        // Vertically scrollable day entries with wrappable task names
                        val items = info.allItems
                        Column(
                            Modifier.fillMaxWidth().weight(1f).verticalScroll(rememberScrollState()),
                            verticalArrangement = Arrangement.spacedBy(2.dp)
                        ) {
                            if (info.isPaused && items.isEmpty()) {
                                Box(
                                    Modifier.fillMaxWidth().clip(RoundedCornerShape(3.dp))
                                        .background(Color(0xFF2B2E3B))
                                        .padding(horizontal = 2.dp, vertical = 1.dp)
                                ) {
                                    Text(
                                        info.modeLabel.ifEmpty { "Paused" },
                                        fontSize = 8.5.sp,
                                        lineHeight = 10.sp,
                                        color = Muted
                                    )
                                }
                            } else {
                                for (it in items) {
                                    val chipColor = colorOf(it.color, Color(0xFF6366F1))
                                    Row(
                                        Modifier.fillMaxWidth()
                                            .clip(RoundedCornerShape(3.dp))
                                            .background(chipColor.copy(alpha = 0.22f))
                                            .height(IntrinsicSize.Min)
                                    ) {
                                        Box(Modifier.width(2.dp).fillMaxHeight().background(chipColor))
                                        Text(
                                            it.title,
                                            Modifier.padding(horizontal = 2.5.dp, vertical = 1.dp),
                                            fontSize = 8.5.sp,
                                            lineHeight = 10.sp,
                                            color = MaterialTheme.colorScheme.onSurface,
                                            softWrap = true
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

/**
 * Wide web-style horizontally scrollable 7-column Mon..Sun grid with full nested
 * tag-window boxes, auto-scrolled to Today's column when opened.
 */
@Composable
private fun WideMonthGrid(
    displayedMonth: YearMonth,
    gridDates: List<LocalDate>,
    today: LocalDate,
    dayData: (LocalDate) -> MonthDay,
    onSelect: (LocalDate) -> Unit
) {
    val weeks = remember(gridDates) { gridDates.chunked(7) }
    val colWidth = 104.dp
    val hScroll = rememberScrollState()
    val density = LocalDensity.current
    val borderColor = MaterialTheme.colorScheme.surfaceContainerHighest

    LaunchedEffect(displayedMonth) {
        val targetCol = if (YearMonth.from(today) == displayedMonth) (today.dayOfWeek.value - 1) else 0
        val targetPx = with(density) { (colWidth * targetCol).roundToPx() }
        hScroll.scrollTo((targetPx - with(density) { 120.dp.roundToPx() }).coerceAtLeast(0))
    }

    Column(Modifier.fillMaxSize().horizontalScroll(hScroll)) {
        // Header row
        Row(Modifier.background(MaterialTheme.colorScheme.surfaceContainer).padding(vertical = 6.dp)) {
            for (label in WEEKDAYS_FULL) {
                Text(
                    label, Modifier.width(colWidth),
                    textAlign = TextAlign.Center,
                    style = MaterialTheme.typography.labelMedium,
                    color = Muted,
                    fontWeight = FontWeight.SemiBold
                )
            }
        }

        Column(Modifier.fillMaxHeight().verticalScroll(rememberScrollState())) {
            for (week in weeks) {
                Row(Modifier.height(IntrinsicSize.Min)) {
                    for (date in week) {
                        val info = dayData(date)
                        val isToday = date == today
                        val inMonth = date.month == displayedMonth.month
                        val cellBg = when {
                            info.isPaused -> Color(0xFF1F222C)
                            info.modeId != "normal" -> colorOf(info.modeColor, Color(0xFFF59E0B)).copy(alpha = 0.12f)
                            isToday -> MaterialTheme.colorScheme.primary.copy(alpha = 0.09f)
                            else -> MaterialTheme.colorScheme.surfaceContainerLow
                        }

                        Column(
                            Modifier.width(colWidth).fillMaxHeight().heightIn(min = 104.dp)
                                .background(cellBg)
                                .border(if (isToday) 1.5.dp else 0.5.dp, if (isToday) MaterialTheme.colorScheme.primary else borderColor)
                                .alpha(if (inMonth) 1f else 0.42f)
                                .clickable { onSelect(date) }
                                .padding(4.dp),
                            verticalArrangement = Arrangement.spacedBy(3.dp)
                        ) {
                            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                                Text(
                                    date.dayOfMonth.toString(),
                                    fontSize = 11.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    color = if (isToday) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface
                                )
                                if (isToday) {
                                    Box(Modifier.clip(RoundedCornerShape(3.dp)).background(MaterialTheme.colorScheme.primary).padding(horizontal = 4.dp, vertical = 1.dp)) {
                                        Text("TODAY", fontSize = 8.sp, color = Color.White, fontWeight = FontWeight.Bold)
                                    }
                                }
                            }

                            if (info.modeId != "normal") {
                                Box(
                                    Modifier.fillMaxWidth().clip(RoundedCornerShape(4.dp))
                                        .background(colorOf(info.modeColor, Color.Gray).copy(alpha = 0.22f))
                                        .padding(horizontal = 4.dp, vertical = 2.dp)
                                ) {
                                    Text(
                                        "${info.modeIcon} ${info.modeLabel.ifEmpty { info.modeName }}",
                                        fontSize = 9.sp,
                                        lineHeight = 11.sp,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        color = if (info.isPaused) Muted else colorOf(info.modeColor, Color.White)
                                    )
                                }
                            }

                            // Nested tag-window containers
                            for (group in info.tagGroups) {
                                val tagColor = colorOf(group.color, Color(0xFF3B82F6))
                                Column(
                                    Modifier.fillMaxWidth()
                                        .clip(RoundedCornerShape(4.dp))
                                        .background(tagColor.copy(alpha = 0.16f))
                                        .border(1.dp, tagColor.copy(alpha = 0.7f), RoundedCornerShape(4.dp))
                                        .padding(3.dp),
                                    verticalArrangement = Arrangement.spacedBy(2.dp)
                                ) {
                                    Text(
                                        "🏷️ ${group.name}",
                                        fontSize = 9.sp,
                                        lineHeight = 11.sp,
                                        fontWeight = FontWeight.Bold,
                                        color = tagColor,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis
                                    )
                                    for (it in group.items) {
                                        val dot = colorOf(it.color, tagColor)
                                        Row(
                                            Modifier.fillMaxWidth().clip(RoundedCornerShape(2.dp))
                                                .background(Color.White.copy(alpha = 0.06f))
                                                .padding(horizontal = 3.dp, vertical = 1.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(3.dp)
                                        ) {
                                            Box(Modifier.size(5.dp).clip(CircleShape).background(dot))
                                            Text(it.title, fontSize = 9.sp, lineHeight = 11.sp, softWrap = true)
                                        }
                                    }
                                }
                            }

                            // Loose / untagged / fixed tasks
                            for (it in info.looseItems) {
                                val dot = colorOf(it.color, Color(0xFF6366F1))
                                Row(
                                    Modifier.fillMaxWidth().clip(RoundedCornerShape(3.dp))
                                        .background(dot.copy(alpha = 0.18f))
                                        .padding(horizontal = 3.dp, vertical = 2.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(3.dp)
                                ) {
                                    Box(Modifier.size(5.dp).clip(CircleShape).background(dot))
                                    Text(it.title, fontSize = 9.sp, lineHeight = 11.sp, softWrap = true)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
