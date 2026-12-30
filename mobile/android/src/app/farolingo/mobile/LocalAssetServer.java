package app.farolingo.mobile;

import android.content.res.AssetManager;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Servidor HTTP/1.1 local (127.0.0.1) embutido no aplicativo Android.
 *
 * Serve os arquivos embutidos em `assets/www/` em um contexto seguro (`127.0.0.1`),
 * permitindo que ES Modules (`import`/`export`), IndexedDB, WebAssembly (`sql.js`
 * para pacotes `.apkg`), gravação de microfone, sincronização em tempo real e a
 * ponte oficial de Login com Google via navegador do sistema funcionem com perfeição.
 */
public final class LocalAssetServer {
    private static final int MAX_BODY_BYTES = 64 * 1024 * 1024;
    private final AssetManager assets;
    private final File machineDataDir;
    private final Object fileLock = new Object();
    private final Map<String, String> oauthResultsBySid = new ConcurrentHashMap<>();
    private ServerSocket serverSocket;
    private ServerSocket serverSocketV6;
    private ExecutorService pool;
    private volatile boolean running = false;
    private int boundPort = 45732;

    public LocalAssetServer(AssetManager assets, File machineDataDir) {
        this.assets = assets;
        this.machineDataDir = machineDataDir;
        if (this.machineDataDir != null && !this.machineDataDir.exists()) {
            this.machineDataDir.mkdirs();
        }
    }

    public int getBoundPort() {
        return boundPort;
    }

