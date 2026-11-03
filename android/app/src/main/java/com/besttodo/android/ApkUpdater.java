package com.besttodo.android;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import android.os.Build;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/** APK の取得・検証・PackageInstaller への引き渡しを行う。 */
final class ApkUpdater {
    static final String INSTALL_ACTION = "com.besttodo.android.INSTALL_RESULT";

    private ApkUpdater() {}

    interface Progress {
        void onProgress(int percent);
    }

    static void clearUpdatesCache(Context context) throws IOException {
        File dir = new File(context.getCacheDir(), "updates");
        if (!dir.exists()) return;
        File[] files = dir.listFiles();
        if (files == null) throw new IOException("Cannot read update cache");
        for (File file : files) deleteRecursively(file);
    }

    static File downloadAndVerify(Context context, String version, Progress progress) throws Exception {
        File dir = new File(context.getCacheDir(), "updates");
        clearUpdatesCache(context);
        if (!dir.exists() && !dir.mkdirs()) throw new IOException("Update cache unavailable");
        File apk = new File(dir, "best-todo-" + version + ".apk");
        File temp = new File(dir, apk.getName() + ".part");
        try {
            download(UpdateCheck.apkUrl(version), temp, progress);
            String sums = new String(fetch(UpdateCheck.checksumsUrl(version)), "UTF-8");
            String expected = UpdateCheck.sha256For(sums, apk.getName());
            if (expected == null || !expected.equals(sha256(temp))) throw new IOException("APK checksum mismatch");
            verifyPackage(context, temp);
            if (!temp.renameTo(apk)) throw new IOException("Cannot store APK");
            return apk;
        } catch (Exception e) {
            delete(temp);
            delete(apk);
            throw e;
        }
    }

    private static void download(String url, File target, Progress progress) throws IOException {
        HttpURLConnection connection = null;
        try {
            connection = open(url);
            int code = connection.getResponseCode();
            if (code < 200 || code >= 300) throw new IOException("APK download failed: " + code);
            long total = connection.getContentLengthLong();
            int lastPercent = -1;
            long count = 0;
            try (InputStream in = connection.getInputStream(); FileOutputStream out = new FileOutputStream(target)) {
                byte[] buffer = new byte[32768];
                int read;
                while ((read = in.read(buffer)) != -1) {
                    out.write(buffer, 0, read);
                    count += read;
                    if (total > 0) {
                        int percent = (int) Math.min(100, count * 100 / total);
                        if (percent != lastPercent) {
                            lastPercent = percent;
                            progress.onProgress(percent);
                        }
                    }
                }
                out.getFD().sync();
            }
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private static byte[] fetch(String url) throws IOException {
        HttpURLConnection connection = null;
        try {
            connection = open(url);
            int code = connection.getResponseCode();
            if (code < 200 || code >= 300) throw new IOException("Checksum download failed: " + code);
            try (InputStream in = connection.getInputStream(); java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream()) {
                byte[] buffer = new byte[8192];
                int read;
                while ((read = in.read(buffer)) != -1) out.write(buffer, 0, read);
                return out.toByteArray();
            }
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private static HttpURLConnection open(String url) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        connection.setConnectTimeout(15000);
        connection.setReadTimeout(30000);
        connection.setInstanceFollowRedirects(true);
        return connection;
    }

    private static String sha256(File file) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new FileInputStream(file)) {
            byte[] buffer = new byte[32768];
            int read;
            while ((read = in.read(buffer)) != -1) digest.update(buffer, 0, read);
        }
        StringBuilder hex = new StringBuilder();
        for (byte value : digest.digest()) hex.append(String.format(java.util.Locale.ROOT, "%02x", value & 0xff));
        return hex.toString();
    }

    private static void verifyPackage(Context context, File apk) throws Exception {
        PackageManager pm = context.getPackageManager();
        PackageInfo installed = packageInfo(pm, context.getPackageName());
        int flags = Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
        PackageInfo archive = pm.getPackageArchiveInfo(apk.getAbsolutePath(), flags);
        if (archive == null || !context.getPackageName().equals(archive.packageName))
            throw new IOException("APK package mismatch");
        long installedCode = versionCode(installed);
        long archiveCode = versionCode(archive);
        if (archiveCode < installedCode || archive.versionName == null || installed.versionName == null
                || !UpdateCheck.isNewer(archive.versionName, installed.versionName))
            throw new IOException("APK version is not newer");
        if (!signatures(archive).equals(signatures(installed))) throw new IOException("APK signer mismatch");
    }

    private static PackageInfo packageInfo(PackageManager pm, String name) throws PackageManager.NameNotFoundException {
        if (Build.VERSION.SDK_INT >= 33)
            return pm.getPackageInfo(name, PackageManager.PackageInfoFlags.of(
                    Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES));
        return pm.getPackageInfo(name, Build.VERSION.SDK_INT >= 28
                ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES);
    }

    private static long versionCode(PackageInfo info) {
        return Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
    }

    private static List<String> signatures(PackageInfo info) throws Exception {
        Signature[] values;
        if (Build.VERSION.SDK_INT >= 28) {
            SigningInfo signing = info.signingInfo;
            if (signing == null) throw new IOException("APK signer unavailable");
            values = signing.hasMultipleSigners() ? signing.getApkContentsSigners() : signing.getSigningCertificateHistory();
        } else {
            values = info.signatures;
        }
        if (values == null || values.length == 0) throw new IOException("APK signer unavailable");
        List<String> hashes = new ArrayList<>();
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        for (Signature signature : values) {
            byte[] hash = digest.digest(signature.toByteArray());
            StringBuilder hex = new StringBuilder();
            for (byte value : hash) hex.append(String.format(java.util.Locale.ROOT, "%02x", value & 0xff));
            hashes.add(hex.toString());
        }
        Collections.sort(hashes);
        return hashes;
    }

    static void install(Context context, File apk) throws IOException {
        PackageInstaller installer = context.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        if (Build.VERSION.SDK_INT >= 31)
            params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
        int sessionId = installer.createSession(params);
        try (PackageInstaller.Session session = installer.openSession(sessionId);
             InputStream in = new FileInputStream(apk);
             java.io.OutputStream out = session.openWrite("base.apk", 0, apk.length())) {
            byte[] buffer = new byte[32768];
            int read;
            while ((read = in.read(buffer)) != -1) out.write(buffer, 0, read);
            session.fsync(out);
            Intent intent = new Intent(context, MainActivity.class).setAction(INSTALL_ACTION)
                    .putExtra("update_version", apk.getName().replace("best-todo-", "").replace(".apk", ""));
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= 31) flags |= PendingIntent.FLAG_MUTABLE;
            PendingIntent result = PendingIntent.getActivity(context, sessionId, intent, flags);
            session.commit(result.getIntentSender());
        } catch (IOException | RuntimeException e) {
            installer.abandonSession(sessionId);
            throw e;
        }
    }

    private static void delete(File file) {
        if (file.exists()) file.delete();
    }

    private static void deleteRecursively(File file) throws IOException {
        File[] children = file.listFiles();
        if (children != null) for (File child : children) deleteRecursively(child);
        if (!file.delete() && file.exists()) throw new IOException("Cannot clear update cache");
    }
}
