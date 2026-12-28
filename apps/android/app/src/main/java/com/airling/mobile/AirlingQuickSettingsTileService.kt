package com.airling.mobile

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import androidx.core.content.ContextCompat

class AirlingQuickSettingsTileService : TileService() {
    override fun onStartListening() {
        super.onStartListening()
        refreshTileState()
    }

    override fun onClick() {
        super.onClick()
        val running = isAirlingRunning()
        if (running) {
            stopService(Intent(this, AirlingBackgroundService::class.java))
            qsTile.state = Tile.STATE_INACTIVE
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) qsTile.subtitle = "Paused"
        } else {
            qsTile.state = Tile.STATE_UNAVAILABLE
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) qsTile.subtitle = "Starting…"
            ContextCompat.startForegroundService(this, Intent(this, AirlingBackgroundService::class.java))
        }
        qsTile.updateTile()
    }

    private fun isAirlingRunning(): Boolean =
        AirlingBackgroundService.server?.isRunning() == true && AirlingBackgroundService.port in 1..65535

    private fun refreshTileState() {
        val running = isAirlingRunning()
        qsTile.state = if (running) Tile.STATE_ACTIVE else Tile.STATE_INACTIVE
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            qsTile.subtitle = if (running) "Connected" else "Paused"
        }
        qsTile.updateTile()
    }

    companion object {
        internal fun requestRefresh(context: Context) {
            try {
                TileService.requestListeningState(context, ComponentName(context, AirlingQuickSettingsTileService::class.java))
            } catch (_: Exception) {
                // The system refreshes the tile the next time its panel is opened.
            }
        }
    }
}
