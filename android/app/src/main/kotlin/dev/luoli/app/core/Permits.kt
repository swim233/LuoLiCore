package dev.luoli.app.core

import android.Manifest.permission.ACCESS_BACKGROUND_LOCATION
import android.Manifest.permission.ACCESS_COARSE_LOCATION
import android.Manifest.permission.ACCESS_FINE_LOCATION
import android.Manifest.permission.POST_NOTIFICATIONS
import android.annotation.SuppressLint
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.PowerManager
import android.provider.Settings

/** 位置上报要系统给的几样，照打开时问的次序。[PAGE] 是系统里这个 app 的位置权限页，别的是系统的框 */
enum class Want { LOCATION, PAGE, BATTERY, NOTICE }

/** 系统此刻给了哪些。[some] 是给过位置权限，不管给到哪一步；[location] 是给够了：始终允许，而且是精确的 */
data class Has(val some: Boolean, val location: Boolean, val battery: Boolean, val notice: Boolean)

interface Permits {
    fun has(): Has

    /** 系统的框、页面会盖在上面，给没给等回来以后再看 [has] */
    fun ask(from: Activity, want: Want)
}

fun Context.holds(permission: String) = checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

class SystemPermits(private val context: Context) : Permits {
    override fun has(): Has {
        val fine = context.holds(ACCESS_FINE_LOCATION)
        return Has(
            some = fine || context.holds(ACCESS_COARSE_LOCATION),
            location = fine && context.holds(ACCESS_BACKGROUND_LOCATION),
            battery = context.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(context.packageName),
            notice = context.holds(POST_NOTIFICATIONS),
        )
    }

    @SuppressLint("BatteryLife") // 不上架，只装在用户自己的手机上
    override fun ask(from: Activity, want: Want) {
        val me = Uri.fromParts("package", context.packageName, null)
        when (want) {
            Want.LOCATION -> from.requestPermissions(arrayOf(ACCESS_FINE_LOCATION, ACCESS_COARSE_LOCATION), 0)
            // 要「始终允许」，系统会直接打开位置权限那一页。它不肯问的（没给过位置、以后不再询问、「始终」还在只是关了精确位置），
            // 要了也没有反应，去 app 的详情页，在那里多点两下
            Want.PAGE -> if (has().some && from.shouldShowRequestPermissionRationale(ACCESS_BACKGROUND_LOCATION)) from.requestPermissions(arrayOf(ACCESS_BACKGROUND_LOCATION), 0)
            else from.open(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, me)
            Want.BATTERY -> from.open(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, me)
            Want.NOTICE -> from.requestPermissions(arrayOf(POST_NOTIFICATIONS), 0)
        }
    }

    private fun Activity.open(action: String, uri: Uri) = try {
        startActivity(Intent(action, uri))
    } catch (_: ActivityNotFoundException) {
    }
}
