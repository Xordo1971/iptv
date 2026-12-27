package es.pacofrade.simpleiptv;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.UUID;

/**
 * Descargas grandes (listas de películas y series, guía EPG): se guardan en un archivo temporal y la
 * interfaz lo lee directamente, en lugar de pasar decenas de MB por el puente entre Java y la web.
 */
@CapacitorPlugin(name = "NetFile")
public class NetFilePlugin extends Plugin {

    private File dir() {
        File d = new File(getContext().getCacheDir(), "red");
        d.mkdirs();
        return d;
    }

    @Override
    public void load() {
        // Restos de descargas anteriores
        File[] old = dir().listFiles();
        if (old != null) for (File f : old) f.delete();
    }

    @PluginMethod
    public void get(PluginCall call) {
        String url = call.getString("url");
        String ua = call.getString("userAgent", "");
        if (url == null) { call.reject("Falta la dirección"); return; }
        new Thread(() -> {
            File out = new File(dir(), UUID.randomUUID().toString());
            HttpURLConnection c = null;
            try {
                String u = url;
                for (int hops = 0; ; hops++) {
                    c = (HttpURLConnection) new URL(u).openConnection();
                    c.setInstanceFollowRedirects(false);
                    c.setConnectTimeout(20000);
                    c.setReadTimeout(120000);
                    if (ua != null && !ua.isEmpty()) c.setRequestProperty("User-Agent", ua);
                    c.setRequestProperty("Accept", "*/*");
                    int code = c.getResponseCode();
                    String loc = c.getHeaderField("Location");
                    if (code >= 300 && code < 400 && loc != null && hops < 8) {
                        u = new URL(new URL(u), loc).toString();
                        c.disconnect();
                        continue;
                    }
                    if (code < 200 || code >= 300) throw new Exception("HTTP " + code);
                    break;
                }
                long size = 0;
                try (InputStream in = c.getInputStream(); FileOutputStream fo = new FileOutputStream(out)) {
                    byte[] buf = new byte[128 * 1024];
                    int n;
                    while ((n = in.read(buf)) > 0) { fo.write(buf, 0, n); size += n; }
                }
                JSObject r = new JSObject();
                r.put("path", out.getAbsolutePath());
                r.put("size", size);
                call.resolve(r);
            } catch (Exception e) {
                out.delete();
                String m = e.getMessage();
                call.reject(e instanceof java.net.SocketTimeoutException ? "el servidor tarda demasiado en responder"
                        : e instanceof java.net.UnknownHostException ? "no se encuentra el servidor"
                        : (m != null ? m : e.toString()));
            } finally {
                if (c != null) c.disconnect();
            }
        }).start();
    }

    @PluginMethod
    public void remove(PluginCall call) {
        String path = call.getString("path", "");
        File f = new File(path);
        // Solo archivos de la carpeta de descargas temporales
        if (f.getParentFile() != null && f.getParentFile().equals(dir())) f.delete();
        call.resolve();
    }
}
