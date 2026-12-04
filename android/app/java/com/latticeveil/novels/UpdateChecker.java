package com.latticeveil.novels;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.os.Build;
import android.util.Log;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Locale;

/**
 * The reader never updates itself during normal use. This is the failsafe:
 * the site publishes {@code downloads/android.json} next to the APK with the
 * current version and the SHA-256 of the exact file. If the installed APK's
 * hash does not match the published one (the APK was replaced or rebuilt), the
 * app blocks the reader and asks the user to install the published build.
 *
 * <p>The check fails open: no network, a missing manifest or a malformed one
 * never blocks reading. It only triggers when the published build is at least
 * as new as the installed one and the bytes differ.
 */
final class UpdateChecker {

    private static final String TAG = "lvapp";
    static final String MANIFEST_URL = "https://latticeveil.github.io/downloads/android.json";
    static final String FALLBACK_URL = "https://latticeveil.github.io/downloads/LatticeVeilReader.apk";

    private static String localSha;

    private UpdateChecker() {
    }

    interface Listener {
        /** Runs on a worker thread. {@code update} is null when nothing is known. */
        void onResult(Update update);
    }

    static final class Update {
        boolean required;
        int versionCode;
        String versionName = "";
        String sha256 = "";
        String url = FALLBACK_URL;
        long bytes;
    }

    static void check(final Context context, final Listener listener) {
        Thread thread = new Thread(new Runnable() {
            @Override
            public void run() {
                Update update = null;
                try {
                    update = compare(context.getApplicationContext());
                } catch (Throwable error) {
                    Log.i(TAG, "update check skipped: " + error.getMessage());
                }
                if (listener != null) listener.onResult(update);
            }
        }, "lv-update-check");
        thread.setDaemon(true);
        thread.start();
    }

    private static Update compare(Context context) throws Exception {
        Update out = new Update();
        // The manifest changes only when a build is published; a query makes
        // sure a cached copy of the JSON cannot hide the new hash.
        String raw = fetch(MANIFEST_URL + "?t=" + System.currentTimeMillis());
        if (raw == null) return out;

        JSONObject json = new JSONObject(raw);
        String pkg = json.optString("package", "");
        if (!pkg.isEmpty() && !pkg.equals(context.getPackageName())) return out;

        int remoteCode = json.optInt("versionCode", 0);
        String remoteSha = json.optString("sha256", "").toLowerCase(Locale.US);
        if (remoteCode <= 0 || remoteSha.length() < 32) return out;

        int localCode = localVersionCode(context);
        // A dev build ahead of the published one is left alone rather than
        // forced backwards; only the same or a newer published build counts.
        if (remoteCode < localCode) return out;

        String installedSha = installedSha(context);
        if (installedSha.isEmpty()) return out;

        out.versionCode = remoteCode;
        out.versionName = json.optString("versionName", "");
        out.sha256 = remoteSha;
        out.bytes = json.optLong("size", 0L);
        out.url = withCacheBuster(absolute(json.optString("url", FALLBACK_URL)), remoteSha);
        out.required = !remoteSha.equals(installedSha);
        Log.i(TAG, "update check: local " + localCode + " " + shortSha(installedSha)
                + ", published " + remoteCode + " " + shortSha(remoteSha)
                + ", required=" + out.required);
        return out;
    }

    private static String absolute(String url) {
        if (url == null || url.isEmpty()) return FALLBACK_URL;
        if (url.startsWith("https://") || url.startsWith("http://")) return url;
        if (url.startsWith("/")) return "https://latticeveil.github.io" + url;
        return "https://latticeveil.github.io/" + url;
    }

    static int localVersionCode(Context context) {
        try {
            PackageInfo info = context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
            //noinspection deprecation
            return Build.VERSION.SDK_INT >= 28
                    ? (int) info.getLongVersionCode() : info.versionCode;
        } catch (PackageManager.NameNotFoundException error) {
            return 0;
        }
    }

