package com.dool2.app;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Phone lock check (viewing vault passwords, ADR 0026)
        registerPlugin(DeviceAuthPlugin.class);
        // A verification code from an incoming text, only when the person allows it (ADR 0084)
        registerPlugin(SmsCodePlugin.class);
        // Save library files on the phone or send them to another app (ADR 0081)
        registerPlugin(FileSavePlugin.class);
        // Store app notifications: FCM token, this phone's notification key, taps (ADR 0042, 0080)
        registerPlugin(PushPlugin.class);
        // Approval keys in the security chip; payments sign only after the phone lock (ADR 0043)
        registerPlugin(ApproveKeyPlugin.class);
        // The phone's own haptics (navigator.vibrate does nothing in the app)
        registerPlugin(HapticsPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