    static boolean isValidOAuthSid(String sid) {
        if (sid == null || !sid.startsWith("sid-") || sid.length() < 24 || sid.length() > 80) {
            return false;
        }
        if (sid.equals("sid-latest") || sid.equals("sid-default")) return false;
        for (int i = 4; i < sid.length(); i++) {
            char c = sid.charAt(i);
            boolean asciiAlphaNumeric = (c >= 'a' && c <= 'z') ||
                (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9');
            if (!asciiAlphaNumeric && c != '-') return false;
        }
        return true;
    }

    public void putOAuthResult(String sid, String jsonPayload) {
        if (isValidOAuthSid(sid) && jsonPayload != null) {
            oauthResultsBySid.put(sid, jsonPayload);
        }
    }

    public String consumeOAuthResult(String sid) {
        if (!isValidOAuthSid(sid)) return null;
        return oauthResultsBySid.remove(sid);
    }

    public synchronized int start(int preferredPort) throws IOException {
        if (running && serverSocket != null && !serverSocket.isClosed()) {
            return boundPort;
        }

        InetAddress loopbackV4 = InetAddress.getByName("127.0.0.1");
        IOException lastError = null;

        for (int port = preferredPort; port <= preferredPort + 20; port++) {
            ServerSocket candidate = null;
            try {
                candidate = new ServerSocket();
                candidate.setReuseAddress(true);
                candidate.bind(new InetSocketAddress(loopbackV4, port), 50);
                serverSocket = candidate;
                boundPort = port;
                break;
            } catch (IOException err) {
                lastError = err;
                if (candidate != null) {
                    try {
                        candidate.close();
                    } catch (IOException ignored) {}
                }
            }
        }

        if (serverSocket == null) {
            serverSocket = new ServerSocket(0, 50, loopbackV4);
            boundPort = serverSocket.getLocalPort();
        }

        try {
            InetAddress loopbackV6 = InetAddress.getByName("::1");
            serverSocketV6 = new ServerSocket(boundPort, 50, loopbackV6);
        } catch (Exception ignored) {
            serverSocketV6 = null;
        }

        running = true;
        pool = Executors.newCachedThreadPool();
        pool.execute(() -> acceptLoop(serverSocket));
        if (serverSocketV6 != null) {
            pool.execute(() -> acceptLoop(serverSocketV6));
        }
        if (boundPort <= 0 && lastError != null) {
            throw lastError;
        }
        return boundPort;
    }

    public synchronized void stop() {
        running = false;
        if (serverSocket != null) {
            try {
                serverSocket.close();
            } catch (IOException ignored) {}
            serverSocket = null;
        }
        if (serverSocketV6 != null) {
            try {
                serverSocketV6.close();
            } catch (IOException ignored) {}
            serverSocketV6 = null;
        }
        if (pool != null) {
            pool.shutdownNow();
            pool = null;
        }
    }

    private void acceptLoop(ServerSocket listener) {
        while (running && listener != null && !listener.isClosed()) {
            try {
                final Socket client = listener.accept();
                if (pool != null && !pool.isShutdown()) {
                    pool.execute(() -> handleClient(client));
                } else {
                    client.close();
                }
            } catch (IOException ignored) {
                if (!running) break;
            }
        }
    }

    private static String readAsciiLine(InputStream in) throws IOException {
        ByteArrayOutputStream line = new ByteArrayOutputStream(128);
        int b;
        boolean gotAny = false;
        while ((b = in.read()) != -1) {
            gotAny = true;
            if (b == '\n') break;
            if (b != '\r') line.write(b);
        }
        if (!gotAny && line.size() == 0) return null;
        return new String(line.toByteArray(), StandardCharsets.UTF_8);
    }

    private static String extractQueryParam(String query, String key) {
        if (query == null || query.isEmpty()) return "";
        for (String pair : query.split("&")) {
            int eq = pair.indexOf('=');
            String k = eq >= 0 ? pair.substring(0, eq) : pair;
            String v = eq >= 0 ? pair.substring(eq + 1) : "";
            try {
                if (URLDecoder.decode(k, "UTF-8").equals(key)) {
                    return URLDecoder.decode(v, "UTF-8");
                }
            } catch (Exception ignored) {}
        }
        return "";
    }

    private boolean isLoopbackAuthority(String hostHeader) {
        if (hostHeader == null) return false;
        String norm = hostHeader.trim().toLowerCase(Locale.ROOT);
        return norm.equals("localhost:" + boundPort)
                || norm.equals("127.0.0.1:" + boundPort)
                || norm.equals("[::1]:" + boundPort);
    }

    private boolean isAllowedHostHeader(String hostHeader) {
        /* Host é obrigatório em HTTP/1.1 e deve apontar para a porta realmente vinculada. */
        return isLoopbackAuthority(hostHeader);
    }

    private boolean isAllowedInternalOrigin(String originHeader, String secFetchSite) {
        String origin = originHeader == null ? null : originHeader.trim().toLowerCase(Locale.ROOT);
        String fetchSite = secFetchSite == null ? null : secFetchSite.trim().toLowerCase(Locale.ROOT);
        boolean localOrigin = origin != null && (
                origin.equals("http://localhost:" + boundPort)
                        || origin.equals("http://127.0.0.1:" + boundPort)
                        || origin.equals("http://[::1]:" + boundPort));
        boolean sameOriginFetch = "same-origin".equals(fetchSite);
        /* Se um sinal existe, ele não pode contradizer o outro. */
        if (origin != null && !localOrigin) return false;
        if (fetchSite != null && !sameOriginFetch) return false;
        /* Sem nenhum dos dois sinais, não há prova de same-origin. */
        return localOrigin || sameOriginFetch;
    }

    private void handleClient(Socket client) {
        try (Socket sock = client) {
            sock.setSoTimeout(20000);
            InputStream in = sock.getInputStream();
            OutputStream out = sock.getOutputStream();

            String requestLine = readAsciiLine(in);
            if (requestLine == null || requestLine.isEmpty()) return;

            long contentLength = 0;
            String hostHeader = null;
            String originHeader = null;
            String secFetchSite = null;
            boolean hostSeen = false;
            boolean originSeen = false;
            boolean fetchSeen = false;
            boolean duplicateHost = false;
            boolean duplicateOriginMetadata = false;
            boolean invalidContentLength = false;
            boolean contentLengthSeen = false;
            String hdr;
            while ((hdr = readAsciiLine(in)) != null && !hdr.isEmpty()) {
                int colon = hdr.indexOf(':');
                if (colon > 0) {
                    String rawName = hdr.substring(0, colon);
                    String hName = rawName.trim().toLowerCase(Locale.ROOT);
                    String hVal = hdr.substring(colon + 1).trim();
                    if (hName.equals("host")) {
                        if (hostSeen) duplicateHost = true;
                        hostSeen = true;
                        hostHeader = hVal;
                    } else if (hName.equals("origin")) {
                        if (originSeen) duplicateOriginMetadata = true;
                        originSeen = true;
                        originHeader = hVal;
                    } else if (hName.equals("sec-fetch-site")) {
                        if (fetchSeen) duplicateOriginMetadata = true;
                        fetchSeen = true;
                        secFetchSite = hVal;
                    } else if (hName.equals("content-length")) {
                        if (contentLengthSeen) invalidContentLength = true;
                        contentLengthSeen = true;
                        try {
                            contentLength = Long.parseLong(hVal);
                        } catch (NumberFormatException ignored) {
                            invalidContentLength = true;
                        }
                    }
                }
            }

            String[] parts = requestLine.split(" ");
            if (parts.length < 2) return;
            String method = parts[0].toUpperCase(Locale.ROOT);
            String fullTarget = parts[1];
            boolean headOnly = method.equals("HEAD");

            if (!hostSeen || duplicateHost || !isAllowedHostHeader(hostHeader)) {
                sendResponse(out, 403, "Forbidden", "application/json; charset=utf-8", "{\"error\":\"forbidden_host\"}".getBytes(StandardCharsets.UTF_8), headOnly);
                return;
            }
            if (duplicateOriginMetadata || invalidContentLength) {
                sendResponse(out, 400, "Bad Request", "application/json; charset=utf-8", "{\"error\":\"ambiguous_headers\"}".getBytes(StandardCharsets.UTF_8), headOnly);
                return;
            }

            if (method.equals("OPTIONS")) {
                if (!isAllowedInternalOrigin(originHeader, secFetchSite)) {
                    sendResponse(out, 403, "Forbidden", "application/json; charset=utf-8", "{\"error\":\"forbidden_origin\"}".getBytes(StandardCharsets.UTF_8), true);
                } else {
                    sendResponse(out, 204, "No Content", "text/plain", new byte[0], true);
                }
                return;
            }

            String rawPath = fullTarget;
            String rawQuery = "";
            int qIdx = rawPath.indexOf('?');
            if (qIdx >= 0) {
                rawQuery = rawPath.substring(qIdx + 1);
                rawPath = rawPath.substring(0, qIdx);
            }
            int hIdx = rawPath.indexOf('#');
            if (hIdx >= 0) rawPath = rawPath.substring(0, hIdx);

            String decoded = URLDecoder.decode(rawPath, "UTF-8");

            if (decoded.startsWith("/__") && !isAllowedInternalOrigin(originHeader, secFetchSite)) {
                sendResponse(out, 403, "Forbidden", "application/json; charset=utf-8", "{\"error\":\"forbidden_origin\"}".getBytes(StandardCharsets.UTF_8), headOnly);
                return;
            }

            if (contentLength < 0 || contentLength > MAX_BODY_BYTES) {
                sendResponse(out, 413, "Payload Too Large", "application/json; charset=utf-8", "{\"error\":\"payload_too_large\"}".getBytes(StandardCharsets.UTF_8), headOnly);
                return;
            }

            // Sinais leves de ciclo de vida
            if (decoded.equals("/__farolingo_heartbeat") || decoded.equals("/__farolingo_bye")) {
                byte[] okJson = "{\"ok\":true}".getBytes(StandardCharsets.UTF_8);
                sendResponse(out, 200, "OK", "application/json; charset=utf-8", okJson, headOnly);
                return;
            }

            // Persistência nativa de sessão e dados de conta em `getFilesDir()/machine_data`
            // (protege contra mudança transitória de porta ou limpeza de cache do WebView)
            if (decoded.equals("/__farolingo_machine_auth") && machineDataDir != null) {
                File authFile = new File(machineDataDir, "machine_auth.json");
                if (method.equals("POST")) {
                    byte[] bodyBytes = readRequestBodyExact(in, contentLength, 512 * 1024);
                    writeFileAtomic(authFile, bodyBytes);
                    sendResponse(out, 200, "OK", "application/json; charset=utf-8", "{\"ok\":true}".getBytes(StandardCharsets.UTF_8), false);
                } else if (method.equals("DELETE")) {
                    synchronized (fileLock) {
                        if (authFile.exists()) authFile.delete();
                    }
                    sendResponse(out, 200, "OK", "application/json; charset=utf-8", "{\"ok\":true}".getBytes(StandardCharsets.UTF_8), false);
                } else {
                    byte[] saved = readDiskFile(authFile);
                    if (saved != null) {
                        sendResponse(out, 200, "OK", "application/json; charset=utf-8", saved, headOnly);
                    } else {
                        sendResponse(out, 200, "OK", "application/json; charset=utf-8", "{}".getBytes(StandardCharsets.UTF_8), headOnly);
                    }
                }
                return;
            }

            if (decoded.equals("/__farolingo_machine_userdata") && machineDataDir != null) {
                String rawUid = extractQueryParam(rawQuery, "uid");
                String safeUid = sanitizeFileToken(rawUid);
                File dataFile = new File(machineDataDir, "userdata_" + safeUid + ".json");
                if (method.equals("POST")) {
                    byte[] bodyBytes = readRequestBodyExact(in, contentLength, MAX_BODY_BYTES);
                    writeFileAtomic(dataFile, bodyBytes);
                    sendResponse(out, 200, "OK", "application/json; charset=utf-8", "{\"ok\":true}".getBytes(StandardCharsets.UTF_8), false);
                } else {
                    byte[] saved = readDiskFile(dataFile);
                    if (saved != null) {
                        sendResponse(out, 200, "OK", "application/json; charset=utf-8", saved, headOnly);
                    } else {
                        sendResponse(out, 404, "Not Found", "application/json; charset=utf-8", "{\"empty\":true}".getBytes(StandardCharsets.UTF_8), headOnly);
                    }
                }
                return;
            }

            // Ponte local segura para conclusão do Login com Google via navegador oficial do Android
            if (decoded.equals("/__farolingo_oauth_bridge")) {
                String sid = extractQueryParam(rawQuery, "sid");
                if (!isValidOAuthSid(sid)) {
                    byte[] invalidJson = "{\"error\":\"invalid_sid\"}".getBytes(StandardCharsets.UTF_8);
                    sendResponse(out, 403, "Forbidden", "application/json; charset=utf-8", invalidJson, false);
                    return;
                }

                if (method.equals("POST")) {
                    byte[] bodyBytes = readRequestBodyExact(in, contentLength, 262144);
                    String bodyStr = new String(bodyBytes, StandardCharsets.UTF_8);
                    putOAuthResult(sid, bodyStr);
                    byte[] okJson = "{\"ok\":true}".getBytes(StandardCharsets.UTF_8);
                    sendResponse(out, 200, "OK", "application/json; charset=utf-8", okJson, false);
                    return;
                }

                String found = consumeOAuthResult(sid);
                if (found != null) {
                    sendResponse(out, 200, "OK", "application/json; charset=utf-8", found.getBytes(StandardCharsets.UTF_8), headOnly);
                } else {
                    byte[] waitJson = "{\"pending\":true}".getBytes(StandardCharsets.UTF_8);
                    sendResponse(out, 200, "OK", "application/json; charset=utf-8", waitJson, headOnly);
                }
                return;
            }

            if (decoded.equals("/") || decoded.isEmpty()) {
                decoded = "/index.html";
            }
            if (decoded.contains("..")) {
                sendResponse(out, 403, "Forbidden", "text/plain", new byte[0], headOnly);
                return;
            }

            String assetPath = "www" + (decoded.startsWith("/") ? decoded : "/" + decoded);
            byte[] payload = readAssetBytes(assetPath);
            if (payload != null) {
                sendResponse(out, 200, "OK", guessMimeType(assetPath), payload, headOnly);
            } else {
                byte[] msg = "Not Found".getBytes(StandardCharsets.UTF_8);
                sendResponse(out, 404, "Not Found", "text/plain; charset=utf-8", msg, headOnly);
            }
        } catch (Exception ignored) {}
    }

    private static byte[] readRequestBodyExact(InputStream in, long contentLength, int maxBytes) throws IOException {
        if (contentLength < 0 || contentLength > maxBytes) {
            throw new IOException("Payload exceeds maxBytes");
        }
        int target = (int) contentLength;
        byte[] bodyBytes = new byte[target];
        int offset = 0;
        while (offset < target) {
            int r = in.read(bodyBytes, offset, target - offset);
            if (r <= 0) {
                throw new IOException("Truncated HTTP request body");
            }
            offset += r;
        }
        return bodyBytes;
    }

    private static String sanitizeFileToken(String raw) {
        if (raw == null || raw.isEmpty()) return "default";
        StringBuilder sb = new StringBuilder(raw.length());
        for (int i = 0; i < raw.length() && sb.length() < 120; i++) {
            char c = raw.charAt(i);
            if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '-') {
                sb.append(c);
            } else {
                sb.append('_');
            }
        }
        return sb.length() > 0 ? sb.toString() : "default";
    }

