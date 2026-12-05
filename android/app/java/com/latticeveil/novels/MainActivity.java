package com.latticeveil.novels;

import android.app.Activity;
import android.content.Intent;
import android.content.res.ColorStateList;
import android.content.res.Configuration;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.provider.Settings;
import android.util.Log;
import android.util.TypedValue;
import android.graphics.Color;
import android.graphics.Insets;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import android.webkit.JavascriptInterface;
import android.webkit.CookieManager;
import android.webkit.MimeTypeMap;
import android.webkit.ValueCallback;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * LatticeVeil novel reader.
 *
 * The reader is a paged book engine (assets/www/book.js), not the website: the
 * page engine, layout and navigation live inside the APK; the chapter text is
 * downloaded from the site and kept in this app's private storage. This class
 * only gives the WebView a same-origin https surface for those assets, sizes it
 * to the whole screen and hands the notch insets to the page. The single
 * outbound path is /net/..., used for the chapter index and the chapter files;
 * those responses are cached so the text stays readable offline.
 */
public class MainActivity extends Activity {

    private static final String TAG = "lvapp";
    private static final String APP_HOST = "app.reader";
    private static final String SITE = "https://latticeveil.github.io/";
    // The app keeps its own copies of every chapter, so the proxy is only asked
    // for the index and for chapters whose hash changed. Both are revalidated
    // every time, which is what makes an edit on the site show up immediately;
    // the cached file is still served when the network is down.
    private static final long REMOTE_TTL_MS = 0L;

    private static final String PREFS = "reader";
    private static final String PREFS_INSTALL_TIME = "install_time";
    private static final String PREFS_LAST_VERSION = "last_version";
    private static final String PREFS_LAST_UPDATE = "last_update";
    private static final String PREFS_STATE = "state";
    /** SHA-256 of the update this build asked the user to install. */
    private static final String PREFS_UPDATE_SHA = "update_sha";

