package es.pacofrade.simpleiptv;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Plugins propios: reproductor VLC y actualizador
        registerPlugin(VlcPlayerPlugin.class);
        registerPlugin(ApkUpdaterPlugin.class);
        registerPlugin(NetFilePlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}
