package es.pacofrade.simpleiptv;

import android.annotation.SuppressLint;
import android.app.AlertDialog;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.GestureDetector;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.ProgressBar;
import android.widget.SeekBar;
import android.widget.TextView;

import androidx.activity.OnBackPressedCallback;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import org.json.JSONArray;
import org.json.JSONObject;
import org.videolan.libvlc.LibVLC;
import org.videolan.libvlc.Media;
import org.videolan.libvlc.MediaPlayer;
import org.videolan.libvlc.util.VLCVideoLayout;

import java.util.ArrayList;
import java.util.Locale;

/**
 * Reproductor a pantalla completa con libVLC: reproduce casi cualquier formato (MPEG-TS, HLS, MKV,
 * AC3, MPEG-2…). En directo se cambia de canal con ↑↓ del mando, deslizando o con los botones;
 * en películas y episodios se avanza con ←→ y la barra de progreso.
 *
 * Extras de entrada: "items" (JSON [{key, name, url, live, group}]), "index", "start" (segundos), "userAgent".
 * Resultado: "index" (último elemento visto), "position" y "duration" (segundos).
 */
public class PlayerActivity extends AppCompatActivity {
    static final String TAG = "SimpleIPTVPlayer";

    /** El plugin escucha aquí el progreso para guardarlo aunque Android cierre la app. */
    interface ProgressListener { void onProgress(String key, double position, double duration); }
    static ProgressListener progressListener;

    private static final String[] SCALE_LABELS = { "Ajustar", "Rellenar", "16:9", "4:3" };
    private static final MediaPlayer.ScaleType[] SCALES = {
        MediaPlayer.ScaleType.SURFACE_BEST_FIT, MediaPlayer.ScaleType.SURFACE_FILL,
        MediaPlayer.ScaleType.SURFACE_16_9, MediaPlayer.ScaleType.SURFACE_4_3,
    };

    private final Handler ui = new Handler(Looper.getMainLooper());
    private LibVLC libVLC;
    private MediaPlayer player;
    private VLCVideoLayout videoLayout;
    private View controls, seekRow;
    private TextView title, subtitle, time, duration, error, zap;
    private ProgressBar spinner;
    private SeekBar seek;
    private Button playPause, prevBtn, nextBtn, rewBtn, fwdBtn, audioBtn, subsBtn, aspectBtn;

    private final ArrayList<JSONObject> items = new ArrayList<>();
    private int index;
    private String userAgent;
    private long startMs;
    private long lengthMs, lastTimeMs, lastReportMs;
    private boolean seeking, stopped, attached;
    private int retries, scale;

    private final Runnable hideControls = () -> setControlsVisible(false);
    private final Runnable hideZap = () -> zap.setVisibility(View.GONE);

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        setContentView(R.layout.activity_player);
        immersive();

        Intent in = getIntent();
        try {
            JSONArray arr = new JSONArray(in.getStringExtra("items"));
            for (int i = 0; i < arr.length(); i++) items.add(arr.getJSONObject(i));
        } catch (Exception e) {
            Log.e(TAG, "items no válidos", e);
        }
        if (items.isEmpty()) { finish(); return; }
        index = Math.max(0, Math.min(items.size() - 1, in.getIntExtra("index", 0)));
        startMs = (long) (in.getDoubleExtra("start", 0) * 1000);
        userAgent = in.getStringExtra("userAgent");

        videoLayout = findViewById(R.id.video);
        controls = findViewById(R.id.controls);
        seekRow = findViewById(R.id.seekRow);
        title = findViewById(R.id.title);
        subtitle = findViewById(R.id.subtitle);
        time = findViewById(R.id.time);
        duration = findViewById(R.id.duration);
        error = findViewById(R.id.error);
        zap = findViewById(R.id.zap);
        spinner = findViewById(R.id.spinner);
        seek = findViewById(R.id.seek);
        playPause = findViewById(R.id.playPause);
        prevBtn = findViewById(R.id.prev);
        nextBtn = findViewById(R.id.next);
        rewBtn = findViewById(R.id.rew);
        fwdBtn = findViewById(R.id.fwd);
        audioBtn = findViewById(R.id.audio);
        subsBtn = findViewById(R.id.subs);
        aspectBtn = findViewById(R.id.aspect);

        ArrayList<String> opts = new ArrayList<>();
        opts.add("--network-caching=2000");
        opts.add("--live-caching=2000");
        opts.add("--http-reconnect");
        opts.add("--audio-time-stretch");
        opts.add("--avcodec-skiploopfilter=1");
        libVLC = new LibVLC(this, opts);
        player = new MediaPlayer(libVLC);
        player.setEventListener(this::onVlcEvent);

