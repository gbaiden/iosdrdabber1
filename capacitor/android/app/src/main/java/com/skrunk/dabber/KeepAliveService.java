package com.skrunk.dabber;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

import androidx.core.app.NotificationCompat;

/**
 * Foreground service that keeps the app process alive while a rig is
 * connected (or auto-connect is waiting for it), so Bluetooth and the low
 * battery alert keep working with the app off screen. Android requires a
 * visible notification for this; it is silent and low priority.
 *
 * Started from JS through KeepAlivePlugin. It does no Bluetooth work itself:
 * the BLE plugin and the web code keep doing that, this only stops Android
 * from freezing or killing the process.
 */
public class KeepAliveService extends Service {
    static final String CHANNEL_ID = "rig_connection";
    static final int NOTIFICATION_ID = 4201;
    static final String EXTRA_TEXT = "text";

    static volatile boolean running = false;

    @Override
    public void onCreate() {
        super.onCreate();
        createChannel(this);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String text = intent != null ? intent.getStringExtra(EXTRA_TEXT) : null;
        Notification n = buildNotification(this, text);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE);
            } else {
                startForeground(NOTIFICATION_ID, n);
            }
            running = true;
        } catch (Exception e) {
            // Not allowed right now (e.g. started from the background on
            // Android 12+, or Bluetooth permission missing). Nothing to keep.
            running = false;
            stopSelf();
        }
        // If Android kills the process anyway, don't come back without the app.
        return START_NOT_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        // App swiped away: the web code and BLE link are gone with it.
        stopSelf();
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        running = false;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    static void createChannel(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = ctx.getSystemService(NotificationManager.class);
        if (nm == null || nm.getNotificationChannel(CHANNEL_ID) != null) return;
        NotificationChannel ch = new NotificationChannel(
            CHANNEL_ID, "Rig connection", NotificationManager.IMPORTANCE_LOW);
        ch.setDescription("Shown while the app stays connected to your rig in the background");
        ch.setShowBadge(false);
        nm.createNotificationChannel(ch);
    }

    static Notification buildNotification(Context ctx, String text) {
        Intent open = new Intent(ctx, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pi = PendingIntent.getActivity(
            ctx, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        return new NotificationCompat.Builder(ctx, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_notify)
            .setContentTitle(ctx.getString(R.string.app_name))
            .setContentText(text != null ? text : "Connected to your rig")
            .setContentIntent(pi)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .build();
    }

    /** Changes the notification text without restarting the service. */
    static void updateText(Context ctx, String text) {
        if (!running) return;
        NotificationManager nm = ctx.getSystemService(NotificationManager.class);
        if (nm != null) nm.notify(NOTIFICATION_ID, buildNotification(ctx, text));
    }
}
