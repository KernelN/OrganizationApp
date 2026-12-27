package app.cronograma.mobile

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob

/** For work that should finish even if the screen that started it closes. */
val ProofScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
