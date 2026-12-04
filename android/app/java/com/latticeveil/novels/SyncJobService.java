package com.latticeveil.novels;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Locale;

/**
 * Keeps the chapter cache current while the app is not on screen.
 *
 * <p>The reader itself only syncs while it is running (a visible WebView cannot
 * execute JavaScript in the background). This service runs a periodic JobScheduler
 * job instead: it reads the same {@code chapters/index.json} the reader uses and
 * writes every new or changed chapter into the app's private cache, in the exact
 * files the reader's {@code /net/} proxy serves. The next time the reader opens -
 * even with no signal - its sync finds the new chapters already on the device and
 * adds them to the library immediately.
 *
 * <p>It is quiet by design: no notification, no waking the reader, and it does
 * nothing at all when the site cannot be reached.
 */
public class SyncJobService extends JobService {

    private static final String TAG = "lvapp";
    private static final String SITE = "https://latticeveil.github.io/";
    private static final String INDEX = "chapters/index.json";

    /** Periodic background check, once an hour (the platform may defer it). */
    static final int PERIODIC_ID = 4711;
    /** One-shot check shortly after the app goes to the background. */
    static final int SOON_ID = 4712;

    private static final long HOUR_MS = 60L * 60L * 1000L;

    private Thread worker;

    /** Called from every launch: idempotent, replaces any existing schedule. */
    static void schedule(Context context) {
        JobScheduler scheduler = (JobScheduler) context.getSystemService(Context.JOB_SCHEDULER_SERVICE);
        if (scheduler == null) return;
        try {
            JobInfo periodic = new JobInfo.Builder(PERIODIC_ID, new ComponentName(context, SyncJobService.class))
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                    .setPeriodic(HOUR_MS)
                    .setPersisted(true)
                    .build();
            scheduler.schedule(periodic);
        } catch (Throwable error) {
            Log.w(TAG, "background sync could not be scheduled: " + error.getMessage());
        }
    }

    /** Quick check once the reader leaves the screen, so new chapters appear fast. */
    static void scheduleSoon(Context context) {
        JobScheduler scheduler = (JobScheduler) context.getSystemService(Context.JOB_SCHEDULER_SERVICE);
        if (scheduler == null) return;
        try {
            JobInfo soon = new JobInfo.Builder(SOON_ID, new ComponentName(context, SyncJobService.class))
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                    .setMinimumLatency(1500)
                    .build();
            scheduler.schedule(soon);
        } catch (Throwable error) {
            Log.w(TAG, "background sync could not be queued: " + error.getMessage());
        }
    }