    private void writeFileAtomic(File target, byte[] data) throws IOException {
        synchronized (fileLock) {
            if (machineDataDir != null && !machineDataDir.exists()) {
                machineDataDir.mkdirs();
            }
            File tmp = new File(target.getParentFile(), target.getName() + ".tmp");
            try (FileOutputStream fos = new FileOutputStream(tmp)) {
                fos.write(data);
                fos.getFD().sync();
            }
            if (!tmp.renameTo(target)) {
                try (FileOutputStream fos = new FileOutputStream(target)) {
                    fos.write(data);
                    fos.getFD().sync();
                }
                tmp.delete();
            }
        }
    }

    private byte[] readDiskFile(File target) {
        synchronized (fileLock) {
            if (target == null || !target.exists() || !target.isFile()) return null;
            try (FileInputStream fis = new FileInputStream(target);
                 ByteArrayOutputStream out = new ByteArrayOutputStream((int) Math.min(target.length(), 65536))) {
                byte[] buf = new byte[16384];
                int r;
                while ((r = fis.read(buf)) != -1) {
                    out.write(buf, 0, r);
                }
                return out.toByteArray();
            } catch (IOException err) {
                return null;
            }
        }
    }

    private byte[] readAssetBytes(String assetPath) {
        try (InputStream in = assets.open(assetPath)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[16384];
            int read;
            while ((read = in.read(buffer)) != -1) {
                out.write(buffer, 0, read);
            }
            return out.toByteArray();
        } catch (IOException notFound) {
            return null;
        }
    }

