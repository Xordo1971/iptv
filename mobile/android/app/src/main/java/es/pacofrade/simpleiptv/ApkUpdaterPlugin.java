package es.pacofrade.simpleiptv;

import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Descarga el APK de la versión nueva y abre el instalador de Android. La primera vez Android pide
 * permiso para que SimpleIPTV pueda instalar apps; luego solo hay que confirmar la instalación.
 */
@CapacitorPlugin(name = "ApkUpdater")
public class ApkUpdaterPlugin extends Plugin {
    private File apk;

    @PluginMethod
    public void install(PluginCall call) {
        String url = call.getString("url");
        long size = call.getLong("size", 0L);
        if (url == null) { call.reject("Falta la dirección del APK"); return; }
        new Thread(() -> {
            try {
                apk = download(url, size);
                getActivity().runOnUiThread(() -> askPermissionOrInstall(call));
            } catch (Exception e) {
                call.reject("No se pudo descargar: " + e.getMessage());
            }
        }).start();
    }

    private File download(String url, long size) throws Exception {
        File dir = new File(getContext().getCacheDir(), "actualizacion");
        dir.mkdirs();
        File out = new File(dir, "SimpleIPTV.apk");
        File part = new File(dir, "SimpleIPTV.apk.part");
        HttpURLConnection c = null;
        // GitHub redirige a otro servidor: se siguen las redirecciones a mano (también entre http y https)
        for (int hops = 0; hops < 6; hops++) {
            c = (HttpURLConnection) new URL(url).openConnection();
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(20000);
            c.setReadTimeout(60000);
            int code = c.getResponseCode();
            if (code >= 300 && code < 400 && c.getHeaderField("Location") != null) {
                url = new URL(new URL(url), c.getHeaderField("Location")).toString();
                c.disconnect();
                continue;
            }
            if (code != 200) throw new Exception("HTTP " + code);
            break;
        }
        long total = size > 0 ? size : c.getContentLengthLong();
        long got = 0, lastEmit = 0;
        try (InputStream in = c.getInputStream(); FileOutputStream fo = new FileOutputStream(part)) {
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) {
                fo.write(buf, 0, n);
                got += n;
                long now = System.currentTimeMillis();
                if (total > 0 && now - lastEmit > 300) {
                    lastEmit = now;
                    JSObject ev = new JSObject();
                    ev.put("progress", (double) got / total);
                    notifyListeners("progress", ev);
                }
            }
        } finally { c.disconnect(); }
        if (total > 0 && got != total) throw new Exception("la descarga llegó incompleta");
        if (out.exists()) out.delete();
        if (!part.renameTo(out)) throw new Exception("no se pudo guardar");
        return out;
    }

    private boolean canInstall() {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.O || getContext().getPackageManager().canRequestPackageInstalls();
    }

    private void askPermissionOrInstall(PluginCall call) {
        if (canInstall()) { openInstaller(call); return; }
        Intent i = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getContext().getPackageName()));
        startActivityForResult(call, i, "onPermissionResult");
    }

    @ActivityCallback
    private void onPermissionResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (canInstall()) openInstaller(call);
        else call.reject("Para actualizar, permite que SimpleIPTV instale aplicaciones y vuelve a pulsar Actualizar.");
    }

    private void openInstaller(PluginCall call) {
        Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", apk);
        Intent i = new Intent(Intent.ACTION_VIEW);
        i.setDataAndType(uri, "application/vnd.android.package-archive");
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(i);
        call.resolve();
    }
}
