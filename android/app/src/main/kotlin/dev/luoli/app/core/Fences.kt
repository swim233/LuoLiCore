package dev.luoli.app.core

import android.annotation.SuppressLint
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.google.android.gms.location.Geofence
import com.google.android.gms.location.GeofencingEvent
import com.google.android.gms.location.GeofencingRequest
import com.google.android.gms.location.LocationServices
import dev.luoli.data.Fence
import dev.luoli.data.Wake
import kotlin.coroutines.resume
import kotlinx.coroutines.suspendCancellableCoroutine

/** Google 的地理围栏。登记着的在它那里，进程没了也在；进出了叫 [FenceReceiver] */
internal class Fences(private val context: Context) {
    private val google by lazy { LocationServices.getGeofencingClient(context) }

    /** 换成这些，登记上了返回 true */
    @SuppressLint("MissingPermission") // 没有权限时当没登记上
    suspend fun set(fences: List<Fence>): Boolean = suspendCancellableCoroutine { waiting ->
        fun done(ok: Boolean) {
            if (waiting.isActive) waiting.resume(ok)
        }
        val request = GeofencingRequest.Builder()
            // 登记完不要它马上报现在在里还是在外：分不清是不是刚进来的，由我们自己取一次位置
            .setInitialTrigger(0)
            .addGeofences(fences.map(::geofence))
            .build()
        try {
            val intent = intent()!!
            // 先去掉原来的：不再要的那几个，光登记新的换不掉
            google.removeGeofences(intent).addOnCompleteListener {
                if (!waiting.isActive) return@addOnCompleteListener
                try {
                    google.addGeofences(request, intent).addOnCompleteListener { done(it.isSuccessful) }
                } catch (_: RuntimeException) {
                    done(false)
                }
            }
        } catch (_: RuntimeException) {
            done(false)
        }
    }

    private fun geofence(fence: Fence) = Geofence.Builder()
        .setRequestId(fence.id)
        .setCircularRegion(fence.latitude, fence.longitude, fence.radius.toFloat())
        .setExpirationDuration(Geofence.NEVER_EXPIRE)
        .setTransitionTypes(Geofence.GEOFENCE_TRANSITION_ENTER or Geofence.GEOFENCE_TRANSITION_EXIT)
        .build()

    fun clear() {
        val intent = intent(PendingIntent.FLAG_NO_CREATE) ?: return
        try {
            google.removeGeofences(intent)
        } catch (_: RuntimeException) {
        }
        intent.cancel()
    }

    /** 须是可变的：定位库要往里填是哪几个围栏 */
    private fun intent(flag: Int = 0): PendingIntent? =
        PendingIntent.getBroadcast(context, 0, Intent(context, FenceReceiver::class.java), PendingIntent.FLAG_MUTABLE or flag)
}

/** 围栏有动静。进程可能就是被它叫起来的 */
class FenceReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val app = context.applicationContext as App
        val event = GeofencingEvent.fromIntent(intent) ?: return
        val reporter = app.reporter ?: return
        if (event.hasError()) {
            // 多半是系统的定位被关掉了，登记过的随之作废
            reporter.unfenced()
        } else {
            val leave = event.geofenceTransition == Geofence.GEOFENCE_TRANSITION_EXIT
            reporter.crossed(leave, event.triggeringGeofences.orEmpty().map { it.requestId }, event.triggeringLocation?.toFix())
        }
        app.woken(Wake.FENCE, goAsync()::finish)
    }
}
