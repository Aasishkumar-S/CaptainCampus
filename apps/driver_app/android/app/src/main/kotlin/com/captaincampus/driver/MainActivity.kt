package com.captaincampus.driver

import android.content.Intent
import android.os.Build
import android.os.SystemClock
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.EventChannel
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {
    private var visible = false

    override fun onResume() { super.onResume(); visible = true }
    override fun onPause() { visible = false; super.onPause() }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        val messenger = flutterEngine.dartExecutor.binaryMessenger
        EventChannel(messenger, "captain.driver/location-events").setStreamHandler(object : EventChannel.StreamHandler {
            override fun onListen(arguments: Any?, events: EventChannel.EventSink) { TrackingLocationService.events = events }
            override fun onCancel(arguments: Any?) { stopLocation(); TrackingLocationService.events = null }
        })
        MethodChannel(messenger, "captain.driver/location").setMethodCallHandler { call, result ->
            val duration = call.argument<Number>("leaseMs")?.toLong() ?: 0L
            val generation = call.argument<Number>("generation")?.toLong() ?: 0L
            when (call.method) {
                "ready" -> result.success(visible && TrackingLocationService.ready(this))
                "start" -> {
                    if (!visible || duration !in 1L..60_000L || generation <= 0L || !TrackingLocationService.ready(this)) {
                        result.error("NOT_READY", "Open the app and enable precise location and notifications.", null)
                    } else {
                        try {
                            TrackingLocationService.pendingDeadline = SystemClock.elapsedRealtime() + duration
                            TrackingLocationService.pendingGeneration = generation
                            val intent = Intent(this, TrackingLocationService::class.java).setAction(TrackingLocationService.START)
                            if (Build.VERSION.SDK_INT >= 26) startForegroundService(intent) else startService(intent)
                            result.success(null)
                        } catch (_: Exception) {
                            stopLocation()
                            result.error("START_FAILED", "Unable to start visible tracking.", null)
                        }
                    }
                }
                "renew" -> result.success(TrackingLocationService.active?.renew(duration, generation) == true)
                "stop" -> { stopLocation(); result.success(null) }
                else -> result.notImplemented()
            }
        }
    }

    private fun stopLocation() {
        TrackingLocationService.pendingDeadline = 0L
        TrackingLocationService.pendingGeneration = 0L
        TrackingLocationService.active?.halt("stopped", false)
        stopService(Intent(this, TrackingLocationService::class.java))
    }

    override fun cleanUpFlutterEngine(flutterEngine: FlutterEngine) {
        stopLocation()
        TrackingLocationService.events = null
        super.cleanUpFlutterEngine(flutterEngine)
    }
}
