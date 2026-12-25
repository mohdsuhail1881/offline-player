package com.localreels.app;

import android.content.ContentResolver;
import android.net.Uri;
import android.os.ParcelFileDescriptor;

import java.io.BufferedOutputStream;
import java.io.BufferedReader;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Collections;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Token-protected loopback HTTP/1.1 range server that streams SAF content:// URIs
 * to the Android WebView <video> element with instant seek/scrub support.
 */
final class LocalVideoServer {

    static final class VideoEntry {
        final Uri uri;
        final String mime;
        final long size;

        VideoEntry(Uri uri, String mime, long size) {
            this.uri = uri;
            this.mime = mime;
            this.size = size;
        }
    }

    private static final int BUFFER_SIZE = 64 * 1024;
    private static final String VIDEO_PREFIX = "/video/";

    private final ContentResolver resolver;
    private final String token;
    private final ExecutorService workers;
    private volatile ServerSocket serverSocket;
    private volatile Thread acceptThread;
    private volatile boolean running;
    private volatile Map<String, VideoEntry> entries = Collections.emptyMap();

    LocalVideoServer(ContentResolver resolver) {
        this.resolver = resolver;
        this.token = generateToken();
        this.workers = Executors.newCachedThreadPool(r -> {
            Thread t = new Thread(r, "LocalVideoWorker");
            t.setDaemon(true);
            return t;
        });
    }

    synchronized String start() throws IOException {
        if (running && serverSocket != null && !serverSocket.isClosed()) {
            return getBaseUrl();
        }
        serverSocket = new ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"));
        running = true;
        acceptThread = new Thread(this::acceptLoop, "LocalVideoAccept");
        acceptThread.setDaemon(true);
        acceptThread.start();
        return getBaseUrl();
    }

    String getBaseUrl() {
        ServerSocket ss = serverSocket;
        if (ss == null) return null;
        return "http://127.0.0.1:" + ss.getLocalPort();
    }

    String buildVideoUrl(String id) {
        return getBaseUrl() + VIDEO_PREFIX + id + "?token=" + token;
    }

    void setEntries(Map<String, VideoEntry> newEntries) {
        this.entries = Collections.unmodifiableMap(new HashMap<>(newEntries));
    }

    synchronized void stop() {
        running = false;
        entries = Collections.emptyMap();
        if (serverSocket != null) {
            try {
                serverSocket.close();
            } catch (IOException ignored) {
            }
            serverSocket = null;
        }
        workers.shutdownNow();
    }

    private void acceptLoop() {
        while (running) {
            ServerSocket ss = serverSocket;
            if (ss == null || ss.isClosed()) break;
            try {
                Socket client = ss.accept();
                client.setTcpNoDelay(true);
                client.setSoTimeout(30000);
                workers.execute(() -> handleClient(client));
            } catch (IOException e) {
                if (!running) break;
            }
        }
    }

    private void handleClient(Socket socket) {
        try (Socket s = socket;
             InputStream rawIn = s.getInputStream();
             BufferedReader reader = new BufferedReader(new InputStreamReader(rawIn, StandardCharsets.US_ASCII));
             OutputStream out = new BufferedOutputStream(s.getOutputStream(), BUFFER_SIZE)) {

            String requestLine = reader.readLine();
            if (requestLine == null || requestLine.isEmpty()) return;

            String[] parts = requestLine.split(" ");
            if (parts.length < 2) {
                sendSimple(out, 400, "Bad Request", null);
                return;
            }

            String method = parts[0].toUpperCase(Locale.ROOT);
            String target = parts[1];

            String rangeHeader = null;
            String line;
            while ((line = reader.readLine()) != null && !line.isEmpty()) {
                int colon = line.indexOf(':');
                if (colon > 0) {
                    String name = line.substring(0, colon).trim();
                    if ("range".equalsIgnoreCase(name)) {
                        rangeHeader = line.substring(colon + 1).trim();
                    }
                }
            }

            if (!"GET".equals(method) && !"HEAD".equals(method)) {
                sendSimple(out, 405, "Method Not Allowed", null);
                return;
            }

            String path = target;
            String query = "";
            int qIdx = target.indexOf('?');
            if (qIdx >= 0) {
                path = target.substring(0, qIdx);
                query = target.substring(qIdx + 1);
            }

            if (!path.startsWith(VIDEO_PREFIX)) {
                sendSimple(out, 404, "Not Found", null);
                return;
            }

            String reqToken = extractQueryParam(query, "token");
            if (reqToken == null || !MessageDigest.isEqual(
                    token.getBytes(StandardCharsets.US_ASCII),
                    reqToken.getBytes(StandardCharsets.US_ASCII))) {
                sendSimple(out, 403, "Forbidden", null);
                return;
            }

            String id = path.substring(VIDEO_PREFIX.length());
            VideoEntry entry = entries.get(id);
            if (entry == null) {
                sendSimple(out, 404, "Not Found", null);
                return;
            }

            serveEntry(out, entry, rangeHeader, "HEAD".equals(method));
        } catch (IOException ignored) {
            // Client aborted connection (common during fast reel swiping).
        }
    }

