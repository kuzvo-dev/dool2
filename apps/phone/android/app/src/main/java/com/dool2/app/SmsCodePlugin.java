package com.dool2.app;

import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.Bundle;
import androidx.activity.result.ActivityResult;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.auth.api.phone.SmsRetriever;
import com.google.android.gms.common.ConnectionResult;
import com.google.android.gms.common.GoogleApiAvailability;
import com.google.android.gms.common.api.CommonStatusCodes;
import com.google.android.gms.common.api.Status;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * A verification code from an incoming text, only when the person asks and allows it (ADR 0084).
 * Uses the SMS User Consent API: no SMS permission; the system shows the one text it caught and asks the person each
 * time. Only the code (4 to 8 digits) goes back to the screen; the rest of the text never leaves this class. The screen
 * puts the code straight into the field it was asked for (a page field on the PC); it is never shown to Dool2's AI.
 */
@CapacitorPlugin(name = "SmsCode")
public class SmsCodePlugin extends Plugin {
    private static final Pattern CODE = Pattern.compile("(?<!\\d)(\\d{4,8})(?!\\d)");
    private BroadcastReceiver receiver;
    private PluginCall waiting;

    @PluginMethod
    public void available(PluginCall call) {
        JSObject o = new JSObject();
        int s = GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(getContext());
        o.put("available", s == ConnectionResult.SUCCESS);
        call.resolve(o);
    }

    /** Waits up to 5 minutes for the next text with a code, asks the person, and resolves {code} or rejects. */
    @PluginMethod
    public void read(PluginCall call) {
        stop();
        waiting = call;
        call.setKeepAlive(true);
        receiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context c, Intent intent) {
                if (!SmsRetriever.SMS_RETRIEVED_ACTION.equals(intent.getAction())) return;
                Bundle extras = intent.getExtras();
                Status status = extras == null ? null : (Status) extras.get(SmsRetriever.EXTRA_STATUS);
                PluginCall pc = waiting;
                if (pc == null) return;
                if (status == null || status.getStatusCode() != CommonStatusCodes.SUCCESS) {
                    finish(pc, null, "timeout");
                    return;
                }
                Intent consent = extras.getParcelable(SmsRetriever.EXTRA_CONSENT_INTENT);
                // Only the system's own consent screen may be started from here (no intent redirection).
                if (consent == null || consent.getComponent() == null
                    || !"com.google.android.gms".equals(consent.getComponent().getPackageName())) {
                    finish(pc, null, "unavailable");
                    return;
                }
                consent.setFlags(consent.getFlags() & ~(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION));
                startActivityForResult(pc, consent, "consented");
            }
        };
        ContextCompat.registerReceiver(
            getContext(),
            receiver,
            new IntentFilter(SmsRetriever.SMS_RETRIEVED_ACTION),
            SmsRetriever.SEND_PERMISSION,
            null,
            ContextCompat.RECEIVER_EXPORTED
        );
        SmsRetriever.getClient(getContext()).startSmsUserConsent(null)
            .addOnFailureListener(e -> finish(call, null, "unavailable"));
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        if (waiting != null) finish(waiting, null, "cancelled");
        call.resolve();
    }

    @ActivityCallback
    private void consented(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            finish(call, null, "denied");
            return;
        }
        String text = result.getData().getStringExtra(SmsRetriever.EXTRA_SMS_MESSAGE);
        Matcher m = CODE.matcher(text == null ? "" : text);
        finish(call, m.find() ? m.group(1) : null, "no-code");
    }

    private void finish(PluginCall call, String code, String reason) {
        stop();
        if (code != null) {
            JSObject o = new JSObject();
            o.put("code", code);
            call.resolve(o);
        } else {
            call.reject(reason, reason);
        }
        call.setKeepAlive(false);
        if (waiting == call) waiting = null;
    }

    private void stop() {
        if (receiver != null) {
            try {
                getContext().unregisterReceiver(receiver);
            } catch (IllegalArgumentException e) {
                // Already gone.
            }
            receiver = null;
        }
    }

    @Override
    protected void handleOnDestroy() {
        stop();
    }
}
