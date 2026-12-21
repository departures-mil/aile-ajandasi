package com.ajandam.app;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.widget.RemoteViews;
import java.util.Calendar;
import java.util.Iterator;
import org.json.JSONObject;

public final class TodayWidget extends AppWidgetProvider {
    static final String QUICK_TASK = "com.ajandam.app.QUICK_TASK";

    @Override public void onUpdate(Context context, AppWidgetManager manager, int[] ids) {
        refresh(context);
    }

    static void refresh(Context context) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        ComponentName component = new ComponentName(context, TodayWidget.class);
        if (manager.getAppWidgetIds(component).length == 0) return;
        int count = countTasks(Store.readText(Store.dataFile(context)));
        RemoteViews view = new RemoteViews(context.getPackageName(), R.layout.widget_today);
        view.setTextViewText(R.id.widget_count, context.getResources().getQuantityString(R.plurals.widget_task_count, count, count));
        Intent open = new Intent(context, MainActivity.class);
        Intent add = new Intent(context, MainActivity.class).setAction(QUICK_TASK);
        int flags = PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT;
        view.setOnClickPendingIntent(R.id.widget_heading, PendingIntent.getActivity(context, 0, open, flags));
        view.setOnClickPendingIntent(R.id.widget_count, PendingIntent.getActivity(context, 0, open, flags));
        view.setOnClickPendingIntent(R.id.widget_add, PendingIntent.getActivity(context, 1, add, flags));
        manager.updateAppWidget(component, view);
    }

    private static int countTasks(String source) {
        if (source == null || source.isEmpty()) return 0;
        Calendar calendar = Calendar.getInstance();
        calendar.set(Calendar.HOUR_OF_DAY, 0);
        calendar.set(Calendar.MINUTE, 0);
        calendar.set(Calendar.SECOND, 0);
        calendar.set(Calendar.MILLISECOND, 0);
        long start = calendar.getTimeInMillis();
        calendar.add(Calendar.DAY_OF_MONTH, 1);
        long end = calendar.getTimeInMillis();
        int count = 0;
        try {
            JSONObject docs = new JSONObject(source).optJSONObject("docs");
            if (docs == null) return 0;
            Iterator<String> keys = docs.keys();
            while (keys.hasNext()) {
                JSONObject task = docs.optJSONObject(keys.next());
                if (task == null || !"task".equals(task.optString("kind")) || task.optBoolean("done")) continue;
                long due = task.optLong("when", 0);
                if (due >= start && due < end) count++;
            }
        } catch (org.json.JSONException ignored) { return 0; }
        return count;
    }
}