    private WebView web;
    private File cacheRoot;
    private FrameLayout root;
    private View updateOverlay;
    private TextView updateStatus;
    private File readyUpdate;
    private long lastUpdateCheckAt;
    private boolean updateDownloading = false;
    private boolean activityVisible = false;
    private boolean installPending = false;
    private boolean installPermissionPending = false;
    // Check often enough that a patch reaches readers shortly after it is
    // published, without polling the manifest on every page turn.
    private static final long UPDATE_INTERVAL_MS = 15L * 60L * 1000L;
    private final Handler updateHandler = new Handler(Looper.getMainLooper());
    private final Runnable updateTick = new Runnable() {
        @Override
        public void run() {
            if (updateOverlay == null) checkForUpdate();
            updateHandler.postDelayed(this, UPDATE_INTERVAL_MS);
        }
    };

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);

        ensureFreshInstall();

        cacheRoot = new File(getCacheDir(), "remote");
        Log.i(TAG, "app data: " + getFilesDir().getParentFile());

        goEdgeToEdge();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT) {
            WebView.setWebContentsDebuggingEnabled(true);
        }

        try {
            Log.i(TAG, "assets root: " + java.util.Arrays.toString(getAssets().list("")));
            Log.i(TAG, "assets www: " + java.util.Arrays.toString(getAssets().list("www")));
        } catch (IOException error) {
            Log.e(TAG, "assets listing failed: " + error.getMessage());
        }

        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#0b0d10"));
        web.setLongClickable(false);
        web.setHapticFeedbackEnabled(false);
        web.setOnLongClickListener(new View.OnLongClickListener() {
            @Override
            public boolean onLongClick(View view) {
                return true;
            }
        });

        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setUseWideViewPort(false);
        settings.setLoadWithOverviewMode(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setTextZoom(100);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        // Assets are replaced with a new APK; never let WebView serve an older
        // book.js or tour page from its HTTP cache after an update.
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);

        web.addJavascriptInterface(new Bridge(), "LVChrome");
        web.setWebViewClient(new LocalClient());
        web.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
            @Override
            public WindowInsets onApplyWindowInsets(View view, WindowInsets insets) {
                pushInsets();
                return insets;
            }
        });

        root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#0b0d10"));
        root.addView(web, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);
        web.setBackgroundColor(Color.parseColor("#0b0d10"));

        if (saved != null) {
            web.restoreState(saved);
        } else {
            // A fresh launch after an APK update must not reuse an old cached
            // copy of the tour or page engine. Chapter storage lives in
            // IndexedDB, so clearing the WebView HTTP cache does not touch it.
            web.clearCache(true);
            web.loadUrl("https://" + APP_HOST + "/www/index.html?app=" + appVersionCode());
        }

        // Chapters keep arriving while the app is closed; the reader's own
        // 60-second sync covers the time it is open and being read.
        SyncJobService.schedule(this);
        checkForUpdate();
    }

    @Override
    protected void onResume() {
        super.onResume();
        activityVisible = true;
        notifyWebResume();
        // If a download finished while the app was in the background, open the
        // install prompt as soon as the reader is back in front of the user.
        if (installPending && readyUpdate != null && readyUpdate.isFile()) {
            installPending = false;
            installUpdate(readyUpdate);
        } else if (installPermissionPending && readyUpdate != null && readyUpdate.isFile()
                && Build.VERSION.SDK_INT >= 26
                && getPackageManager().canRequestPackageInstalls()) {
            // The user has just granted "install unknown apps"; finish the
            // install without making them find the button again.
            installPermissionPending = false;
            installUpdate(readyUpdate);
        }
        // A replaced build is noticed on the next foreground visit (at most
        // 15 minutes old) and then every 15 minutes during a long session.
        if (updateOverlay == null) {
            if (lastUpdateCheckAt == 0
                    || System.currentTimeMillis() - lastUpdateCheckAt > UPDATE_INTERVAL_MS) {
                checkForUpdate();
            }
            updateHandler.removeCallbacks(updateTick);
            updateHandler.postDelayed(updateTick, UPDATE_INTERVAL_MS);
        }
    }

    @Override
    protected void onStop() {
        super.onStop();
        // New chapters are usually small; fetch them right after leaving the app.
        SyncJobService.scheduleSoon(this);
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        web.saveState(outState);
    }

    @Override
    public void onConfigurationChanged(Configuration config) {
        super.onConfigurationChanged(config);
        // The reader re-paginates on resize; the insets may have swapped sides.
        web.postDelayed(new Runnable() {
            @Override
            public void run() {
                pushInsets();
            }
        }, 120);
    }

    @Override
    protected void onPause() {
        activityVisible = false;
        updateHandler.removeCallbacks(updateTick);
        // Flush the reading place before the process can be killed.
        web.evaluateJavascript("window.appSaveNow&&window.appSaveNow()", null);
        super.onPause();
    }

    @Override
    public void onBackPressed() {
        // A required update blocks reading until it is installed.
        if (updateOverlay != null) return;
        // Sheets and chrome close first; only then does back leave the app.
        web.evaluateJavascript(
                "window.appHandleBack?window.appHandleBack():false",
                new ValueCallback<String>() {
                    @Override
                    public void onReceiveValue(String value) {
                        if (!"true".equals(value)) finish();
                    }
                });
    }

    /**
     * A fresh install starts with an empty shelf, even if the system restored
     * old private data from a backup, a clone tool or a kept data directory.
     * An update (lastUpdateTime after firstInstallTime) keeps its chapters.
     */
    private void ensureFreshInstall() {
        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        long first;
        long last;
        int versionCode;
        try {
            PackageInfo info = getPackageManager().getPackageInfo(getPackageName(), 0);
            first = info.firstInstallTime;
            last = info.lastUpdateTime;
            //noinspection deprecation
            versionCode = Build.VERSION.SDK_INT >= 28
                    ? (int) info.getLongVersionCode() : info.versionCode;
        } catch (PackageManager.NameNotFoundException error) {
            return;
        }

        long known = prefs.getLong(PREFS_INSTALL_TIME, -1L);
        int lastVersion = prefs.getInt(PREFS_LAST_VERSION, -1);
        long lastSeen = prefs.getLong(PREFS_LAST_UPDATE, -1L);
        File data = getFilesDir().getParentFile();
        File webview = data == null ? null : new File(data, "app_webview");
        String[] inside = webview == null ? null : webview.list();
        boolean hadData = inside != null && inside.length > 0;
        // The marker came from another install, so the rest of this data did too.
        boolean restored = known != -1L && known != first;
        boolean fresh = Math.abs(last - first) <= 5000L;
        // The same build was installed again after we last ran: Android treats
        // that as an update and keeps the old data, so a reinstall of the same
        // APK must start clean. A newer versionCode is a real update and keeps it.
        boolean reinstalled = lastSeen != -1L && last != lastSeen
                && lastVersion == versionCode;
        // A forced update can replace the APK without changing the versionCode
        // (a rebuilt file on the site). If that exact build is now installed,
        // this is the update the user just accepted, not a reinstall: keep the
        // library and reading place.
        String updateSha = prefs.getString(PREFS_UPDATE_SHA, "");
        if (!updateSha.isEmpty()) {
            if (updateSha.equalsIgnoreCase(UpdateChecker.installedSha(this))) {
                reinstalled = false;
            }
            prefs.edit().remove(PREFS_UPDATE_SHA).apply();
        }
        // First launch of this build over data written by a build before the
        // guard existed: one clean start, then normal updates keep their data.
        boolean legacy = known == -1L && lastSeen == -1L && hadData;
        boolean handled = known == first;
        if (!shouldWipe(fresh, restored, reinstalled, legacy, handled)) {
            markLaunch(prefs, first, last, versionCode);
            return;
        }

        if (data != null) {
            for (String name : new String[]{"app_webview", "databases", "cache"}) {
                deleteTree(new File(data, name));
            }
        }
        try {
            WebStorage.getInstance().deleteAllData();
            CookieManager.getInstance().removeAllCookies(null);
        } catch (Throwable ignored) {
            // A WebView provider that is not ready yet has nothing to clear.
        }
        // The reading place and the tour flag live in SharedPreferences, which
        // survives a kept-data reinstall; a clean start forgets those too.
        prefs.edit().remove(PREFS_STATE).apply();
        markLaunch(prefs, first, last, versionCode);
        Log.i(TAG, "clean start: removed reader data found=" + hadData
                + " (fresh=" + fresh + " restored=" + restored + " reinstalled=" + reinstalled
                + " legacy=" + legacy + ")");
    }

    /**
     * One decision point for the clean-start rule. Kept pure so the matrix can
     * be checked without a device:
     *
     * <pre>
     * first launch of a fresh install          wipe  (!handled && fresh)
     * data left by another install             wipe  (restored)
     * same APK installed again, data kept      wipe  (reinstalled)
     * first launch over a pre-0.6 build        wipe  (legacy)
     * later launch, or a real version update   keep
     * </pre>
     */
    static boolean shouldWipe(boolean fresh, boolean restored, boolean reinstalled,
                              boolean legacy, boolean handled) {
        return restored || reinstalled || legacy || (!handled && fresh);
    }

    private static void markLaunch(SharedPreferences prefs, long first, long last, int versionCode) {
        prefs.edit()
                .putLong(PREFS_INSTALL_TIME, first)
                .putLong(PREFS_LAST_UPDATE, last)
                .putInt(PREFS_LAST_VERSION, versionCode)
                .apply();
    }

    private static void deleteTree(File file) {
        if (file == null || !file.exists()) {
            return;
        }
        File[] children = file.listFiles();
        if (children != null) {
            for (File child : children) {
                deleteTree(child);
            }
        }
        //noinspection ResultOfMethodCallIgnored
        file.delete();
    }

    /* ------------------------------------------------------------- updates */

    private void checkForUpdate() {
        lastUpdateCheckAt = System.currentTimeMillis();
        UpdateChecker.check(this, new UpdateChecker.Listener() {
            @Override
            public void onResult(final UpdateChecker.Update update) {
                if (update == null || !update.required) return;
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        showUpdateRequired(update);
                    }
                });
            }
        });
    }

    /**
     * APP UPDATE screen: the published APK no longer matches this one. The
     * replacement downloads automatically and hands itself to Android's
     * installer; reading stays blocked until the new build is installed (or the
     * app is closed). Android always keeps its own install confirmation.
     */
    private void showUpdateRequired(final UpdateChecker.Update update) {
        if (updateOverlay != null) return;

        FrameLayout overlay = new FrameLayout(this);
        overlay.setBackgroundColor(Color.parseColor("#0b0d10"));
        overlay.setClickable(true);

        LinearLayout panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setGravity(Gravity.CENTER_HORIZONTAL | Gravity.CENTER_VERTICAL);
        int pad = dp(28);
        panel.setPadding(pad, pad, pad, pad);

        TextView kicker = new TextView(this);
        kicker.setText("LATTICEVEIL READER");
        kicker.setTextColor(Color.parseColor("#38e1ff"));
        kicker.setTextSize(12);
        kicker.setLetterSpacing(0.28f);
        kicker.setGravity(Gravity.CENTER);
        panel.addView(kicker);

        TextView title = new TextView(this);
        title.setText("APP UPDATE");
        title.setTextColor(Color.parseColor("#f2f5f8"));
        title.setTextSize(30);
        title.setGravity(Gravity.CENTER);
        title.setPadding(0, dp(14), 0, dp(10));
        panel.addView(title);

        TextView body = new TextView(this);
        String name = update.versionName == null || update.versionName.isEmpty()
                ? String.valueOf(update.versionCode) : update.versionName;
        body.setText("A new version (" + name + ") is ready. The app will download it "
                + "and open the installer automatically. Your place in the book is kept.");
        body.setTextColor(Color.parseColor("#aab3bd"));
        body.setTextSize(16);
        body.setGravity(Gravity.CENTER);
        body.setPadding(0, 0, 0, dp(22));
        panel.addView(body);

        final ProgressBar bar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        bar.setMax(100);
        bar.setVisibility(View.GONE);
        if (bar.getProgressDrawable() != null) {
            bar.getProgressDrawable().setTint(Color.parseColor("#38e1ff"));
        }
        LinearLayout.LayoutParams barParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(6));
        barParams.bottomMargin = dp(16);
        panel.addView(bar, barParams);

        final TextView status = new TextView(this);
        status.setText("Downloading the update automatically. Android will ask you to "
                + "confirm the install; allow installs from this app if prompted.");
        status.setTextColor(Color.parseColor("#7f8a95"));
        status.setTextSize(13);
        status.setGravity(Gravity.CENTER);
        status.setPadding(0, 0, 0, dp(16));
        panel.addView(status);
        updateStatus = status;

        final Button action = new Button(this);
        action.setAllCaps(true);
        action.setText("UPDATE NOW");
        action.setTextColor(Color.BLACK);
        action.setBackgroundTintList(ColorStateList.valueOf(Color.parseColor("#38e1ff")));
        action.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View view) {
                // A verified download is reused: after granting the install
                // permission the user comes back to INSTALL AGAIN, not to a
                // second download.
                if (readyUpdate != null && readyUpdate.isFile()) {
                    installUpdate(readyUpdate);
                } else {
                    startUpdateDownload(update, bar, status, action);
                }
            }
        });
        panel.addView(action, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        // If the installer itself cannot run (for example a policy-blocked
        // "unknown sources" switch), the user still has a way to install the
        // build from the browser instead of being stuck on this screen.
        TextView fallback = new TextView(this);
        fallback.setText("Trouble installing? Download in your browser");
        fallback.setTextColor(Color.parseColor("#38e1ff"));
        fallback.setTextSize(13);
        fallback.setGravity(Gravity.CENTER);
        fallback.setPadding(0, dp(18), 0, 0);
        fallback.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View view) {
                // The browser installs the same published file, so record it
                // too: a same-versionCode replacement must keep the library.
                getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                        .putString(PREFS_UPDATE_SHA, update.sha256).commit();
                try {
                    Intent browser = new Intent(Intent.ACTION_VIEW, Uri.parse(update.url));
                    browser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(browser);
                } catch (Exception ignored) {
                    Toast.makeText(MainActivity.this, "No browser found.", Toast.LENGTH_LONG).show();
                }
            }
        });
        panel.addView(fallback);

        // Short screens still need the action and the fallback link: the
        // panel scrolls instead of clipping them.
        ScrollView scroller = new ScrollView(this);
        scroller.setFillViewport(true);
        scroller.addView(panel, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        overlay.addView(scroller, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        root.addView(overlay, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        updateOverlay = overlay;

        // Do not make the reader tap through a known update. Start the verified
        // download as soon as the overlay is visible; the install prompt opens
        // when it finishes (Android still requires its own confirmation).
        overlay.postDelayed(new Runnable() {
            @Override
            public void run() {
                if (updateOverlay == overlay && readyUpdate == null) {
                    startUpdateDownload(update, bar, status, action);
                }
            }
        }, 450);
    }

    private void startUpdateDownload(final UpdateChecker.Update update,
                                     final ProgressBar bar, final TextView status, final Button action) {
        if (updateDownloading) return;
        updateDownloading = true;
        action.setEnabled(false);
        action.setText("DOWNLOADING\u2026");
        bar.setVisibility(View.VISIBLE);
        bar.setProgress(0);
        status.setText("Connecting\u2026");

        new Thread(new Runnable() {
            @Override
            public void run() {
                File dir = new File(getCacheDir(), "update");
                //noinspection ResultOfMethodCallIgnored
                dir.mkdirs();
                final File part = new File(dir, "LatticeVeilReader.apk.part");
                final File apk = new File(dir, "LatticeVeilReader.apk");
                HttpURLConnection connection = null;
                FileOutputStream out = null;
                String failure = null;
                try {
                    connection = (HttpURLConnection) new URL(update.url).openConnection();
                    connection.setConnectTimeout(10000);
                    connection.setReadTimeout(30000);
                    connection.setRequestProperty("Cache-Control", "no-cache");
                    if (connection.getResponseCode() != 200) {
                        throw new IOException("HTTP " + connection.getResponseCode());
                    }
                    long total = connection.getContentLengthLong();
                    InputStream in = connection.getInputStream();
                    out = new FileOutputStream(part);
                    byte[] buffer = new byte[16384];
                    long done = 0;
                    int read;
                    int shown = -1;
                    while ((read = in.read(buffer)) > 0) {
                        out.write(buffer, 0, read);
                        done += read;
                        if (total > 0) {
                            final int percent = (int) Math.min(100, done * 100 / total);
                            if (percent != shown) {
                                shown = percent;
                                runOnUiThread(new Runnable() {
                                    @Override
                                    public void run() {
                                        bar.setProgress(percent);
                                        status.setText("Downloading\u2026 " + percent + "%");
                                    }
                                });
                            }
                        }
                    }
                    in.close();
                    out.close();
                    out = null;

                    if (update.bytes > 0 && part.length() != update.bytes) {
                        throw new IOException("Downloaded file had the wrong size");
                    }
                    String sha = UpdateChecker.sha256(part);
                    if (!sha.equalsIgnoreCase(update.sha256)) {
                        throw new IOException("Downloaded file did not match the published hash");
                    }
                    //noinspection ResultOfMethodCallIgnored
                    apk.delete();
                    if (!part.renameTo(apk)) throw new IOException("Could not store the update");
                } catch (Exception error) {
                    failure = error.getMessage() == null ? "Download failed" : error.getMessage();
                } finally {
                    if (connection != null) connection.disconnect();
                    if (out != null) {
                        try {
                            out.close();
                        } catch (Exception ignored) {
                        }
                    }
                }

                final String problem = failure;
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        if (problem != null) {
                            updateDownloading = false;
                            //noinspection ResultOfMethodCallIgnored
                            part.delete();
                            readyUpdate = null;
                            Log.w(TAG, "update download: " + problem);
                            bar.setVisibility(View.GONE);
                            status.setText(problem.contains("did not match")
                                    ? "The downloaded build did not match the published file. Try again."
                                    : "Download failed. Check the connection and try again.");
                            action.setEnabled(true);
                            action.setText("TRY AGAIN");
                            return;
                        }
                        if (!UpdateChecker.sameSigner(MainActivity.this, apk)) {
                            // A different signing key can never install over this
                            // copy; say so instead of looping on the installer.
                            updateDownloading = false;
                            readyUpdate = null;
                            status.setText("The published update was signed with a different key "
                                    + "and cannot install over this copy. Download it from the "
                                    + "browser, or uninstall this version first.");
                            action.setText("TRY AGAIN");
                            action.setEnabled(true);
                            return;
                        }
                        status.setText("Download verified. Confirm the install to finish.");
                        action.setText("INSTALL AGAIN");
                        action.setEnabled(true);
                        readyUpdate = apk;
                        updateDownloading = false;
                        installPending = true;
                        // Remember which build we handed over, so the next launch
                        // knows a same-versionCode install is the update, not a
                        // reinstall of the old data. commit(): this write must
                        // survive the process dying while the installer runs.
                        getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                                .putString(PREFS_UPDATE_SHA, update.sha256).commit();
                        if (activityVisible) {
                            installPending = false;
                            installUpdate(apk);
                        }
                    }
                });
            }
        }, "lv-update-download").start();
    }

    private void installUpdate(File apk) {
        // Android 8+ needs the user to allow installs from this app once. Send
        // them straight to that switch instead of making the installer explain.
        if (Build.VERSION.SDK_INT >= 26 && !getPackageManager().canRequestPackageInstalls()) {
            installPermissionPending = true;
            if (updateStatus != null) {
                updateStatus.setText("Allow installs from LatticeVeil Reader in Settings, "
                        + "then tap INSTALL AGAIN.");
            }
            try {
                Intent settings = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + getPackageName()));
                settings.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(settings);
            } catch (Exception ignored) {
                // The system installer will show its own prompt instead.
            }
            return;
        }
        try {
            Uri uri = new Uri.Builder()
                    .scheme("content")
                    .authority(getPackageName() + UpdateProvider.AUTHORITY_SUFFIX)
                    .appendPath(apk.getName())
                    .build();
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, "application/vnd.android.package-archive");
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        } catch (Exception error) {
            Toast.makeText(this, "No package installer found. Open the APK from the browser instead.",
                    Toast.LENGTH_LONG).show();
        }
    }

    private int dp(int value) {
        return Math.round(TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP, value, getResources().getDisplayMetrics()));
    }

    /* ------------------------------------------------------------- chrome */

    private void goEdgeToEdge() {
        Window window = getWindow();
        window.setStatusBarColor(Color.TRANSPARENT);
        window.setNavigationBarColor(Color.TRANSPARENT);

        if (Build.VERSION.SDK_INT >= 29) {
            window.setStatusBarContrastEnforced(false);
            window.setNavigationBarContrastEnforced(false);
        }
        if (Build.VERSION.SDK_INT >= 28) {
            WindowManager.LayoutParams params = window.getAttributes();
            params.layoutInDisplayCutoutMode =
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            window.setAttributes(params);
        }
        if (Build.VERSION.SDK_INT >= 30) {
            window.setDecorFitsSystemWindows(false);
        } else {
            window.getDecorView().setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                            | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
        }
    }

    private void applyBars(String hex, boolean lightIcons) {
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController controller = getWindow().getInsetsController();
            if (controller != null) {
                int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                        | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                controller.setSystemBarsAppearance(lightIcons ? mask : 0, mask);
            }
        } else {
            int flags = View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION;
            if (lightIcons) {
                flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                if (Build.VERSION.SDK_INT >= 26) flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            }
            getWindow().getDecorView().setSystemUiVisibility(flags);
        }
    }

    private void pushInsets() {
        if (web == null) return;

        int top = 0;
        int right = 0;
        int bottom = 0;
        int left = 0;

        WindowInsets insets = getWindow().getDecorView().getRootWindowInsets();
        if (insets != null) {
            if (Build.VERSION.SDK_INT >= 30) {
                Insets bars = insets.getInsetsIgnoringVisibility(
                        WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                top = bars.top;
                right = bars.right;
                bottom = bars.bottom;
                left = bars.left;
            } else {
                top = insets.getSystemWindowInsetTop();
                right = insets.getSystemWindowInsetRight();
                bottom = insets.getSystemWindowInsetBottom();
                left = insets.getSystemWindowInsetLeft();
            }
        }

        float density = getResources().getDisplayMetrics().density;
        int t = Math.round(top / density);
        int r = Math.round(right / density);
        int b = Math.round(bottom / density);
        int l = Math.round(left / density);

        web.evaluateJavascript("window.LVNative&&window.LVNative.insets(" + t + "," + r + "," + b + "," + l + ")", null);
    }

    private int appVersionCode() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0).versionCode;
        } catch (Exception error) {
            return 0;
        }
    }

    private final class Bridge {
        /**
         * Reading state, kept next to the app instead of the WebView's storage:
         * localStorage is flushed asynchronously, so a force-stop could lose the
         * reader's place. These commit synchronously.
         */
        @JavascriptInterface
        public String load() {
            return getSharedPreferences("reader", MODE_PRIVATE).getString("state", null);
        }

        @JavascriptInterface
        public void save(String json) {
            if (json == null) return;
            getSharedPreferences("reader", MODE_PRIVATE).edit().putString("state", json).commit();
        }

        @JavascriptInterface
        public void bars(final String hex, final boolean lightIcons) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    applyBars(hex, lightIcons);
                }
            });
        }

        /** API 26+ asks per app; older Android has one global unknown-sources switch. */
        @JavascriptInterface
        public boolean canInstallUpdates() {
            if (Build.VERSION.SDK_INT < 26) {
                try {
                    return Settings.Secure.getInt(
                            getContentResolver(), Settings.Secure.INSTALL_NON_MARKET_APPS) == 1;
                } catch (Exception ignored) {
                    // If an OEM hides the legacy toggle, do not trap the reader
                    // behind a permission screen we cannot verify.
                    return true;
                }
            }
            return getPackageManager().canRequestPackageInstalls();
        }

        @JavascriptInterface
        public boolean isOnline() {
            ConnectivityManager manager = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
            if (manager == null) return false;
            Network network = manager.getActiveNetwork();
            if (network == null) return false;
            NetworkCapabilities capabilities = manager.getNetworkCapabilities(network);
            return capabilities != null
                    && capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                    && capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED);
        }

        @JavascriptInterface
        public void openUpdateInstallSettings() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    Intent intent;
                    if (Build.VERSION.SDK_INT >= 26) {
                        intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                Uri.parse("package:" + getPackageName()));
                    } else {
                        // Android 7 and earlier use one system-wide switch.
                        intent = new Intent(Settings.ACTION_SECURITY_SETTINGS);
                    }
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    try {
                        startActivity(intent);
                    } catch (Exception error) {
                        try {
                            startActivity(new Intent(Settings.ACTION_SETTINGS));
                        } catch (Exception ignored) {
                            Toast.makeText(MainActivity.this, "Open Android Settings to allow installs.",
                                    Toast.LENGTH_LONG).show();
                        }
                    }
                }
            });
        }

        @JavascriptInterface
        public void openNetworkSettings() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    Intent intent = new Intent(Settings.ACTION_WIRELESS_SETTINGS);
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    try {
                        startActivity(intent);
                    } catch (Exception error) {
                        try {
                            startActivity(new Intent(Settings.ACTION_SETTINGS));
                        } catch (Exception ignored) { /* no settings app */ }
                    }
                }
            });
        }
    }

    private void notifyWebResume() {
        if (web == null) return;
        try {
            web.evaluateJavascript(
                    "window.LVNative&&window.LVNative.onResume&&window.LVNative.onResume()", null);
        } catch (Exception ignored) {
            // The WebView can be between pages while the activity resumes.
        }
    }

    /* -------------------------------------------------------------- assets */

    private class LocalClient extends WebViewClient {
        @Override
        public void onPageFinished(WebView view, String url) {
            pushInsets();
            notifyWebResume();
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            if (request.getUrl() == null) return null;

            String host = request.getUrl().getHost();
            if (host == null || !host.equals(APP_HOST)) return null;

            String path = request.getUrl().getPath();
            if (path == null || path.isEmpty()) path = "/www/index.html";

            if (path.startsWith("/net/")) {
                return proxy(path.substring(5));
            }
            if (path.equals("/www") || path.equals("/www/")) {
                path = "/www/index.html";
            }
            return fromAssets(path);
        }
    }

    private WebResourceResponse fromAssets(String path) {
        String clean = sanitize(path);
        try {
            InputStream in = getAssets().open(clean);
            Log.i(TAG, "asset " + clean + " -> ok");
            return new WebResourceResponse(mimeOf(clean), "utf-8", 200, "OK", noCache(), in);
        } catch (IOException error) {
            Log.e(TAG, "asset " + clean + " -> " + error.getMessage());
            return empty(404, "Not Found");
        }
    }

    private WebResourceResponse proxy(String relative) {
        String clean = sanitize(relative);
        File cached = new File(cacheRoot, clean);

        boolean fresh = REMOTE_TTL_MS > 0
                && cached.exists()
                && (System.currentTimeMillis() - cached.lastModified()) < REMOTE_TTL_MS;
        if (fresh) {
            return fromFile(cached, clean);
        }

        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(SITE + clean).openConnection();
            connection.setConnectTimeout(8000);
            connection.setReadTimeout(15000);
            connection.setRequestProperty("Cache-Control", "no-cache");
            int code = connection.getResponseCode();
            Log.i(TAG, "net " + clean + " -> " + code);

            if (code == 200) {
                File parent = cached.getParentFile();
                if (parent != null && !parent.exists() && !parent.mkdirs()) {
                    return empty(500, "Cache unavailable");
                }
                // The background job may be writing the same file; write a
                // temporary file and rename so readers never see a partial copy.
                File temp = new File(cached.getAbsolutePath() + ".part");
                InputStream in = connection.getInputStream();
                FileOutputStream out = new FileOutputStream(temp);
                byte[] buffer = new byte[8192];
                int read;
                while ((read = in.read(buffer)) > 0) {
                    out.write(buffer, 0, read);
                }
                out.close();
                in.close();
                if (!temp.renameTo(cached)) {
                    //noinspection ResultOfMethodCallIgnored
                    cached.delete();
                    if (!temp.renameTo(cached)) {
                        //noinspection ResultOfMethodCallIgnored
                        temp.delete();
                        return empty(500, "Cache write failed");
                    }
                }
                return fromFile(cached, clean);
            }

            if (cached.exists()) return fromFile(cached, clean);
            return empty(code == 404 ? 404 : 502, "Not found");
        } catch (Exception offline) {
            if (cached.exists()) return fromFile(cached, clean);
            return empty(504, "Offline");
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private WebResourceResponse fromFile(File file, String name) {
        try {
            ByteArrayOutputStream buffer = new ByteArrayOutputStream();
            InputStream in = new java.io.FileInputStream(file);
            byte[] chunk = new byte[8192];
            int read;
            while ((read = in.read(chunk)) > 0) {
                buffer.write(chunk, 0, read);
            }
            in.close();
            return new WebResourceResponse(
                    mimeOf(name),
                    "utf-8",
                    200,
                    "OK",
                    noCache(),
                    new ByteArrayInputStream(buffer.toByteArray()));
        } catch (IOException error) {
            return empty(500, "Read failed");
        }
    }

    private WebResourceResponse empty(int status, String reason) {
        return new WebResourceResponse(
                "text/plain",
                "utf-8",
                status,
                reason,
                new HashMap<String, String>(),
                new ByteArrayInputStream(new byte[0]));
    }

    private Map<String, String> noCache() {
        Map<String, String> headers = new HashMap<String, String>();
        headers.put("Cache-Control", "no-cache");
        return headers;
    }

    private String sanitize(String path) {
        String clean = path.replace("..", "");
        while (clean.startsWith("/")) clean = clean.substring(1);
        return clean;
    }

    private String mimeOf(String name) {
        String lower = name.toLowerCase(Locale.US);
        if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".js")) return "text/javascript";
        if (lower.endsWith(".json") || lower.endsWith(".webmanifest")) return "application/json";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".ico")) return "image/x-icon";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".woff2")) return "font/woff2";
        return "text/plain";
    }
}