    private void sendResponse(OutputStream out, int code, String status, String mime, byte[] body, boolean headOnly)
            throws IOException {
        String headers =
            "HTTP/1.1 " + code + " " + status + "\r\n" +
            "Content-Type: " + mime + "\r\n" +
            "Content-Length: " + body.length + "\r\n" +
            "Cache-Control: no-cache\r\n" +
            "X-Content-Type-Options: nosniff\r\n" +
            "Connection: close\r\n\r\n";
        out.write(headers.getBytes(StandardCharsets.UTF_8));
        if (!headOnly && body.length > 0) {
            out.write(body);
        }
        out.flush();
    }

    private static String guessMimeType(String path) {
        String lower = path.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".html")) return "text/html; charset=utf-8";
        if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "application/javascript; charset=utf-8";
        if (lower.endsWith(".css")) return "text/css; charset=utf-8";
        if (lower.endsWith(".json") || lower.endsWith(".webmanifest")) return "application/json; charset=utf-8";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".ico")) return "image/x-icon";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".woff2")) return "font/woff2";
        if (lower.endsWith(".woff")) return "font/woff";
        if (lower.endsWith(".ttf")) return "font/ttf";
        if (lower.endsWith(".wasm")) return "application/wasm";
        return "application/octet-stream";
    }
}
