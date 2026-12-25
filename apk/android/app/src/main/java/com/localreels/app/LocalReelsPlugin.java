package com.localreels.app;

import android.app.Activity;
import android.content.ContentProviderClient;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.UriPermission;
import android.database.Cursor;
import android.net.Uri;
import android.os.RemoteException;
import android.os.SystemClock;
import android.provider.DocumentsContract;
import android.util.Log;
import android.view.Window;
import android.view.WindowManager;

import androidx.activity.result.ActivityResult;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.IOException;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(name = "LocalReels")
public class LocalReelsPlugin extends Plugin {

    private static final String TAG = "LocalReels";
    private static final String PREFS_NAME = "local_reels_prefs";
    private static final String KEY_TREE_URI = "tree_uri";
    private static final String KEY_TREE_NAME = "tree_name";

    private static final String[] PROJECTION_FULL = new String[]{
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE,
            DocumentsContract.Document.COLUMN_SIZE
    };

    private static final String[] PROJECTION_MIN = new String[]{
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE
    };

    private static final Set<String> OTHER_VIDEO_EXTS = new HashSet<>();
    static {
        Collections.addAll(OTHER_VIDEO_EXTS,
                "mkv", "3gp", "3gpp", "avi", "ts", "mts", "m2ts", "wmv", "flv", "mpg", "mpeg", "ogv", "asf");
    }

    private static final class FolderNode {
        final String docId;
        final String prefix;

        FolderNode(String docId, String prefix) {
            this.docId = docId;
            this.prefix = prefix;
        }
    }

    private ExecutorService scanExecutor;
    private LocalVideoServer videoServer;
    private boolean immersive = false;

    @Override
    public void load() {
        scanExecutor = Executors.newSingleThreadExecutor(r -> {
            Thread t = new Thread(r, "LocalReelsScanner");
            t.setDaemon(true);
            return t;
        });
        videoServer = new LocalVideoServer(getContext().getContentResolver());
    }

    @Override
    protected void handleOnDestroy() {
        if (videoServer != null) {
            videoServer.stop();
        }
        if (scanExecutor != null) {
            scanExecutor.shutdownNow();
        }
    }

    @PluginMethod
    public void getSavedFolder(PluginCall call) {
        SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String uriStr = prefs.getString(KEY_TREE_URI, null);
        String name = prefs.getString(KEY_TREE_NAME, "");
        if (uriStr == null || uriStr.isEmpty()) {
            JSObject out = new JSObject();
            out.put("uri", JSObject.NULL);
            out.put("name", "");
            out.put("hasPermission", false);
            call.resolve(out);
            return;
        }
        boolean hasPerm = hasPersistedReadPermission(uriStr);
        JSObject out = new JSObject();
        out.put("uri", uriStr);
        out.put("name", name != null ? name : "");
        out.put("hasPermission", hasPerm);
        call.resolve(out);
    }

    @PluginMethod
    public void pickFolder(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        intent.addFlags(
                Intent.FLAG_GRANT_READ_URI_PERMISSION
                        | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
                        | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
        );
        startActivityForResult(call, intent, "onFolderPicked");
    }

