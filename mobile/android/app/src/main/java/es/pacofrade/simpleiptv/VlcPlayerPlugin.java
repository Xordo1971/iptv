package es.pacofrade.simpleiptv;

import android.content.Intent;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Abre el reproductor VLC a pantalla completa y devuelve a la interfaz dónde se quedó. */
@CapacitorPlugin(name = "VlcPlayer")
public class VlcPlayerPlugin extends Plugin {

    @Override
    public void load() {
        PlayerActivity.progressListener = (key, position, duration) -> {
            JSObject ev = new JSObject();
            ev.put("key", key);
            ev.put("position", position);
            ev.put("duration", duration);
            notifyListeners("progress", ev);
        };
    }

    @PluginMethod
    public void play(PluginCall call) {
        JSArray items = call.getArray("items");
        if (items == null || items.length() == 0) { call.reject("Nada que reproducir"); return; }
        Intent intent = new Intent(getContext(), PlayerActivity.class);
        intent.putExtra("items", items.toString());
        intent.putExtra("index", call.getInt("index", 0));
        intent.putExtra("start", call.getDouble("start", 0.0));
        intent.putExtra("userAgent", call.getString("userAgent", ""));
        startActivityForResult(call, intent, "onPlayerClosed");
    }

    @ActivityCallback
    private void onPlayerClosed(PluginCall call, ActivityResult result) {
        if (call == null) return;
        JSObject r = new JSObject();
        Intent data = result.getData();
        r.put("index", data != null ? data.getIntExtra("index", call.getInt("index", 0)) : call.getInt("index", 0));
        r.put("position", data != null ? data.getDoubleExtra("position", 0) : 0);
        r.put("duration", data != null ? data.getDoubleExtra("duration", 0) : 0);
        call.resolve(r);
    }
}