    @Override
    public boolean onStartJob(final JobParameters params) {
        worker = new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    int[] counts = sync(SyncJobService.this);
                    Log.i(TAG, "background sync: " + counts[0] + " chapter(s) fetched, "
                            + counts[1] + " checked");
                } catch (Throwable error) {
                    Log.i(TAG, "background sync: " + error.getMessage());
                } finally {
                    jobFinished(params, false);
                }
            }
        }, "lv-background-sync");
        worker.start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        if (worker != null) worker.interrupt();
        return true;
    }

    /**
     * Mirror the site's catalogue into cache/remote.
     *
     * @return {fetched, checked}: chapters written this run, and chapters looked at.
     */
    static int[] sync(Context context) {
        File root = new File(context.getCacheDir(), "remote");
        int[] counts = new int[]{0, 0};

        String indexJson = fetchText(SITE + INDEX);
        if (indexJson == null) return counts;

        try {
            JSONObject index = new JSONObject(indexJson);
            JSONArray novels = index.optJSONArray("novels");
            JSONObject chapters = index.optJSONObject("chapters");
            if (novels == null || chapters == null) return counts;

            for (int i = 0; i < novels.length(); i++) {
                JSONObject novel = novels.optJSONObject(i);
                if (novel == null) continue;
                String id = novel.optString("id", "");
                JSONArray rows = chapters.optJSONArray(id);
                if (!safeName(id) || rows == null) continue;

                for (int r = 0; r < rows.length(); r++) {
                    JSONObject row = rows.optJSONObject(r);
                    if (row == null) continue;
                    String file = row.optString("file", "");
                    if (!safeName(file)) continue;
                    String sha = row.optString("sha1", "");
                    String relative = "chapters/" + id + "/" + file;
                    File target = new File(root, relative);
                    counts[1]++;

                    if (target.isFile() && !sha.isEmpty() && sha1(target).startsWith(sha)) {
                        continue;
                    }
                    byte[] data = fetchBytes(SITE + relative);
                    if (data == null) continue;
                    if (!sha.isEmpty() && !sha1(data).startsWith(sha)) {
                        Log.w(TAG, "background sync: hash mismatch for " + relative);
                        continue;
                    }
                    write(target, data);
                    counts[0]++;
                }
            }

            // Only replace the reader's cached catalogue once the payload has
            // parsed and the chapter entries were walked.
            write(new File(root, INDEX), indexJson.getBytes("UTF-8"));
        } catch (Exception error) {
            Log.w(TAG, "background sync parse: " + error.getMessage());
        }
        return counts;
    }

    /* ------------------------------------------------------------- network */

    private static String fetchText(String url) {
        byte[] data = fetchBytes(url);
        if (data == null) return null;
        try {
            return new String(data, "UTF-8");
        } catch (Exception error) {
            return null;
        }
    }

    private static byte[] fetchBytes(String url) {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(url).openConnection();
            connection.setConnectTimeout(8000);
            connection.setReadTimeout(15000);
            connection.setRequestProperty("Cache-Control", "no-cache");
            if (connection.getResponseCode() != 200) return null;
            InputStream in = connection.getInputStream();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            int read;
            while ((read = in.read(buffer)) > 0) out.write(buffer, 0, read);
            in.close();
            return out.toByteArray();
        } catch (Exception offline) {
            return null;
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    /** A folder or file name from the index must stay inside cache/remote. */
    private static boolean safeName(String name) {
        if (name == null || name.isEmpty() || name.length() > 96) return false;
        if (name.contains("..")) return false;
        for (int i = 0; i < name.length(); i++) {
            char c = name.charAt(i);
            boolean ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')
                    || (c >= '0' && c <= '9') || c == '.' || c == '_' || c == '-';
            if (!ok) return false;
        }
        return true;
    }

    /** Write through a temporary file so the WebView proxy never sees a half file. */
    private static void write(File file, byte[] data) {
        File parent = file.getParentFile();
        if (parent != null && !parent.exists() && !parent.mkdirs()) return;
        File temp = new File(file.getAbsolutePath() + ".part");
        FileOutputStream out = null;
        try {
            out = new FileOutputStream(temp);
            out.write(data);
            out.flush();
            out.close();
            out = null;
            if (!temp.renameTo(file)) {
                //noinspection ResultOfMethodCallIgnored
                file.delete();
                //noinspection ResultOfMethodCallIgnored
                temp.renameTo(file);
            }
        } catch (Exception error) {
            //noinspection ResultOfMethodCallIgnored
            temp.delete();
        } finally {
            if (out != null) {
                try {
                    out.close();
                } catch (Exception ignored) {
                }
            }
        }
    }

    private static String sha1(File file) {
        InputStream in = null;
        try {
            in = new java.io.FileInputStream(file);
            MessageDigest digest = MessageDigest.getInstance("SHA-1");
            byte[] buffer = new byte[8192];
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

    private static String sha1(byte[] data) {
        try {
            return hex(MessageDigest.getInstance("SHA-1").digest(data));
        } catch (Exception error) {
            return "";
        }
    }

    private static String hex(byte[] bytes) {
        StringBuilder out = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) out.append(String.format(Locale.US, "%02x", b));
        return out.toString();
    }
}
