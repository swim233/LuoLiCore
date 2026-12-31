package dev.luoli.app.core

import android.Manifest.permission.ACCESS_BACKGROUND_LOCATION
import android.Manifest.permission.ACCESS_FINE_LOCATION
import android.annotation.SuppressLint
import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.location.Location
import android.location.LocationManager
import android.net.ConnectivityManager
import android.os.PowerManager
import android.os.SystemClock
import android.provider.Settings
import com.google.android.gms.location.CurrentLocationRequest
import com.google.android.gms.location.LocationListener
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import com.google.android.gms.tasks.CancellationTokenSource
import dev.luoli.app.dev.minuteOf
import dev.luoli.data.Fence
import dev.luoli.data.Fix
import dev.luoli.data.Phone
import dev.luoli.data.Stamp
import java.io.File
import java.util.concurrent.Executor
import kotlin.coroutines.resume
import kotlin.time.Duration
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Duration.Companion.nanoseconds
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.suspendCancellableCoroutine

/**
 * 位置上报用到的手机：钟、权限、取位置、闹钟、不让手机睡着、Wi-Fi、围栏。没有一样会抛错，也不记坐标。
 * 连的 Wi-Fi 变了叫一声 [onWifi]，看完了要调给它的那个
 */
class AndroidPhone(private val context: Context, private val keeper: Keeper, private val onWifi: (done: () -> Unit) -> Unit) : Phone {
    private val alarms = context.getSystemService(AlarmManager::class.java)
    private val power = context.getSystemService(PowerManager::class.java)
    private val locations = context.getSystemService(LocationManager::class.java)
    private val google by lazy { LocationServices.getFusedLocationProviderClient(context) }

    override val folder: File get() = context.noBackupFilesDir
    override val diary: File? get() = context.getExternalFilesDir("reports")
    override val minute: Duration get() = minuteOf(context)

    override fun now() =
        Stamp(Settings.Global.getInt(context.contentResolver, Settings.Global.BOOT_COUNT, 0), SystemClock.elapsedRealtime(), System.currentTimeMillis())

    override fun awake() = SystemClock.uptimeMillis().milliseconds

    override fun allowed() = context.holds(ACCESS_FINE_LOCATION) && context.holds(ACCESS_BACKGROUND_LOCATION)

    override fun locatable() = locations.isLocationEnabled

    @SuppressLint("MissingPermission") // 没有权限时抛出的异常当没取到
    override suspend fun locate(quick: Boolean): Fix? = suspendCancellableCoroutine { waiting ->
        fun got(location: Location?) {
            if (waiting.isActive) waiting.resume(location?.takeIf { it.hasAccuracy() }?.toFix())
        }
        try {
            if (quick) {
                // 头一个到的就要，不等它变准
                val request = LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, 0).setWaitForAccurateLocation(false)
                    .setMaxUpdateAgeMillis(0).setMaxUpdates(1).build()
                val listener = LocationListener(::got)
                waiting.invokeOnCancellation { google.removeLocationUpdates(listener) }
                google.requestLocationUpdates(request, Executor(Runnable::run), listener).addOnFailureListener { got(null) }
            } else {
                val request = CurrentLocationRequest.Builder().setPriority(Priority.PRIORITY_HIGH_ACCURACY).setMaxUpdateAgeMillis(0).build()
                val stop = CancellationTokenSource()
                waiting.invokeOnCancellation { stop.cancel() }
                google.getCurrentLocation(request, stop.token).addOnSuccessListener(::got).addOnFailureListener { got(null) }
            }
        } catch (_: RuntimeException) {
            got(null)
        }
    }

    @SuppressLint("ScheduleExactAlarm") // 不声明精确闹钟的权限：忽略了电池优化就能用，没有时退回不精确的
    override fun keep(at: Duration) {
        keeper.want(Why.LOCATION, true)
        val due = at.inWholeMilliseconds
        val exact = alarms.canScheduleExactAlarms() && try {
            alarms.setExactAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, due, alarm)
            true
        } catch (_: SecurityException) {
            false // 刚问完就不让了
        }
        // 不精确的，手机休眠时最多会晚「离到点还有多久」的 75%。每次被叫醒都重新约，能用精确的了就换回去
        if (!exact) alarms.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, due, alarm)
    }

    override fun rest() {
        alarms.cancel(alarm)
        keeper.want(Why.LOCATION, false)
    }

    private val alarm: PendingIntent
        get() = PendingIntent.getBroadcast(context, 0, Intent(context, WakeReceiver::class.java), PendingIntent.FLAG_IMMUTABLE)

    override fun hold(): AutoCloseable {
        val lock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "luoli:report")
        // 万一没有放开，过几分钟也会自己放开
        lock.acquire(5.minutes.inWholeMilliseconds)
        return AutoCloseable { if (lock.isHeld) lock.release() }
    }

    // 系统只在叫的那一刻不睡，看完以前要自己撑着
    private val watch = WifiWatch(context.getSystemService(ConnectivityManager::class.java)) { hold().let { onWifi(it::close) } }
    override val wifi: StateFlow<List<String?>?> get() = watch.names
    override fun watch(on: Boolean, again: Boolean) = watch.watch(on, again)
    override suspend fun joined() = watch.name()

    private val fences = Fences(context)
    override suspend fun fence(fences: List<Fence>) = this.fences.set(fences)
    override fun unfence() = fences.clear()
}

internal fun Location.toFix() =
    Fix(latitude, longitude, accuracy.toDouble(), (SystemClock.elapsedRealtimeNanos() - elapsedRealtimeNanos).coerceAtLeast(0).nanoseconds)