    /** SHA-256 of the installed base APK. */
    static synchronized String installedSha(Context context) {
        if (localSha != null) return localSha;
        InputStream in = null;
        try {
            File apk = new File(context.getPackageCodePath());
            in = new FileInputStream(apk);
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            byte[] buffer = new byte[16384];
            int read;
            while ((read = in.read(buffer)) > 0) digest.update(buffer, 0, read);
            localSha = hex(digest.digest());
        } catch (Exception error) {
            return "";
        } finally {
            if (in != null) {
                try {
                    in.close();
                } catch (Exception ignored) {
                }
            }
        }
        return localSha;
    }

    /**
     * False when the downloaded APK was signed with another key: Android will
     * refuse to install it over this app, so there is no point opening the
     * installer. The overlay explains that instead.
     *
     * <p>Fails open when the certificates cannot be read (for example a v2-only
     * APK on an old Android): the system installer still enforces the signature,
     * so an unreadable certificate must never become a permanent block here.
     */
    static boolean sameSigner(Context context, File apk) {
        try {
            PackageManager manager = context.getPackageManager();
            int flags = Build.VERSION.SDK_INT >= 28
                    ? PackageManager.GET_SIGNING_CERTIFICATES
                    : PackageManager.GET_SIGNATURES;
            PackageInfo installed = manager.getPackageInfo(context.getPackageName(), flags);
            PackageInfo update = manager.getPackageArchiveInfo(apk.getAbsolutePath(), flags);
            String installedSigner = signerSha(installed);
            String updateSigner = signerSha(update);
            if (installedSigner.isEmpty() || updateSigner.isEmpty()) return true;
            return installedSigner.equals(updateSigner);
        } catch (Exception error) {
            Log.w(TAG, "update signer check: " + error.getMessage());
            return true;
        }
    }

    /** SHA-256 of the first signing certificate, or "" when it is unreadable. */
    private static String signerSha(PackageInfo info) {
        if (info == null) return "";
        try {
            Signature[] signatures = null;
            if (Build.VERSION.SDK_INT >= 28 && info.signingInfo != null) {
                signatures = info.signingInfo.hasMultipleSigners()
                        ? info.signingInfo.getApkContentsSigners()
                        : info.signingInfo.getSigningCertificateHistory();
            }
            if (signatures == null || signatures.length == 0) {
                //noinspection deprecation
                signatures = info.signatures;
            }
            if (signatures == null || signatures.length == 0) return "";
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            return hex(digest.digest(signatures[0].toByteArray()));
        } catch (Exception error) {
            return "";
        }
    }

    /** Appends the first eight hash characters so a replaced APK is not cached. */
    static String withCacheBuster(String url, String sha) {
        if (url == null || url.isEmpty() || sha == null || sha.length() < 8) return url;
        return url + (url.indexOf('?') >= 0 ? "&" : "?") + "v=" + sha.substring(0, 8);
    }

    static String sha256(File file) {
        InputStream in = null;
        try {
            in = new FileInputStream(file);
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            byte[] buffer = new byte[16384];
            int read;
            while ((read = in.read(buffer)) > 0) digest.update(buffer, 0, read);
            return hex(digest.digest());
        } catch (Exception error) {
            return "";
        } finally {
            if (in != null) {
                try {
                    in.close();
                } catch (Exception ignored) {
                }
            }
        }
    }

    private static String fetch(String url) {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(url).openConnection();
            connection.setConnectTimeout(7000);
            connection.setReadTimeout(10000);
            connection.setRequestProperty("Cache-Control", "no-cache");
            if (connection.getResponseCode() != 200) return null;
            InputStream in = connection.getInputStream();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[4096];
            int read;
            while ((read = in.read(buffer)) > 0) out.write(buffer, 0, read);
            in.close();
            return out.toString("UTF-8");
        } catch (Exception offline) {
            return null;
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private static String hex(byte[] bytes) {
        StringBuilder out = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) out.append(String.format(Locale.US, "%02x", b));
        return out.toString();
    }

    private static String shortSha(String sha) {
        return sha.length() > 12 ? sha.substring(0, 12) : sha;
    }
}
