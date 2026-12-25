package com.captaincampus.driver

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.location.LocationRequest
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import io.flutter.plugin.common.EventChannel

/** Owns the location lifetime independently of Dart. No credentials or locations are persisted. */
class TrackingLocationService : Service(), LocationListener {
    companion object {
        const val START = "captain.driver.START"
        private const val STOP = "captain.driver.EMERGENCY_STOP"
        private const val CHANNEL = "driver_active_tracking"
        private const val NOTIFICATION_ID = 4101
        var events: EventChannel.EventSink? = null
        var pendingDeadline = 0L
        var pendingGeneration = 0L
        var active: TrackingLocationService? = null
        fun ready(context: Context): Boolean {
            val notifications = context.getSystemService(NotificationManager::class.java)
            val location = context.getSystemService(LocationManager::class.java)
            return context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED &&
                (Build.VERSION.SDK_INT < 24 || notifications.areNotificationsEnabled()) &&
                (Build.VERSION.SDK_INT < 26 || notifications.getNotificationChannel(CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE) &&
                (Build.VERSION.SDK_INT < 33 || context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) &&
                location.isProviderEnabled(LocationManager.GPS_PROVIDER)
        }
    }

    private val handler = Handler(Looper.getMainLooper())
    private lateinit var manager: LocationManager
    private var deadline = 0L
    private var generation = 0L
    private var collecting = false
    private var lock: PowerManager.WakeLock? = null
    private val watchdog = object : Runnable {
        override fun run() {
            if (!collecting) return
            if (SystemClock.elapsedRealtime() >= deadline) halt("lease_expired")
            else if (!ready(this@TrackingLocationService)) halt("permission_or_gps_lost")
            else handler.postDelayed(this, 500)
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == STOP) {
            halt("emergency_stop")
            return START_NOT_STICKY
        }
        val requested = pendingDeadline
        generation = pendingGeneration
        pendingDeadline = 0L
        pendingGeneration = 0L
        if (intent?.action != START || generation <= 0L || requested <= SystemClock.elapsedRealtime() || !ready(this) || events == null) {
            halt("tracking_not_ready")
            return START_NOT_STICKY
        }
        try {
            manager = getSystemService(LocationManager::class.java)
            deadline = requested
            startForeground(NOTIFICATION_ID, notification())
            collecting = true
            active = this
            holdWakeLock()
            requestGps()
            handler.post(watchdog)
            events?.success(mapOf("type" to "started", "generation" to generation))
        } catch (_: Exception) {
            halt("tracking_not_ready")
        }
        return START_NOT_STICKY
    }

    fun renew(duration: Long, expectedGeneration: Long): Boolean {
        if (generation != expectedGeneration) return false
        val now = SystemClock.elapsedRealtime()
        if (!collecting || now >= deadline || duration !in 1L..60_000L || !ready(this)) {
            halt("lease_expired")
            return false
        }
        deadline = now + duration
        try {
            holdWakeLock()
            // Android 12+ independently expires the provider request even if a UI/platform thread stalls.
            if (Build.VERSION.SDK_INT >= 31) requestGps()
        } catch (_: Exception) {
            halt("permission_or_gps_lost")
            return false
        }
        return true
    }

    private fun requestGps() {
        if (Build.VERSION.SDK_INT >= 31) {
            val request = LocationRequest.Builder(5_000L)
                .setQuality(LocationRequest.QUALITY_HIGH_ACCURACY)
                .setMinUpdateIntervalMillis(5_000L)
                .setDurationMillis((deadline - SystemClock.elapsedRealtime()).coerceAtLeast(1L))
                .build()
            manager.requestLocationUpdates(LocationManager.GPS_PROVIDER, request, mainExecutor, this)
        } else {
            manager.requestLocationUpdates(LocationManager.GPS_PROVIDER, 5_000L, 0f, this, Looper.getMainLooper())
        }
    }

    private fun holdWakeLock() {
        lock?.let { if (it.isHeld) it.release() }
        lock = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "CaptainCampus:DriverTracking").apply {
            setReferenceCounted(false)
            acquire((deadline - SystemClock.elapsedRealtime()).coerceIn(1L, 60_000L))
        }
    }

    private fun notification(): Notification {
        val notifications = getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= 26) notifications.createNotificationChannel(NotificationChannel(CHANNEL, "Active bus tracking", NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(this, 1, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val stop = PendingIntent.getService(this, 2, Intent(this, TrackingLocationService::class.java).setAction(STOP), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        @Suppress("DEPRECATION")
        val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, CHANNEL) else Notification.Builder(this)
        if (Build.VERSION.SDK_INT >= 31) builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
        return builder.setSmallIcon(android.R.drawable.ic_menu_mylocation).setContentTitle("Captain Campus Driver")
            .setContentText("Sharing bus location during your active trip").setOngoing(true).setContentIntent(open)
            .setDeleteIntent(stop)
            .addAction(Notification.Action.Builder(null, "Emergency stop", stop).build()).build()
    }

    override fun onLocationChanged(location: Location) {
        if (!collecting) return
        if (SystemClock.elapsedRealtime() >= deadline || !ready(this)) { halt("authorization_or_permission_lost"); return }
        val age = SystemClock.elapsedRealtimeNanos() - location.elapsedRealtimeNanos
        @Suppress("DEPRECATION")
        val mocked = if (Build.VERSION.SDK_INT >= 31) location.isMock else location.isFromMockProvider
        val debug = (applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0
        if (age !in 0L..5_000_000_000L || (mocked && !debug) || !location.hasAccuracy()) return
        events?.success(mapOf("type" to "location", "generation" to generation, "latitude" to location.latitude, "longitude" to location.longitude,
            "accuracy" to location.accuracy.toDouble(), "timestamp" to location.time,
            "speed" to if (location.hasSpeed()) location.speed.toDouble() else null,
            "speedAccuracy" to if (Build.VERSION.SDK_INT >= 26 && location.hasSpeedAccuracy()) location.speedAccuracyMetersPerSecond.toDouble() else null))
    }

    override fun onProviderDisabled(provider: String) { halt("gps_disabled") }
    override fun onProviderEnabled(provider: String) {}
    @Deprecated("Legacy LocationListener callback") override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}

    fun halt(reason: String, emit: Boolean = true) {
        collecting = false
        deadline = 0L
        pendingDeadline = 0L
        pendingGeneration = 0L
        handler.removeCallbacks(watchdog)
        if (::manager.isInitialized) try { manager.removeUpdates(this) } catch (_: SecurityException) { /* Permission was revoked. */ }
        lock?.let { if (it.isHeld) it.release() }
        lock = null
        if (active === this) active = null
        @Suppress("DEPRECATION")
        stopForeground(true)
        if (emit) events?.success(mapOf("type" to "stopped", "reason" to reason, "generation" to generation))
        stopSelf()
    }

    override fun onTaskRemoved(rootIntent: Intent?) { halt("task_removed"); super.onTaskRemoved(rootIntent) }
    override fun onDestroy() { if (collecting) halt("service_destroyed"); super.onDestroy() }
}