    private void serveEntry(OutputStream out, VideoEntry entry, String rangeHeader, boolean headOnly) throws IOException {
        ParcelFileDescriptor pfd = null;
        FileInputStream fis = null;
        try {
            try {
                pfd = resolver.openFileDescriptor(entry.uri, "r");
            } catch (SecurityException | IllegalArgumentException e) {
                sendSimple(out, 404, "Not Found", null);
                return;
            }
            if (pfd == null) {
                sendSimple(out, 404, "Not Found", null);
                return;
            }

            long totalSize = entry.size;
            if (totalSize <= 0) {
                long statSize = pfd.getStatSize();
                if (statSize > 0) totalSize = statSize;
            }

            long start = 0;
            long end = totalSize > 0 ? totalSize - 1 : -1;
            boolean isPartial = false;

            if (rangeHeader != null && rangeHeader.toLowerCase(Locale.ROOT).startsWith("bytes=") && totalSize > 0) {
                String spec = rangeHeader.substring(6).trim();
                int comma = spec.indexOf(',');
                if (comma >= 0) spec = spec.substring(0, comma).trim();
                int dash = spec.indexOf('-');
                if (dash < 0) {
                    sendSimple(out, 416, "Range Not Satisfiable", "bytes */" + totalSize);
                    return;
                }
                String startStr = spec.substring(0, dash).trim();
                String endStr = spec.substring(dash + 1).trim();
                try {
                    if (startStr.isEmpty()) {
                        long suffix = Long.parseLong(endStr);
                        if (suffix <= 0) {
                            sendSimple(out, 416, "Range Not Satisfiable", "bytes */" + totalSize);
                            return;
                        }
                        start = Math.max(0, totalSize - suffix);
                        end = totalSize - 1;
                    } else {
                        start = Long.parseLong(startStr);
                        end = endStr.isEmpty() ? totalSize - 1 : Math.min(totalSize - 1, Long.parseLong(endStr));
                    }
                } catch (NumberFormatException e) {
                    sendSimple(out, 416, "Range Not Satisfiable", "bytes */" + totalSize);
                    return;
                }
                if (start < 0 || start >= totalSize || end < start) {
                    sendSimple(out, 416, "Range Not Satisfiable", "bytes */" + totalSize);
                    return;
                }
                isPartial = true;
            }

            StringBuilder headers = new StringBuilder(256);
            headers.append(isPartial ? "HTTP/1.1 206 Partial Content\r\n" : "HTTP/1.1 200 OK\r\n");
            headers.append("Content-Type: ").append(entry.mime).append("\r\n");
            headers.append("Accept-Ranges: bytes\r\n");
            headers.append("Cache-Control: no-store\r\n");
            headers.append("Connection: close\r\n");

            long contentLength = -1;
            if (totalSize > 0) {
                contentLength = (end - start) + 1;
                headers.append("Content-Length: ").append(contentLength).append("\r\n");
                if (isPartial) {
                    headers.append("Content-Range: bytes ")
                           .append(start).append('-').append(end).append('/').append(totalSize)
                           .append("\r\n");
                }
            }
            headers.append("\r\n");
            out.write(headers.toString().getBytes(StandardCharsets.US_ASCII));
            out.flush();

            if (headOnly) return;

            fis = new FileInputStream(pfd.getFileDescriptor());
            if (start > 0) {
                boolean sought = false;
                try {
                    FileChannel channel = fis.getChannel();
                    channel.position(start);
                    sought = true;
                } catch (IOException ignored) {
                }
                if (!sought) {
                    skipFully(fis, start);
                }
            }

            byte[] buf = new byte[BUFFER_SIZE];
            long remaining = contentLength;
            while (remaining != 0) {
                int toRead = remaining > 0 ? (int) Math.min(buf.length, remaining) : buf.length;
                int read = fis.read(buf, 0, toRead);
                if (read < 0) break;
                out.write(buf, 0, read);
                if (remaining > 0) remaining -= read;
            }
            out.flush();
        } finally {
            if (fis != null) {
                try { fis.close(); } catch (IOException ignored) {}
            }
            if (pfd != null) {
                try { pfd.close(); } catch (IOException ignored) {}
            }
        }
    }

    private static void skipFully(InputStream in, long count) throws IOException {
        long remaining = count;
        byte[] discard = new byte[16 * 1024];
        while (remaining > 0) {
            long skipped = in.skip(remaining);
            if (skipped > 0) {
                remaining -= skipped;
            } else {
                int read = in.read(discard, 0, (int) Math.min(discard.length, remaining));
                if (read < 0) break;
                remaining -= read;
            }
        }
    }

    private static void sendSimple(OutputStream out, int code, String reason, String contentRange) throws IOException {
        StringBuilder sb = new StringBuilder();
        sb.append("HTTP/1.1 ").append(code).append(' ').append(reason).append("\r\n");
        sb.append("Content-Length: 0\r\n");
        if (contentRange != null) {
            sb.append("Content-Range: ").append(contentRange).append("\r\n");
        }
        sb.append("Connection: close\r\n\r\n");
        out.write(sb.toString().getBytes(StandardCharsets.US_ASCII));
        out.flush();
    }

    private static String extractQueryParam(String query, String key) {
        if (query == null || query.isEmpty()) return null;
        String[] pairs = query.split("&");
        for (String pair : pairs) {
            int eq = pair.indexOf('=');
            if (eq > 0 && key.equals(pair.substring(0, eq))) {
                return pair.substring(eq + 1);
            }
        }
        return null;
    }

    private static String generateToken() {
        byte[] bytes = new byte[16];
        new SecureRandom().nextBytes(bytes);
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(String.format(Locale.ROOT, "%02x", b));
        }
        return sb.toString();
    }
}
