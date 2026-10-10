package com.skrunk.dabber;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import android.content.Intent;
import android.net.Uri;

import androidx.core.content.FileProvider;

import java.io.File;

@CapacitorPlugin(name = "ApkInstaller")
public class ApkInstallerPlugin extends Plugin {

    @PluginMethod
    public void install(PluginCall call) {
        String fileUri = call.getString("filePath");
        if (fileUri == null) {
            call.reject("filePath is required");
            return;
        }

        try {
            Uri parsed = Uri.parse(fileUri);
            Uri contentUri;
            if ("content".equals(parsed.getScheme())) {
                contentUri = parsed;
            } else if ("file".equals(parsed.getScheme())) {
                File file = new File(parsed.getPath());
                contentUri = FileProvider.getUriForFile(
                    getContext(),
                    getContext().getPackageName() + ".fileprovider",
                    file
                );
            } else {
                call.reject("Unsupported URI scheme: " + parsed.getScheme());
                return;
            }

            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(contentUri, "application/vnd.android.package-archive");
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);

            getActivity().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("Failed to open APK: " + e.getMessage());
        }
    }
}