        findViewById(R.id.back).setOnClickListener(v -> finishWithResult());
        playPause.setOnClickListener(v -> { togglePlay(); poke(); });
        rewBtn.setOnClickListener(v -> { seekBy(-10000); poke(); });
        fwdBtn.setOnClickListener(v -> { seekBy(10000); poke(); });
        prevBtn.setOnClickListener(v -> { zapBy(-1); poke(); });
        nextBtn.setOnClickListener(v -> { zapBy(1); poke(); });
        audioBtn.setOnClickListener(v -> chooseTrack(false));
        subsBtn.setOnClickListener(v -> chooseTrack(true));
        aspectBtn.setOnClickListener(v -> {
            scale = (scale + 1) % SCALES.length;
            player.setVideoScale(SCALES[scale]);
            aspectBtn.setText(SCALE_LABELS[scale]);
            poke();
        });
        seek.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override public void onProgressChanged(SeekBar s, int p, boolean fromUser) {
                if (fromUser && lengthMs > 0) {
                    time.setText(fmt(lengthMs * p / 1000));
                    if (!seeking) { player.setTime(lengthMs * p / 1000); } // con el mando: cada pulsación busca
                    poke();
                }
            }
            @Override public void onStartTrackingTouch(SeekBar s) { seeking = true; ui.removeCallbacks(hideControls); }
            @Override public void onStopTrackingTouch(SeekBar s) {
                seeking = false;
                if (lengthMs > 0) player.setTime(lengthMs * s.getProgress() / 1000);
                poke();
            }
        });
        seek.setKeyProgressIncrement(10);

        setupGestures();
        getOnBackPressedDispatcher().addCallback(this, onBack);
        playCurrent(startMs);
        poke();
    }

    // ---------- Reproducción ----------
    private JSONObject current() { return items.get(index); }
    private boolean isLive() { return current().optBoolean("live", false); }

    private void playCurrent(long fromMs) {
        JSONObject it = current();
        error.setVisibility(View.GONE);
        spinner.setVisibility(View.VISIBLE);
        title.setText(it.optString("name"));
        String group = it.optString("group", "");
        subtitle.setText(items.size() > 1 ? (index + 1) + " / " + items.size() + (group.isEmpty() ? "" : " · " + group) : group);
        boolean live = isLive();
        seekRow.setVisibility(live ? View.GONE : View.VISIBLE);
        rewBtn.setVisibility(live ? View.GONE : View.VISIBLE);
        fwdBtn.setVisibility(live ? View.GONE : View.VISIBLE);
        prevBtn.setVisibility(items.size() > 1 ? View.VISIBLE : View.GONE);
        nextBtn.setVisibility(items.size() > 1 ? View.VISIBLE : View.GONE);
        lengthMs = 0;
        lastTimeMs = fromMs;
        time.setText(fmt(fromMs));
        duration.setText("0:00");
        seek.setProgress(0);

        Media media = new Media(libVLC, Uri.parse(it.optString("url")));
        media.setHWDecoderEnabled(true, false);
        if (userAgent != null && !userAgent.isEmpty()) media.addOption(":http-user-agent=" + userAgent);
        if (fromMs > 0) media.addOption(":start-time=" + (fromMs / 1000.0));
        player.setMedia(media);
        media.release();
        player.play();
        Log.i(TAG, "abriendo " + it.optString("name"));
    }

    private void onVlcEvent(MediaPlayer.Event e) {
        switch (e.type) {
            case MediaPlayer.Event.Buffering:
                spinner.setVisibility(e.getBuffering() < 100f ? View.VISIBLE : View.GONE);
                break;
            case MediaPlayer.Event.Playing:
                spinner.setVisibility(View.GONE);
                error.setVisibility(View.GONE);
                playPause.setText("❚❚");
                Log.i(TAG, "playing " + current().optString("name"));
                break;
            case MediaPlayer.Event.Paused:
                playPause.setText("▶");
                report(true);
                break;
            case MediaPlayer.Event.LengthChanged:
                lengthMs = e.getLengthChanged();
                duration.setText(fmt(lengthMs));
                break;
            case MediaPlayer.Event.TimeChanged:
                lastTimeMs = e.getTimeChanged();
                retries = 0;
                if (lengthMs <= 0) { lengthMs = player.getLength(); if (lengthMs > 0) duration.setText(fmt(lengthMs)); }
                if (!seeking) {
                    time.setText(fmt(lastTimeMs));
                    if (lengthMs > 0) seek.setProgress((int) (lastTimeMs * 1000 / lengthMs));
                }
                if (lastTimeMs > 2000 && lastTimeMs % 5000 < 600) Log.i(TAG, "position " + lastTimeMs / 1000);
                report(false);
                break;
            case MediaPlayer.Event.EndReached:
                if (isLive()) retryLive("El canal ha dejado de emitir.");
                else { lastTimeMs = lengthMs; report(true); finishWithResult(); }
                break;
            case MediaPlayer.Event.EncounteredError:
                if (isLive()) retryLive("No se pudo reproducir este canal.");
                else showError("No se pudo reproducir. Puede que el enlace esté caído o que se haya alcanzado el límite de conexiones de tu cuenta.");
                break;
        }
    }

    /** En directo los cortes son habituales: se reintenta unas veces antes de mostrar el error. */
    private void retryLive(String msg) {
        if (retries < 3) {
            retries++;
            Log.w(TAG, "reintentando (" + retries + ")");
            ui.postDelayed(() -> { if (!isFinishing()) playCurrent(0); }, 1500L * retries);
        } else showError(msg + " Puede que esté caído o que se haya alcanzado el límite de conexiones.");
    }

    private void showError(String msg) {
        Log.w(TAG, "error: " + msg);
        spinner.setVisibility(View.GONE);
        error.setText(msg);
        error.setVisibility(View.VISIBLE);
        setControlsVisible(true);
    }

    private void togglePlay() {
        if (player.isPlaying()) player.pause(); else player.play();
    }

    private void seekBy(long deltaMs) {
        if (isLive() || lengthMs <= 0) return;
        long t = Math.max(0, Math.min(lengthMs - 1000, player.getTime() + deltaMs));
        player.setTime(t);
        lastTimeMs = t;
        time.setText(fmt(t));
        seek.setProgress((int) (t * 1000 / lengthMs));
    }

    private void zapBy(int delta) {
        if (items.size() < 2) return;
        report(true);
        index = (index + delta + items.size()) % items.size();
        retries = 0;
        zap.setText((index + 1) + "  " + current().optString("name"));
        zap.setVisibility(View.VISIBLE);
        ui.removeCallbacks(hideZap);
        ui.postDelayed(hideZap, 2500);
        playCurrent(0);
    }

    private void chooseTrack(boolean subs) {
        MediaPlayer.TrackDescription[] tracks = subs ? player.getSpuTracks() : player.getAudioTracks();
        if (tracks == null || tracks.length == 0) {
            android.widget.Toast.makeText(this, subs ? "Este vídeo no tiene subtítulos" : "Solo hay una pista de audio", android.widget.Toast.LENGTH_SHORT).show();
            return;
        }
        int currentId = subs ? player.getSpuTrack() : player.getAudioTrack();
        String[] names = new String[tracks.length];
        int checked = -1;
        for (int i = 0; i < tracks.length; i++) {
            names[i] = tracks[i].id < 0 ? "Desactivados" : tracks[i].name;
            if (tracks[i].id == currentId) checked = i;
        }
        ui.removeCallbacks(hideControls);
        new AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert)
            .setTitle(subs ? "Subtítulos" : "Audio")
            .setSingleChoiceItems(names, checked, (d, which) -> {
                if (subs) player.setSpuTrack(tracks[which].id); else player.setAudioTrack(tracks[which].id);
                d.dismiss();
                poke();
            })
            .setOnCancelListener(d -> poke())
            .show();
    }

    // ---------- Progreso y resultado ----------
    private void report(boolean force) {
        if (isLive() || progressListener == null || lengthMs <= 0) return;
        long now = System.currentTimeMillis();
        if (!force && now - lastReportMs < 10000) return;
        lastReportMs = now;
        progressListener.onProgress(current().optString("key"), lastTimeMs / 1000.0, lengthMs / 1000.0);
    }

    private void finishWithResult() {
        report(true);
        Intent out = new Intent();
        out.putExtra("index", index);
        out.putExtra("position", lastTimeMs / 1000.0);
        out.putExtra("duration", lengthMs / 1000.0);
        setResult(RESULT_OK, out);
        finish();
    }

    // Atrás: primero oculta los controles; si ya están ocultos, cierra el reproductor.
    private final OnBackPressedCallback onBack = new OnBackPressedCallback(true) {
        @Override public void handleOnBackPressed() {
            if (controls.getVisibility() == View.VISIBLE && error.getVisibility() != View.VISIBLE) setControlsVisible(false);
            else finishWithResult();
        }
    };

    // ---------- Controles ----------
    private void setControlsVisible(boolean show) {
        controls.setVisibility(show ? View.VISIBLE : View.GONE);
        if (show) {
            if (getCurrentFocus() == null || getCurrentFocus() == getWindow().getDecorView()) playPause.requestFocus();
        } else immersive();
    }

    /** Muestra los controles y los oculta solos a los 4 s sin tocar nada. */
    private void poke() {
        if (controls.getVisibility() != View.VISIBLE) setControlsVisible(true);
        ui.removeCallbacks(hideControls);
        if (player != null && error.getVisibility() != View.VISIBLE) ui.postDelayed(hideControls, 4000);
    }

    @Override public boolean dispatchKeyEvent(KeyEvent ev) {
        if (ev.getAction() == KeyEvent.ACTION_DOWN && controls.getVisibility() == View.VISIBLE) {
            ui.removeCallbacks(hideControls);
            ui.postDelayed(hideControls, 4000);
        }
        return super.dispatchKeyEvent(ev);
    }

    @Override public boolean onKeyDown(int code, KeyEvent ev) {
        boolean hidden = controls.getVisibility() != View.VISIBLE;
        switch (code) {
            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE: case KeyEvent.KEYCODE_MEDIA_PLAY: case KeyEvent.KEYCODE_MEDIA_PAUSE:
                togglePlay(); poke(); return true;
            case KeyEvent.KEYCODE_CHANNEL_UP: zapBy(-1); return true;
            case KeyEvent.KEYCODE_CHANNEL_DOWN: zapBy(1); return true;
            case KeyEvent.KEYCODE_MEDIA_FAST_FORWARD: seekBy(30000); poke(); return true;
            case KeyEvent.KEYCODE_MEDIA_REWIND: seekBy(-30000); poke(); return true;
        }
        if (hidden) {
            switch (code) {
                case KeyEvent.KEYCODE_DPAD_UP: if (isLive()) { zapBy(-1); return true; } break;
                case KeyEvent.KEYCODE_DPAD_DOWN: if (isLive()) { zapBy(1); return true; } break;
                case KeyEvent.KEYCODE_DPAD_LEFT: if (!isLive()) { seekBy(-10000); poke(); return true; } break;
                case KeyEvent.KEYCODE_DPAD_RIGHT: if (!isLive()) { seekBy(10000); poke(); return true; } break;
                case KeyEvent.KEYCODE_DPAD_CENTER: case KeyEvent.KEYCODE_ENTER:
                    poke(); return true;
            }
            if (code != KeyEvent.KEYCODE_BACK) { poke(); return true; }
        }
        return super.onKeyDown(code, ev);
    }

    @SuppressLint("ClickableViewAccessibility")
    private void setupGestures() {
        GestureDetector gd = new GestureDetector(this, new GestureDetector.SimpleOnGestureListener() {
            @Override public boolean onDown(MotionEvent e) { return true; }
            @Override public boolean onSingleTapConfirmed(MotionEvent e) {
                if (controls.getVisibility() == View.VISIBLE) setControlsVisible(false); else poke();
                return true;
            }
            @Override public boolean onDoubleTap(MotionEvent e) {
                if (isLive()) return false;
                seekBy(e.getX() < videoLayout.getWidth() / 2f ? -10000 : 10000);
                poke();
                return true;
            }
            @Override public boolean onFling(MotionEvent a, MotionEvent b, float vx, float vy) {
                if (a == null || items.size() < 2) return false;
                float dy = b.getY() - a.getY(), dx = b.getX() - a.getX();
                if (Math.abs(dy) > Math.abs(dx) * 1.5f && Math.abs(dy) > 120) { zapBy(dy < 0 ? 1 : -1); return true; }
                return false;
            }
        });
        View.OnTouchListener t = (v, ev) -> gd.onTouchEvent(ev);
        findViewById(R.id.root).setOnTouchListener(t);
        controls.setOnTouchListener(t);
    }

    private void immersive() {
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        WindowInsetsControllerCompat c = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        c.hide(WindowInsetsCompat.Type.systemBars());
        c.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
    }

    private static String fmt(long ms) {
        long s = Math.max(0, ms / 1000), h = s / 3600, m = (s % 3600) / 60, sec = s % 60;
        return h > 0 ? String.format(Locale.ROOT, "%d:%02d:%02d", h, m, sec) : String.format(Locale.ROOT, "%d:%02d", m, sec);
    }

    // ---------- Ciclo de vida ----------
    @Override protected void onStart() {
        super.onStart();
        if (player == null) return;
        if (!attached) { player.attachViews(videoLayout, null, true, false); attached = true; }
        if (stopped) { stopped = false; playCurrent(isLive() ? 0 : lastTimeMs); } // vuelve donde estaba
    }

    @Override protected void onStop() {
        super.onStop();
        if (player == null) return;
        report(true);
        if (!isFinishing()) { stopped = true; player.stop(); }
        player.detachViews();
        attached = false;
    }

    @Override protected void onDestroy() {
        super.onDestroy();
        ui.removeCallbacksAndMessages(null);
        if (player != null) { player.setEventListener(null); player.stop(); player.release(); player = null; }
        if (libVLC != null) { libVLC.release(); libVLC = null; }
    }
}