    @ActivityCallback
    private void onFolderPicked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            JSObject cancelled = new JSObject();
            cancelled.put("cancelled", true);
            call.resolve(cancelled);
            return;
        }

        Uri treeUri = result.getData().getData();

        try {
            getContext().getContentResolver().takePersistableUriPermission(
                    treeUri,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION
            );
        } catch (SecurityException ignored) {
            // Some third-party providers may ignore persistable flags; scan check will report status.
        }

        String name = extractFolderName(treeUri);
        SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit()
                .putString(KEY_TREE_URI, treeUri.toString())
                .putString(KEY_TREE_NAME, name)
                .apply();

        JSObject out = new JSObject();
        out.put("cancelled", false);
        out.put("uri", treeUri.toString());
        out.put("name", name);
        call.resolve(out);
    }

    @PluginMethod
    public void scanFolder(PluginCall call) {
        SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String uriStr = prefs.getString(KEY_TREE_URI, null);
        String folderName = prefs.getString(KEY_TREE_NAME, "");
        if (uriStr == null || uriStr.isEmpty() || !hasPersistedReadPermission(uriStr)) {
            call.reject("Folder permission missing or revoked");
            return;
        }

        final Uri treeUri = Uri.parse(uriStr);
        scanExecutor.execute(() -> {
            try {
                videoServer.start();
            } catch (IOException e) {
                call.reject("Could not start local video server: " + e.getMessage());
                return;
            }

            ContentResolver resolver = getContext().getContentResolver();
            String rootDocId = DocumentsContract.getTreeDocumentId(treeUri);
            JSArray files = new JSArray();
            Map<String, LocalVideoServer.VideoEntry> newEntries = new HashMap<>();
            Set<String> visited = new HashSet<>();
            ArrayDeque<FolderNode> queue = new ArrayDeque<>();
            queue.add(new FolderNode(rootDocId, ""));

            int idCounter = 1;
            int foldersScanned = 0;
            int skippedDirs = 0;
            int skippedHidden = 0;
            int otherVideoCount = 0;
            Map<String, Integer> otherExtCounts = new HashMap<>();
            List<String> errorSamples = new ArrayList<>();
            long lastProgressMs = 0L;

            ContentProviderClient client = null;
            try {
                client = acquireClient(resolver, treeUri);

                while (!queue.isEmpty()) {
                    FolderNode node = queue.poll();
                    if (node == null || node.docId == null || !visited.add(node.docId)) {
                        continue;
                    }

                    Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, node.docId);
                    Cursor cursor = null;
                    Exception queryError = null;

                    // Attempt 1: reused ContentProviderClient + full projection (fastest)
                    // Attempt 2: re-acquire client if provider restarted / DeadObjectException
                    // Attempt 3: minimal projection (in case provider rejects COLUMN_SIZE)
                    // Attempt 4: direct ContentResolver.query fallback
                    for (int attempt = 0; attempt < 4 && cursor == null; attempt++) {
                        try {
                            if (attempt == 0) {
                                if (client != null) {
                                    cursor = client.query(childrenUri, PROJECTION_FULL, null, null, null);
                                }
                            } else if (attempt == 1) {
                                closeQuietly(client);
                                client = acquireClient(resolver, treeUri);
                                if (client != null) {
                                    cursor = client.query(childrenUri, PROJECTION_FULL, null, null, null);
                                }
                            } else if (attempt == 2) {
                                if (client != null) {
                                    cursor = client.query(childrenUri, PROJECTION_MIN, null, null, null);
                                }
                            } else {
                                cursor = resolver.query(childrenUri, PROJECTION_MIN, null, null, null);
                            }
                            if (cursor != null) {
                                queryError = null;
                            }
                        } catch (RemoteException re) {
                            queryError = re;
                            closeQuietly(client);
                            client = null;
                        } catch (Exception e) {
                            queryError = e;
                        }
                    }

                    if (cursor == null) {
                        skippedDirs++;
                        String reason = queryError != null ? queryError.getClass().getSimpleName() : "null cursor";
                        Log.w(TAG, "Skipped folder '" + node.prefix + "': " + reason);
                        if (errorSamples.size() < 3) {
                            errorSamples.add((node.prefix.isEmpty() ? "/" : node.prefix) + " (" + reason + ")");
                        }
                        continue;
                    }

                    foldersScanned++;
                    List<FolderNode> childDirs = new ArrayList<>();

                    // Read entire directory and CLOSE cursor immediately before opening any child folder.
                    // Keeping only 1 cursor open at a time avoids CursorWindow / ashmem exhaustion on deep trees.
                    try (Cursor c = cursor) {
                        int docIdIdx = c.getColumnIndex(DocumentsContract.Document.COLUMN_DOCUMENT_ID);
                        int nameIdx = c.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME);
                        int mimeIdx = c.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE);
                        int sizeIdx = c.getColumnIndex(DocumentsContract.Document.COLUMN_SIZE);

                        if (docIdIdx < 0 || nameIdx < 0) {
                            skippedDirs++;
                            Log.w(TAG, "Missing required columns in folder '" + node.prefix + "'");
                            continue;
                        }

                        while (c.moveToNext()) {
                            try {
                                String docId = c.getString(docIdIdx);
                                String displayName = c.getString(nameIdx);
                                String mimeType = mimeIdx >= 0 && !c.isNull(mimeIdx) ? c.getString(mimeIdx) : "";
                                long size = sizeIdx >= 0 && !c.isNull(sizeIdx) ? c.getLong(sizeIdx) : -1L;

                                if (docId == null || displayName == null || displayName.isEmpty()
                                        || ".".equals(displayName) || "..".equals(displayName)) {
                                    continue;
                                }
                                String lowerName = displayName.toLowerCase(Locale.ROOT);
                                if (displayName.startsWith("._")
                                        || (DocumentsContract.Document.MIME_TYPE_DIR.equalsIgnoreCase(mimeType)
                                                && ".thumbnails".equals(lowerName))) {
                                    skippedHidden++;
                                    continue;
                                }

                                if (DocumentsContract.Document.MIME_TYPE_DIR.equalsIgnoreCase(mimeType)) {
                                    childDirs.add(new FolderNode(docId, node.prefix + displayName + "/"));
                                } else if (isSupportedVideo(displayName, mimeType)) {
                                    String id = String.valueOf(idCounter++);
                                    Uri docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId);
                                    String resolvedMime = resolveMimeType(displayName, mimeType);
                                    newEntries.put(id, new LocalVideoServer.VideoEntry(docUri, resolvedMime, size));

                                    String path = node.prefix + displayName;
                                    String folder = node.prefix.isEmpty()
                                            ? "/"
                                            : node.prefix.substring(0, node.prefix.length() - 1);

                                    JSObject item = new JSObject();
                                    item.put("name", displayName);
                                    item.put("path", path);
                                    item.put("folder", folder);
                                    item.put("url", videoServer.buildVideoUrl(id));
                                    files.put(item);
                                } else {
                                    String ext = getExtension(displayName);
                                    if (OTHER_VIDEO_EXTS.contains(ext) || mimeType.toLowerCase(Locale.ROOT).startsWith("video/")) {
                                        otherVideoCount++;
                                        String label = ext.isEmpty() ? "video" : "." + ext;
                                        Integer prev = otherExtCounts.get(label);
                                        otherExtCounts.put(label, prev == null ? 1 : prev + 1);
                                    }
                                }
                            } catch (Exception rowErr) {
                                Log.w(TAG, "Skipped unreadable row in '" + node.prefix + "': " + rowErr.getMessage());
                            }
                        }
                    } catch (Exception readErr) {
                        skippedDirs++;
                        Log.w(TAG, "Error reading folder '" + node.prefix + "': " + readErr.getMessage());
                        if (errorSamples.size() < 3) {
                            errorSamples.add((node.prefix.isEmpty() ? "/" : node.prefix) + " (" + readErr.getClass().getSimpleName() + ")");
                        }
                    }

                    for (FolderNode child : childDirs) {
                        queue.add(child);
                    }

                    long now = SystemClock.uptimeMillis();
                    if (now - lastProgressMs >= 120L) {
                        lastProgressMs = now;
                        JSObject prog = new JSObject();
                        prog.put("count", files.length());
                        prog.put("folders", foldersScanned);
                        notifyListeners("scanProgress", prog);
                    }
                }

                videoServer.setEntries(newEntries);

                JSArray otherExts = new JSArray();
                List<Map.Entry<String, Integer>> sortedExts = new ArrayList<>(otherExtCounts.entrySet());
                sortedExts.sort((a, b) -> Integer.compare(b.getValue(), a.getValue()));
                for (int i = 0; i < Math.min(4, sortedExts.size()); i++) {
                    otherExts.put(sortedExts.get(i).getKey() + ":" + sortedExts.get(i).getValue());
                }

                JSObject stats = new JSObject();
                stats.put("foldersScanned", foldersScanned);
                stats.put("skippedDirs", skippedDirs);
                stats.put("skippedHidden", skippedHidden);
                stats.put("otherVideoCount", otherVideoCount);
                stats.put("otherExts", otherExts);
                JSArray errArr = new JSArray();
                for (String s : errorSamples) errArr.put(s);
                stats.put("errorSamples", errArr);

                Log.i(TAG, "Scan done: videos=" + files.length()
                        + ", folders=" + foldersScanned
                        + ", skippedDirs=" + skippedDirs
                        + ", skippedHidden=" + skippedHidden
                        + ", otherVideos=" + otherVideoCount);

                JSObject res = new JSObject();
                res.put("uri", uriStr);
                res.put("name", folderName != null ? folderName : "");
                res.put("files", files);
                res.put("stats", stats);
                call.resolve(res);
            } catch (SecurityException se) {
                call.reject("Folder permission expired: " + se.getMessage());
            } catch (Exception e) {
                call.reject("Scan failed: " + e.getMessage());
            } finally {
                closeQuietly(client);
            }
        });
    }

    @PluginMethod
    public void setKeepScreenOn(PluginCall call) {
        final boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        final Activity activity = getActivity();
        if (activity == null) {
            call.resolve();
            return;
        }
        activity.runOnUiThread(() -> {
            Window window = activity.getWindow();
            if (window != null) {
                if (on) {
                    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                } else {
                    window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                }
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void setFullscreen(PluginCall call) {
        final boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        final Activity activity = getActivity();
        if (activity == null) {
            call.resolve();
            return;
        }
        activity.runOnUiThread(() -> {
            immersive = on;
            if (activity instanceof MainActivity) {
                ((MainActivity) activity).setImmersiveMode(on);
            } else {
                Window window = activity.getWindow();
                if (window != null) {
                    WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, window.getDecorView());
                    controller.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                    if (on) {
                        controller.hide(WindowInsetsCompat.Type.systemBars());
                    } else {
                        controller.show(WindowInsetsCompat.Type.systemBars());
                    }
                }
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void toggleFullscreen(PluginCall call) {
        final Activity activity = getActivity();
        if (activity == null) {
            call.resolve();
            return;
        }
        activity.runOnUiThread(() -> {
            immersive = !immersive;
            if (activity instanceof MainActivity) {
                ((MainActivity) activity).setImmersiveMode(immersive);
            } else {
                Window window = activity.getWindow();
                if (window != null) {
                    WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, window.getDecorView());
                    if (immersive) {
                        controller.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                        controller.hide(WindowInsetsCompat.Type.systemBars());
                    } else {
                        controller.show(WindowInsetsCompat.Type.systemBars());
                    }
                }
            }
            call.resolve();
        });
    }

    private static ContentProviderClient acquireClient(ContentResolver resolver, Uri treeUri) {
        try {
            return resolver.acquireUnstableContentProviderClient(treeUri);
        } catch (Exception e) {
            return null;
        }
    }

    private static void closeQuietly(ContentProviderClient client) {
        if (client != null) {
            try {
                client.close();
            } catch (Exception ignored) {
            }
        }
    }

    private boolean hasPersistedReadPermission(String uriStr) {
        List<UriPermission> perms = getContext().getContentResolver().getPersistedUriPermissions();
        for (UriPermission p : perms) {
            if (uriStr.equals(p.getUri().toString()) && p.isReadPermission()) {
                return true;
            }
        }
        return false;
    }

    private static String extractFolderName(Uri treeUri) {
        try {
            String docId = DocumentsContract.getTreeDocumentId(treeUri);
            if (docId != null && !docId.isEmpty()) {
                int slash = docId.lastIndexOf('/');
                if (slash >= 0 && slash < docId.length() - 1) {
                    return docId.substring(slash + 1);
                }
                int colon = docId.lastIndexOf(':');
                if (colon >= 0 && colon < docId.length() - 1) {
                    return docId.substring(colon + 1);
                }
                return docId;
            }
        } catch (Exception ignored) {
        }
        String last = treeUri.getLastPathSegment();
        return last != null ? last : "Videos";
    }

    private static String getExtension(String filename) {
        String trimmed = filename.trim();
        int dot = trimmed.lastIndexOf('.');
        if (dot < 0 || dot == trimmed.length() - 1) return "";
        return trimmed.substring(dot + 1).toLowerCase(Locale.ROOT);
    }

    private static boolean isSupportedVideo(String filename, String providerMime) {
        String ext = getExtension(filename);
        if ("mp4".equals(ext) || "webm".equals(ext) || "m4v".equals(ext) || "mov".equals(ext)) {
            return true;
        }
        if (providerMime != null) {
            String m = providerMime.toLowerCase(Locale.ROOT);
            return "video/mp4".equals(m)
                    || "video/webm".equals(m)
                    || "video/quicktime".equals(m)
                    || "video/x-m4v".equals(m)
                    || "video/mp4v-es".equals(m);
        }
        return false;
    }

    private static String resolveMimeType(String filename, String providerMime) {
        String ext = getExtension(filename);
        if ("mp4".equals(ext) || "m4v".equals(ext)) return "video/mp4";
        if ("webm".equals(ext)) return "video/webm";
        if ("mov".equals(ext)) return "video/quicktime";
        if (providerMime != null && providerMime.toLowerCase(Locale.ROOT).startsWith("video/")) {
            return providerMime;
        }
        return "video/mp4";
    }
}
