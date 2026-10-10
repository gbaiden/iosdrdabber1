package com.skrunk.dabber;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        initialPlugins.add(ApkInstallerPlugin.class);
        initialPlugins.add(KeepAlivePlugin.class);
        super.onCreate(savedInstanceState);
    }
}
