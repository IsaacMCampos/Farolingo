/**
 * ============================================================================
 * FAROLINGO DESKTOP — Aplicativo Nativo Linux (GTK3 + WebKit2GTK / App Mode)
 * Arquivo: desktop/linux/farolingo_linux.c
 * ============================================================================
 *
 * Arquitetura 100% autônoma e compatível entre distribuições (Arch Linux,
 * Ubuntu, Mint, Debian, Pop!_OS, Fedora, Manjaro, Zorin, openSUSE):
 *   1. Embute todos os arquivos do Farolingo diretamente no binário ELF x86_64
 *      (`embedded_assets.h`), servidos em `http://localhost:45731` (IPv4 + IPv6
 *      loopback) para autorização total no Firebase Authentication!
 *   2. Ponte oficial de Login com Google via navegador padrão do sistema
 *      (`google-auth-bridge.html` + `/__farolingo_oauth_bridge`), aproveitando
 *      a conta Google já logada no navegador principal do usuário sem bloqueios
 *      de WebView.
 *   3. Persistência em disco (`~/.local/share/Farolingo/MachineData`) via
 *      `/__farolingo_machine_auth` e `/__farolingo_machine_userdata`.
 *   4. Carrega dinamicamente GTK3 + WebKit2GTK (`4.1` ou `4.0`) via `dlopen`,
 *      com fallback automático para janela dedicada `--app=` no Chromium/Brave/Chrome.
 */

#define _GNU_SOURCE
#include <arpa/inet.h>
#include <ctype.h>
#include <dirent.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <pthread.h>
#include <signal.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/file.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

#include "embedded_assets.h"

#define DEFAULT_PORT 45731
#define MAX_PORT_TRIES 15
#define GDK_KEY_F11_SYM 0xffc8u
#define MAX_HTTP_BODY_BYTES (64 * 1024 * 1024)
#define OAUTH_SLOTS 8

static char g_root_dir[PATH_MAX] = {0};
static int g_has_disk_files = 0;
static volatile int g_listen_sock4 = -1;
static volatile int g_listen_sock6 = -1;
static volatile int g_running = 1;
static volatile int g_using_native_webkit = 0;
static volatile pid_t g_browser_pid = -1;
static int g_bound_port = DEFAULT_PORT;
static char g_app_url[128] = {0};

static char g_app_data_dir[PATH_MAX] = {0};
static char g_machine_data_dir[PATH_MAX + 64] = {0};
static char g_webkit_data_dir[PATH_MAX + 64] = {0};
static char g_webkit_cache_dir[PATH_MAX + 64] = {0};
static char g_chromium_dir[PATH_MAX + 64] = {0};
static char g_window_cfg_path[PATH_MAX + 64] = {0};
static char g_lock_path[PATH_MAX + 64] = {0};
static char g_port_path[PATH_MAX + 64] = {0};
static int g_lock_fd = -1;

typedef struct {
  char sid[96];
  char *payload;
} OAuthBridgeSlot;

static pthread_mutex_t g_bridge_mutex = PTHREAD_MUTEX_INITIALIZER;
static pthread_mutex_t g_file_write_mutex = PTHREAD_MUTEX_INITIALIZER;
static unsigned int g_tmp_file_seq = 0;
static OAuthBridgeSlot g_oauth_slots[OAUTH_SLOTS] = {{{0}, NULL}};
static size_t g_oauth_next_idx = 0;

static void *g_main_gtk_win = NULL;

/* ============================================================================
 * 1. Diretórios XDG (~/.local/share/Farolingo), Instância Única e Geometria
 * ============================================================================ */

static void mkdir_p(const char *dir) {
  char tmp[PATH_MAX + 128];
  snprintf(tmp, sizeof(tmp), "%s", dir);
  size_t len = strlen(tmp);
  if (len == 0) return;
  if (tmp[len - 1] == '/') tmp[len - 1] = '\0';
  for (char *p = tmp + 1; *p; p++) {
    if (*p == '/') {
      *p = '\0';
      mkdir(tmp, 0700);
      *p = '/';
    }
  }
  mkdir(tmp, 0700);
}

static void init_app_directories(void) {
  const char *xdg = getenv("XDG_DATA_HOME");
  const char *home = getenv("HOME");
  if (xdg && xdg[0] == '/') {
    snprintf(g_app_data_dir, sizeof(g_app_data_dir), "%s/Farolingo", xdg);
  } else if (home && home[0] == '/') {
    snprintf(g_app_data_dir, sizeof(g_app_data_dir), "%s/.local/share/Farolingo", home);
  } else {
    snprintf(g_app_data_dir, sizeof(g_app_data_dir), "/tmp/Farolingo-%d", (int)getuid());
  }

  mkdir_p(g_app_data_dir);
  snprintf(g_machine_data_dir, sizeof(g_machine_data_dir), "%s/MachineData", g_app_data_dir);
  snprintf(g_webkit_data_dir, sizeof(g_webkit_data_dir), "%s/WebKitData", g_app_data_dir);
  snprintf(g_webkit_cache_dir, sizeof(g_webkit_cache_dir), "%s/WebKitCache", g_app_data_dir);
  snprintf(g_chromium_dir, sizeof(g_chromium_dir), "%s/ChromiumProfile", g_app_data_dir);
  snprintf(g_window_cfg_path, sizeof(g_window_cfg_path), "%s/window.cfg", g_app_data_dir);
  snprintf(g_lock_path, sizeof(g_lock_path), "%s/instance.lock", g_app_data_dir);
  snprintf(g_port_path, sizeof(g_port_path), "%s/instance.port", g_app_data_dir);

  mkdir_p(g_machine_data_dir);
  mkdir_p(g_webkit_data_dir);
  mkdir_p(g_webkit_cache_dir);
  mkdir_p(g_chromium_dir);
}

static void rm_rf_dir(const char *path) {
  struct stat st;
  if (!path || !path[0] || lstat(path, &st) != 0) return;
  if (!S_ISDIR(st.st_mode)) {
    unlink(path);
    return;
  }
  DIR *d = opendir(path);
  if (!d) return;
  struct dirent *ent;
  while ((ent = readdir(d)) != NULL) {
    if (strcmp(ent->d_name, ".") == 0 || strcmp(ent->d_name, "..") == 0) continue;
    char child[PATH_MAX * 2];
    snprintf(child, sizeof(child), "%s/%s", path, ent->d_name);
    rm_rf_dir(child);
  }
  closedir(d);
  rmdir(path);
}

static void purge_stale_browser_caches_if_updated(void) {
  char stamp_path[PATH_MAX + 96];
  snprintf(stamp_path, sizeof(stamp_path), "%s/build.stamp", g_app_data_dir);

  char prev_stamp[128] = {0};
  FILE *rf = fopen(stamp_path, "rb");
  if (rf) {
    if (fgets(prev_stamp, sizeof(prev_stamp), rf)) {
      prev_stamp[strcspn(prev_stamp, "\r\n")] = '\0';
    }
    fclose(rf);
  }

  if (strcmp(prev_stamp, FAROLINGO_BUILD_STAMP) == 0) {
    return;
  }

  static const char *const subdirs[] = {
      "Default/Cache",
      "Default/Code Cache",
      "Default/GPUCache",
      "Default/Service Worker",
      NULL};
  for (int i = 0; subdirs[i]; i++) {
    char target[PATH_MAX * 2];
    snprintf(target, sizeof(target), "%s/%s", g_chromium_dir, subdirs[i]);
    rm_rf_dir(target);
  }
  rm_rf_dir(g_webkit_cache_dir);
  mkdir_p(g_webkit_cache_dir);

  FILE *wf = fopen(stamp_path, "wb");
  if (wf) {
    fprintf(wf, "%s\n", FAROLINGO_BUILD_STAMP);
    fclose(wf);
  }
}

static void detect_local_disk_override(void) {
  char exe_path[PATH_MAX] = {0};
  ssize_t n = readlink("/proc/self/exe", exe_path, sizeof(exe_path) - 1);
  if (n <= 0) return;
  exe_path[n] = '\0';
  char *slash = strrchr(exe_path, '/');
  if (!slash) return;
  *slash = '\0';

  char idx_check[PATH_MAX * 2];
  char app_check[PATH_MAX * 2];
  snprintf(idx_check, sizeof(idx_check), "%s/index.html", exe_path);
  snprintf(app_check, sizeof(app_check), "%s/js/app.js", exe_path);

  struct stat st1, st2;
  if (stat(idx_check, &st1) == 0 && S_ISREG(st1.st_mode) &&
      stat(app_check, &st2) == 0 && S_ISREG(st2.st_mode)) {
    snprintf(g_root_dir, sizeof(g_root_dir), "%s", exe_path);
    g_has_disk_files = 1;
  }
}

static void save_window_cfg(int x, int y, int w, int h, int maximized) {
  if (w < 420 || h < 480) return;
  FILE *f = fopen(g_window_cfg_path, "wb");
  if (!f) return;
  fprintf(f, "%d %d %d %d %d\n", x, y, w, h, maximized ? 1 : 0);
  fclose(f);
}

static int load_window_cfg(int *x, int *y, int *w, int *h, int *maximized) {
  FILE *f = fopen(g_window_cfg_path, "rb");
  if (!f) return 0;
  int rx = 0, ry = 0, rw = 0, rh = 0, rmax = 0;
  int n = fscanf(f, "%d %d %d %d %d", &rx, &ry, &rw, &rh, &rmax);
  fclose(f);
  if (n != 5 || rw < 420 || rh < 480) return 0;
  *x = rx;
  *y = ry;
  *w = rw;
  *h = rh;
  *maximized = rmax;
  return 1;
}

static int command_exists_in_path(const char *cmd, char *out_full, size_t out_sz) {
  const char *path_env = getenv("PATH");
  if (!path_env) return 0;
  char copy[4096];
  snprintf(copy, sizeof(copy), "%s", path_env);
  char *saveptr = NULL;
  for (char *dir = strtok_r(copy, ":", &saveptr); dir; dir = strtok_r(NULL, ":", &saveptr)) {
    char candidate[PATH_MAX];
    snprintf(candidate, sizeof(candidate), "%s/%s", dir, cmd);
    if (access(candidate, X_OK) == 0) {
      if (out_full && out_sz > 0) snprintf(out_full, out_sz, "%s", candidate);
      return 1;
    }
  }
  return 0;
}

static int open_url_in_system_browser(const char *url) {
  char xdg_bin[PATH_MAX] = {0};
  if (!command_exists_in_path("xdg-open", xdg_bin, sizeof(xdg_bin))) {
    return 0;
  }
  pid_t pid = fork();
  if (pid == 0) {
    int devnull = open("/dev/null", O_RDWR);
    if (devnull >= 0) {
      dup2(devnull, STDOUT_FILENO);
      dup2(devnull, STDERR_FILENO);
      if (devnull > 2) close(devnull);
    }
    char *args[] = {xdg_bin, (char *)url, NULL};
    execv(xdg_bin, args);
    _exit(127);
  }
  return pid > 0 ? 1 : 0;
}

/* ============================================================================
 * 2. Declarações antecipadas da ponte GTK para focar janela após OAuth
 * ============================================================================ */

static void request_present_main_window(void);

/* ============================================================================
 * 3. Servidor HTTP Local em Thread POSIX (http://localhost — IPv4 + IPv6)
 * ============================================================================ */

static const char *guess_mime_type(const char *path) {
  const char *dot = strrchr(path, '.');
  if (!dot) return "application/octet-stream";
  if (strcasecmp(dot, ".html") == 0) return "text/html; charset=utf-8";
  if (strcasecmp(dot, ".js") == 0 || strcasecmp(dot, ".mjs") == 0) return "text/javascript; charset=utf-8";
  if (strcasecmp(dot, ".css") == 0) return "text/css; charset=utf-8";
  if (strcasecmp(dot, ".json") == 0 || strcasecmp(dot, ".webmanifest") == 0) return "application/json; charset=utf-8";
  if (strcasecmp(dot, ".wasm") == 0) return "application/wasm";
  if (strcasecmp(dot, ".svg") == 0) return "image/svg+xml";
  if (strcasecmp(dot, ".png") == 0) return "image/png";
  if (strcasecmp(dot, ".ico") == 0) return "image/x-icon";
  if (strcasecmp(dot, ".jpg") == 0 || strcasecmp(dot, ".jpeg") == 0) return "image/jpeg";
  if (strcasecmp(dot, ".webp") == 0) return "image/webp";
  if (strcasecmp(dot, ".woff2") == 0) return "font/woff2";
  if (strcasecmp(dot, ".woff") == 0) return "font/woff";
  if (strcasecmp(dot, ".ttf") == 0) return "font/ttf";
  if (strcasecmp(dot, ".mp3") == 0) return "audio/mpeg";
  if (strcasecmp(dot, ".wav") == 0) return "audio/wav";
  if (strcasecmp(dot, ".ogg") == 0) return "audio/ogg";
  return "application/octet-stream";
}

static int hex_val(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return 10 + (c - 'a');
  if (c >= 'A' && c <= 'F') return 10 + (c - 'A');
  return -1;
}

static void url_decode_inplace(char *s) {
  char *dst = s;
  while (*s) {
    if (*s == '+') {
      *dst++ = ' ';
      s++;
      continue;
    }
    if (*s == '%' && s[1] && s[2]) {
      int hi = hex_val(s[1]);
      int lo = hex_val(s[2]);
      if (hi >= 0 && lo >= 0) {
        *dst++ = (char)((hi << 4) | lo);
        s += 3;
        continue;
      }
    }
    *dst++ = *s++;
  }
  *dst = '\0';
}

static void extract_query_param(const char *query, const char *key, char *out, size_t out_sz) {
  out[0] = '\0';
  if (!query || !key || out_sz == 0) return;
  size_t klen = strlen(key);
  const char *p = query;
  while (*p) {
    const char *amp = strchr(p, '&');
    size_t seg_len = amp ? (size_t)(amp - p) : strlen(p);
    if (seg_len > klen + 1 && strncmp(p, key, klen) == 0 && p[klen] == '=') {
      size_t vlen = seg_len - (klen + 1);
      if (vlen >= out_sz) vlen = out_sz - 1;
      memcpy(out, p + klen + 1, vlen);
      out[vlen] = '\0';
      url_decode_inplace(out);
      return;
    }
    if (!amp) break;
    p = amp + 1;
  }
}

static void sanitize_file_token(const char *raw, char *out, size_t out_sz) {
  size_t j = 0;
  for (size_t i = 0; raw[i] && j + 1 < out_sz; i++) {
    unsigned char c = (unsigned char)raw[i];
    if (isalnum(c) || c == '_' || c == '-' || c == '.') {
      out[j++] = (char)c;
    } else {
      out[j++] = '_';
    }
  }
  if (j == 0 && out_sz > 7) {
    strcpy(out, "default");
    return;
  }
  out[j] = '\0';
}

static int send_all_flags(int sock, const char *buf, size_t len, int extra_flags) {
  size_t sent = 0;
  while (sent < len) {
    size_t chunk = (len - sent) > 65536 ? 65536 : (len - sent);
    int flags = MSG_NOSIGNAL | ((sent + chunk < len) ? MSG_MORE : extra_flags);
    ssize_t n = send(sock, buf + sent, chunk, flags);
    if (n <= 0) return -1;
    sent += (size_t)n;
  }
  return 0;
}

static int send_all(int sock, const char *buf, size_t len) {
  return send_all_flags(sock, buf, len, 0);
}

static void send_http_response_cached(
    int client,
    int status,
    const char *status_text,
    const char *mime,
    const char *cache_policy,
    const unsigned char *body,
    size_t body_len,
    int head_only) {
  char header[640];
  int has_body = (!head_only && body && body_len > 0) ? 1 : 0;
  int hlen = snprintf(
      header,
      sizeof(header),
      "HTTP/1.1 %d %s\r\n"
      "Content-Type: %s\r\n"
      "Content-Length: %zu\r\n"
      "Cache-Control: %s\r\n"
      "X-Content-Type-Options: nosniff\r\n"
      "Connection: close\r\n\r\n",
      status,
      status_text,
      mime,
      body_len,
      cache_policy);
  if (hlen > 0) {
    if (send_all_flags(client, header, (size_t)hlen, has_body ? MSG_MORE : 0) == 0 && has_body) {
      send_all_flags(client, (const char *)body, body_len, 0);
    }
  }
}

static void send_http_response(
    int client,
    int status,
    const char *status_text,
    const char *mime,
    const unsigned char *body,
    size_t body_len,
    int head_only) {
  send_http_response_cached(
      client,
      status,
      status_text,
      mime,
      "no-store, no-cache, must-revalidate, max-age=0",
      body,
      body_len,
      head_only);
}

static void send_json_str(int client, int status, const char *status_text, const char *json_str) {
  send_http_response_cached(
      client,
      status,
      status_text,
      "application/json; charset=utf-8",
      "no-store",
      (const unsigned char *)json_str,
      strlen(json_str),
      0);
}

static const EmbeddedAsset *find_embedded_asset(const char *url_path) {
  for (size_t i = 0; i < EMBEDDED_ASSETS_COUNT; i++) {
    if (strcmp(EMBEDDED_ASSETS[i].path, url_path) == 0) {
      return &EMBEDDED_ASSETS[i];
    }
  }
  return NULL;
}

static int serve_binary_file_from_path(int client, const char *full_path, const char *mime, int head_only) {
  FILE *f = fopen(full_path, "rb");
  if (!f) return 0;
  if (fseek(f, 0, SEEK_END) != 0) {
    fclose(f);
    return 0;
  }
  long sz = ftell(f);
  if (sz < 0 || (size_t)sz > MAX_HTTP_BODY_BYTES) {
    fclose(f);
    return 0;
  }
  rewind(f);

  unsigned char *buf = (unsigned char *)malloc((size_t)sz + 1);
  if (!buf) {
    fclose(f);
    return 0;
  }
  size_t rd = fread(buf, 1, (size_t)sz, f);
  fclose(f);

  send_http_response(client, 200, "OK", mime, buf, rd, head_only);
  free(buf);
  return 1;
}

static int try_serve_disk_file(int client, const char *url_path, int head_only) {
  if (!g_has_disk_files) return 0;
  if (strstr(url_path, "..") != NULL || strchr(url_path, '\\') != NULL) return 0;

  char root_real[PATH_MAX];
  if (!realpath(g_root_dir, root_real)) return 0;

  char full_path[PATH_MAX * 2];
  snprintf(full_path, sizeof(full_path), "%s%s", g_root_dir, url_path);

  char target_real[PATH_MAX];
  if (!realpath(full_path, target_real)) return 0;

  size_t root_len = strlen(root_real);
  if (strncmp(target_real, root_real, root_len) != 0 ||
      (target_real[root_len] != '/' && target_real[root_len] != '\0')) {
    return 0;
  }

  return serve_binary_file_from_path(client, target_real, guess_mime_type(url_path), head_only);
}

static int write_buffer_to_file_atomic(const char *dest_path, const char *data, size_t len) {
  pthread_mutex_lock(&g_file_write_mutex);
  unsigned int seq = ++g_tmp_file_seq;
  char tmp_path[PATH_MAX * 2];
  snprintf(tmp_path, sizeof(tmp_path), "%s.tmp.%d.%u", dest_path, (int)getpid(), seq);
  FILE *f = fopen(tmp_path, "wb");
  if (!f) {
    pthread_mutex_unlock(&g_file_write_mutex);
    return 0;
  }
  size_t wr = len > 0 ? fwrite(data, 1, len, f) : 0;
  int flush_err = fflush(f);
  if (flush_err == 0) {
    fsync(fileno(f));
  }
  fclose(f);
  if (wr != len || flush_err != 0) {
    unlink(tmp_path);
    pthread_mutex_unlock(&g_file_write_mutex);
    return 0;
  }
  if (rename(tmp_path, dest_path) != 0) {
    unlink(tmp_path);
    pthread_mutex_unlock(&g_file_write_mutex);
    return 0;
  }
  pthread_mutex_unlock(&g_file_write_mutex);
  return 1;
}

static int is_valid_oauth_sid(const char *sid) {
  if (!sid) return 0;
  size_t len = strlen(sid);
  if (len < 24 || len > 80 || strncmp(sid, "sid-", 4) != 0) return 0;
  if (strcmp(sid, "sid-latest") == 0 || strcmp(sid, "sid-default") == 0) return 0;
  for (size_t i = 4; i < len; i++) {
    unsigned char ch = (unsigned char)sid[i];
    int ascii_alpha_numeric =
        (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') ||
        (ch >= '0' && ch <= '9');
    if (!ascii_alpha_numeric && ch != '-') return 0;
  }
  return 1;
}

static void store_oauth_bridge_payload(const char *sid, const char *body, size_t body_len) {
  if (!is_valid_oauth_sid(sid) || !body || body_len == 0) return;
  char *copy = (char *)malloc(body_len + 1);
  if (!copy) return;
  memcpy(copy, body, body_len);
  copy[body_len] = '\0';

  pthread_mutex_lock(&g_bridge_mutex);
  int stored = 0;
  for (size_t i = 0; i < OAUTH_SLOTS; i++) {
    if (strcmp(g_oauth_slots[i].sid, sid) == 0) {
      free(g_oauth_slots[i].payload);
      g_oauth_slots[i].payload = copy;
      stored = 1;
      break;
    }
  }
  if (!stored) {
    size_t idx = g_oauth_next_idx % OAUTH_SLOTS;
    g_oauth_next_idx++;
    free(g_oauth_slots[idx].payload);
    snprintf(g_oauth_slots[idx].sid, sizeof(g_oauth_slots[idx].sid), "%s", sid);
    g_oauth_slots[idx].payload = copy;
  }
  pthread_mutex_unlock(&g_bridge_mutex);
}

static char *take_oauth_bridge_payload(const char *sid) {
  if (!is_valid_oauth_sid(sid)) return NULL;
  char *found = NULL;
  pthread_mutex_lock(&g_bridge_mutex);
  for (size_t i = 0; i < OAUTH_SLOTS; i++) {
    if (g_oauth_slots[i].payload && strcmp(g_oauth_slots[i].sid, sid) == 0) {
      found = g_oauth_slots[i].payload;
      g_oauth_slots[i].payload = NULL;
      g_oauth_slots[i].sid[0] = '\0';
      break;
    }
  }
  pthread_mutex_unlock(&g_bridge_mutex);
  return found;
}

static ssize_t parse_content_length(const char *headers, size_t headers_len) {
  const char *p = headers;
  const char *end = headers + headers_len;
  while (p < end) {
    const char *eol = memchr(p, '\n', (size_t)(end - p));
    size_t line_len = eol ? (size_t)(eol - p) : (size_t)(end - p);
    if (line_len >= 15 && strncasecmp(p, "Content-Length:", 15) == 0) {
      const char *val = p + 15;
      while (val < p + line_len && (*val == ' ' || *val == '\t')) val++;
      unsigned long long parsed = strtoull(val, NULL, 10);
      if (parsed > (unsigned long long)MAX_HTTP_BODY_BYTES) return -1;
      return (ssize_t)parsed;
    }
    if (!eol) break;
    p = eol + 1;
  }
  return 0;
}

static char *read_full_http_request(
    int client, size_t *out_header_len, size_t *out_body_len, int *out_too_large) {
  if (out_too_large) *out_too_large = 0;
  size_t cap = 8192;
  size_t len = 0;
  char *buf = (char *)malloc(cap);
  if (!buf) return NULL;

  ssize_t header_end_pos = -1;
  ssize_t expected_body = 0;

  while (1) {
    if (len + 4096 >= cap) {
      size_t next_cap = cap * 2;
      if (next_cap > MAX_HTTP_BODY_BYTES + 16384) next_cap = MAX_HTTP_BODY_BYTES + 16384;
      if (len + 2 >= next_cap) break;
      char *nb = (char *)realloc(buf, next_cap);
      if (!nb) {
        free(buf);
        return NULL;
      }
      buf = nb;
      cap = next_cap;
    }

    ssize_t r = recv(client, buf + len, cap - len - 1, 0);
    if (r <= 0) break;
    len += (size_t)r;
    buf[len] = '\0';

    if (header_end_pos < 0) {
      char *sep = strstr(buf, "\r\n\r\n");
      if (sep) {
        header_end_pos = (sep - buf) + 4;
        expected_body = parse_content_length(buf, (size_t)header_end_pos);
        if (expected_body < 0) {
          if (out_too_large) *out_too_large = 1;
          free(buf);
          return NULL;
        }
      }
    }

    if (header_end_pos >= 0 && len >= (size_t)header_end_pos + (size_t)expected_body) {
      break;
    }
  }

  if (len == 0 || header_end_pos < 0) {
    free(buf);
    return NULL;
  }

  size_t avail_body = len - (size_t)header_end_pos;
  if (expected_body > 0 && avail_body < (size_t)expected_body) {
    free(buf);
    return NULL;
  }

  *out_header_len = (size_t)header_end_pos;
  *out_body_len = expected_body > 0 ? (size_t)expected_body : avail_body;
  return buf;
}

static void trim_http_header_value(const char **value, size_t *value_len) {
  while (*value_len > 0 && (**value == ' ' || **value == '\t')) {
    (*value)++;
    (*value_len)--;
  }
  while (*value_len > 0) {
    char last = (*value)[*value_len - 1];
    if (last != '\r' && last != ' ' && last != '\t') break;
    (*value_len)--;
  }
}

static int http_header_value_equals(const char *value, size_t value_len, const char *expected) {
  size_t expected_len = strlen(expected);
  return value_len == expected_len && strncasecmp(value, expected, expected_len) == 0;
}

static int is_loopback_authority(const char *value, size_t value_len, int bound_port) {
  char localhost[64], loopback[64], ipv6[64];
  snprintf(localhost, sizeof(localhost), "localhost:%d", bound_port);
  snprintf(loopback, sizeof(loopback), "127.0.0.1:%d", bound_port);
  snprintf(ipv6, sizeof(ipv6), "[::1]:%d", bound_port);
  return http_header_value_equals(value, value_len, localhost) ||
         http_header_value_equals(value, value_len, loopback) ||
         http_header_value_equals(value, value_len, ipv6);
}

static int is_allowed_host_header(const char *headers, size_t hlen, int bound_port) {
  const char *p = headers;
  const char *end = headers + hlen;
  int found = 0;
  while (p < end) {
    const char *eol = memchr(p, '\n', (size_t)(end - p));
    size_t line_len = eol ? (size_t)(eol - p) : (size_t)(end - p);
    if (line_len >= 5 && strncasecmp(p, "Host:", 5) == 0) {
      /* HTTP/1.1 exige um Host; duplicidades são ambiguas e são recusadas. */
      if (found) return 0;
      found = 1;
      const char *value = p + 5;
      size_t value_len = line_len - 5;
      trim_http_header_value(&value, &value_len);
      if (!is_loopback_authority(value, value_len, bound_port)) return 0;
    }
    if (!eol) break;
    p = eol + 1;
  }
  return found;
}

static int contains_host_127(const char *headers, size_t hlen, int bound_port) {
  char expected[64];
  snprintf(expected, sizeof(expected), "127.0.0.1:%d", bound_port);
  const char *p = headers;
  const char *end = headers + hlen;
  while (p < end) {
    const char *eol = memchr(p, '\n', (size_t)(end - p));
    size_t line_len = eol ? (size_t)(eol - p) : (size_t)(end - p);
    if (line_len >= 5 && strncasecmp(p, "Host:", 5) == 0) {
      const char *value = p + 5;
      size_t value_len = line_len - 5;
      trim_http_header_value(&value, &value_len);
      return http_header_value_equals(value, value_len, expected);
    }
    if (!eol) break;
    p = eol + 1;
  }
  return 0;
}

static int is_allowed_internal_origin(const char *headers, size_t hlen, int bound_port) {
  char ok1[64], ok2[64], ok3[64];
  snprintf(ok1, sizeof(ok1), "http://localhost:%d", bound_port);
  snprintf(ok2, sizeof(ok2), "http://127.0.0.1:%d", bound_port);
  snprintf(ok3, sizeof(ok3), "http://[::1]:%d", bound_port);

  const char *p = headers;
  const char *end = headers + hlen;
  int origin_ok = 0;
  int fetch_same_origin = 0;
  int origin_seen = 0;
  int fetch_seen = 0;
  while (p < end) {
    const char *eol = memchr(p, '\n', (size_t)(end - p));
    size_t line_len = eol ? (size_t)(eol - p) : (size_t)(end - p);
    if (line_len >= 7 && strncasecmp(p, "Origin:", 7) == 0) {
      if (origin_seen) return 0;
      origin_seen = 1;
      const char *value = p + 7;
      size_t value_len = line_len - 7;
      trim_http_header_value(&value, &value_len);
      if (!(http_header_value_equals(value, value_len, ok1) ||
            http_header_value_equals(value, value_len, ok2) ||
            http_header_value_equals(value, value_len, ok3))) {
        return 0;
      }
      origin_ok = 1;
    } else if (line_len >= 15 && strncasecmp(p, "Sec-Fetch-Site:", 15) == 0) {
      if (fetch_seen) return 0;
      fetch_seen = 1;
      const char *value = p + 15;
      size_t value_len = line_len - 15;
      trim_http_header_value(&value, &value_len);
      /* Nenhum outro valor comprova que a requisição veio da mesma origem. */
      if (!http_header_value_equals(value, value_len, "same-origin")) return 0;
      fetch_same_origin = 1;
    }
    if (!eol) break;
    p = eol + 1;
  }
  /* Navegadores antigos podem enviar só Origin; navegadores novos, só Fetch Metadata. */
  return origin_ok || fetch_same_origin;
}

static int has_dangerous_encoded_sequence(const char *raw) {
  for (size_t i = 0; raw[i]; i++) {
    if (raw[i] == '%' && raw[i + 1] && raw[i + 2]) {
      /* Bloqueia null byte (%00) e dupla codificação (%25) */
      if ((raw[i + 1] == '0' && raw[i + 2] == '0') ||
          (raw[i + 1] == '2' && raw[i + 2] == '5')) {
        return 1;
      }
    }
  }
  return 0;
}

static void *client_worker_thread(void *arg) {
  int client = (int)(intptr_t)arg;

  int nodelay = 1;
  setsockopt(client, IPPROTO_TCP, TCP_NODELAY, &nodelay, sizeof(nodelay));

  struct timeval tv;
  tv.tv_sec = 20;
  tv.tv_usec = 0;
  setsockopt(client, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));

  size_t header_len = 0;
  size_t body_len = 0;
  int too_large = 0;
  char *req = read_full_http_request(client, &header_len, &body_len, &too_large);
  if (!req) {
    if (too_large) {
      send_json_str(client, 413, "Payload Too Large", "{\"error\":\"payload_too_large\"}");
    }
    close(client);
    return NULL;
  }

  char method[16] = {0};
  char raw_url[2048] = {0};
  if (sscanf(req, "%15s %2047s", method, raw_url) != 2) {
    free(req);
    close(client);
    return NULL;
  }

  if (!is_allowed_host_header(req, header_len, g_bound_port)) {
    send_json_str(client, 403, "Forbidden", "{\"error\":\"forbidden_host\"}");
    free(req);
    close(client);
    return NULL;
  }

  char raw_query[1024] = {0};
  char *hash = strchr(raw_url, '#');
  if (hash) *hash = '\0';
  char *q = strchr(raw_url, '?');
  if (q) {
    snprintf(raw_query, sizeof(raw_query), "%s", q + 1);
    *q = '\0';
  }

  if (has_dangerous_encoded_sequence(raw_url)) {
    send_json_str(client, 400, "Bad Request", "{\"error\":\"invalid_encoded_path\"}");
    free(req);
    close(client);
    return NULL;
  }

  /* Decodifica ANTES da guarda /__ para bloquear bypass como /%5f__farolingo_machine_auth */
  url_decode_inplace(raw_url);
  if (strstr(raw_url, "..") != NULL || strchr(raw_url, '\\') != NULL) {
    send_json_str(client, 400, "Bad Request", "{\"error\":\"invalid_path\"}");
    free(req);
    close(client);
    return NULL;
  }

  if (strcasecmp(method, "OPTIONS") == 0) {
    if (!is_allowed_internal_origin(req, header_len, g_bound_port)) {
      send_json_str(client, 403, "Forbidden", "{\"error\":\"forbidden_origin\"}");
    } else {
      send_http_response(client, 204, "No Content", "text/plain; charset=utf-8", NULL, 0, 1);
    }
    free(req);
    close(client);
    return NULL;
  }

  if (strncmp(raw_url, "/__", 3) == 0 && !is_allowed_internal_origin(req, header_len, g_bound_port)) {
    send_json_str(client, 403, "Forbidden", "{\"error\":\"forbidden_origin\"}");
    free(req);
    close(client);
    return NULL;
  }

  /* Se acessado por 127.0.0.1 no navegador, redireciona para localhost preservando path + query */
  if (contains_host_127(req, header_len, g_bound_port) && strncmp(raw_url, "/__", 3) != 0) {
    char redir_hdr[1536];
    int hlen = snprintf(
        redir_hdr,
        sizeof(redir_hdr),
        "HTTP/1.1 302 Found\r\n"
        "Location: http://localhost:%d%s%s%s\r\n"
        "Content-Length: 0\r\n"
        "Connection: close\r\n\r\n",
        g_bound_port,
        raw_url[0] == '/' ? raw_url : "/",
        raw_query[0] ? "?" : "",
        raw_query);
    if (hlen > 0) send_all(client, redir_hdr, (size_t)hlen);
    free(req);
    close(client);
    return NULL;
  }

  const char *body_ptr = req + header_len;

  /* 1) Autoteste rápido e sinais de presença das abas locais */
  if (strcmp(raw_url, "/__desktop_ping") == 0) {
    send_json_str(client, 200, "OK", "{\"ok\":true,\"platform\":\"linux\",\"version\":\"2.1.0\"}");
    free(req);
    close(client);
    return NULL;
  }

  if (strcmp(raw_url, "/__farolingo_heartbeat") == 0 || strcmp(raw_url, "/__farolingo_bye") == 0) {
    send_json_str(client, 200, "OK", "{\"ok\":true}");
    free(req);
    close(client);
    return NULL;
  }

  /* 1b) Ponte nativa de download para WebKit2GTK puro (~ /Downloads/<arquivo>) */
  if (strcmp(raw_url, "/__farolingo_save_download") == 0 && strcasecmp(method, "POST") == 0) {
    char raw_name[256] = {0};
    extract_query_param(raw_query, "name", raw_name, sizeof(raw_name));
    if (!raw_name[0]) strcpy(raw_name, "farolingo-export.bin");

    char safe_name[256] = {0};
    size_t ni = 0;
    for (size_t i = 0; raw_name[i] && ni + 1 < sizeof(safe_name); i++) {
      unsigned char ch = (unsigned char)raw_name[i];
      if (ch == '/' || ch == '\\' || ch < 32) {
        safe_name[ni++] = '_';
      } else {
        safe_name[ni++] = (char)ch;
      }
    }
    safe_name[ni] = '\0';
    if (!safe_name[0] || strcmp(safe_name, ".") == 0 || strcmp(safe_name, "..") == 0) {
      strcpy(safe_name, "farolingo-export.bin");
    }

    const char *home = getenv("HOME");
    char dl_dir[PATH_MAX] = {0};
    if (home && home[0] == '/') {
      /* Respeita XDG_DOWNLOAD_DIR (~/.config/user-dirs.dirs, ex.: ~/Transferências ou ~/Downloads) */
      char udirs_path[PATH_MAX];
      snprintf(udirs_path, sizeof(udirs_path), "%s/.config/user-dirs.dirs", home);
      FILE *uf = fopen(udirs_path, "r");
      if (uf) {
        char line[512];
        while (fgets(line, sizeof(line), uf)) {
          if (strncmp(line, "XDG_DOWNLOAD_DIR=", 17) == 0) {
            char *q1 = strchr(line + 17, '"');
            char *q2 = q1 ? strchr(q1 + 1, '"') : NULL;
            if (q1 && q2 && q2 > q1 + 1) {
              *q2 = '\0';
              const char *val = q1 + 1;
              if (strncmp(val, "$HOME/", 6) == 0) {
                snprintf(dl_dir, sizeof(dl_dir), "%s/%s", home, val + 6);
              } else if (val[0] == '/') {
                snprintf(dl_dir, sizeof(dl_dir), "%s", val);
              }
              break;
            }
          }
        }
        fclose(uf);
      }
      if (!dl_dir[0]) {
        snprintf(dl_dir, sizeof(dl_dir), "%s/Downloads", home);
      }
      mkdir_p(dl_dir);
    } else {
      snprintf(dl_dir, sizeof(dl_dir), "%s", g_app_data_dir);
    }

    char out_path[PATH_MAX * 2];
    snprintf(out_path, sizeof(out_path), "%s/%s", dl_dir, safe_name);
    int saved = write_buffer_to_file_atomic(out_path, body_ptr, body_len);
    send_json_str(
        client,
        saved ? 200 : 500,
        saved ? "OK" : "Internal Server Error",
        saved ? "{\"ok\":true}" : "{\"ok\":false}");
    free(req);
    close(client);
    return NULL;
  }

  /* 1c) Ponte nativa opcional de síntese de voz no Linux (spd-say / espeak-ng) */
  if (strcmp(raw_url, "/__farolingo_tts") == 0 && strcasecmp(method, "POST") == 0) {
    /* Extrai campo simples "text":"..." e "lang":"..." sem bloquear o servidor */
    char spoken[512] = {0};
    char lang[32] = "pt";
    const char *tpos = strstr(body_ptr, "\"text\"");
    if (tpos) {
      const char *q1 = strchr(tpos + 6, '"');
      if (q1) {
        q1++;
        size_t si = 0;
        while (*q1 && *q1 != '"' && si + 1 < sizeof(spoken)) {
          if (*q1 == '\\' && q1[1]) q1++;
          if ((unsigned char)*q1 >= 32) spoken[si++] = *q1;
          q1++;
        }
        spoken[si] = '\0';
      }
    }
    const char *lpos = strstr(body_ptr, "\"lang\"");
    if (lpos) {
      const char *q1 = strchr(lpos + 6, '"');
      if (q1) {
        q1++;
        size_t li = 0;
        while (*q1 && *q1 != '"' && li + 1 < sizeof(lang)) {
          if (isalnum((unsigned char)*q1) || *q1 == '-') lang[li++] = *q1;
          q1++;
        }
        lang[li] = '\0';
      }
    }
    if (spoken[0]) {
      pid_t tpid = fork();
      if (tpid == 0) {
        if (fork() == 0) {
          setsid();
          int dn = open("/dev/null", O_RDWR);
          if (dn >= 0) {
            dup2(dn, STDOUT_FILENO);
            dup2(dn, STDERR_FILENO);
            if (dn > 2) close(dn);
          }
          char *spd_args[] = {"spd-say", "-l", lang, "--", spoken, NULL};
          execvp("spd-say", spd_args);
          char *esp_ng_args[] = {"espeak-ng", "-v", lang, "--", spoken, NULL};
          execvp("espeak-ng", esp_ng_args);
          char *esp_args[] = {"espeak", "-v", lang, "--", spoken, NULL};
          execvp("espeak", esp_args);
          _exit(0);
        }
        _exit(0);
      } else if (tpid > 0) {
        waitpid(tpid, NULL, 0);
      }
    }
    send_json_str(client, 200, "OK", "{\"ok\":true}");
    free(req);
    close(client);
    return NULL;
  }

  /* 2) Abrir login do Google no navegador principal do sistema Linux */
  if (strcmp(raw_url, "/__farolingo_open_external_oauth") == 0 && strcasecmp(method, "POST") == 0) {
    char sid[96] = {0};
    extract_query_param(raw_query, "sid", sid, sizeof(sid));
    if (!is_valid_oauth_sid(sid)) {
      send_json_str(client, 400, "Bad Request", "{\"error\":\"invalid_sid\"}");
      free(req);
      close(client);
      return NULL;
    }

    char safe_sid[96] = {0};
    sanitize_file_token(sid, safe_sid, sizeof(safe_sid));

    int opened = 0;
    {
      char bridge_url[512];
      snprintf(
          bridge_url,
          sizeof(bridge_url),
          "http://localhost:%d/google-auth-bridge.html?sid=%s&platform=linux",
          g_bound_port,
          safe_sid);
      opened = open_url_in_system_browser(bridge_url);
    }
    send_json_str(
        client, 200, "OK", opened ? "{\"ok\":true,\"opened\":true}" : "{\"ok\":true,\"opened\":false}");
    free(req);
    close(client);
    return NULL;
  }

  /* 3) Ponte local de recebimento da credencial Google autenticada */
  if (strcmp(raw_url, "/__farolingo_oauth_bridge") == 0) {
    char sid[96] = {0};
    extract_query_param(raw_query, "sid", sid, sizeof(sid));
    if (!is_valid_oauth_sid(sid)) {
      send_json_str(client, 403, "Forbidden", "{\"error\":\"invalid_sid\"}");
      free(req);
      close(client);
      return NULL;
    }

    if (strcasecmp(method, "POST") == 0) {
      store_oauth_bridge_payload(sid, body_ptr, body_len);
      request_present_main_window();
      send_json_str(client, 200, "OK", "{\"ok\":true}");
      free(req);
      close(client);
      return NULL;
    }

    char *found = take_oauth_bridge_payload(sid);
    if (found) {
      send_json_str(client, 200, "OK", found);
      free(found);
    } else {
      send_json_str(client, 200, "OK", "{\"pending\":true}");
    }
    free(req);
    close(client);
    return NULL;
  }

  /* 4) Persistência de sessão e dados de conta em disco (~/.local/share/Farolingo/MachineData) */
  if (strcmp(raw_url, "/__farolingo_machine_auth") == 0) {
    char auth_file[PATH_MAX * 2];
    snprintf(auth_file, sizeof(auth_file), "%s/machine_auth.json", g_machine_data_dir);
    if (strcasecmp(method, "POST") == 0) {
      write_buffer_to_file_atomic(auth_file, body_ptr, body_len);
      send_json_str(client, 200, "OK", "{\"ok\":true}");
    } else if (strcasecmp(method, "DELETE") == 0) {
      unlink(auth_file);
      send_json_str(client, 200, "OK", "{\"ok\":true}");
    } else {
      if (!serve_binary_file_from_path(client, auth_file, "application/json; charset=utf-8", 0)) {
        send_json_str(client, 200, "OK", "{}");
      }
    }
    free(req);
    close(client);
    return NULL;
  }

  if (strcmp(raw_url, "/__farolingo_machine_userdata") == 0) {
    char raw_uid[128] = {0};
    char safe_uid[128] = {0};
    extract_query_param(raw_query, "uid", raw_uid, sizeof(raw_uid));
    sanitize_file_token(raw_uid, safe_uid, sizeof(safe_uid));

    char data_file[PATH_MAX * 2];
    snprintf(data_file, sizeof(data_file), "%s/userdata_%s.json", g_machine_data_dir, safe_uid);

    if (strcasecmp(method, "POST") == 0) {
      write_buffer_to_file_atomic(data_file, body_ptr, body_len);
      send_json_str(client, 200, "OK", "{\"ok\":true}");
    } else {
      if (!serve_binary_file_from_path(client, data_file, "application/json; charset=utf-8", 0)) {
        send_json_str(client, 404, "Not Found", "{\"empty\":true}");
      }
    }
    free(req);
    close(client);
    return NULL;
  }

  int head_only = (strcasecmp(method, "HEAD") == 0);
  if (strcasecmp(method, "GET") != 0 && !head_only) {
    const char *msg = "Metodo nao suportado";
    send_http_response(
        client, 405, "Method Not Allowed", "text/plain; charset=utf-8", (const unsigned char *)msg, strlen(msg), 1);
    free(req);
    close(client);
    return NULL;
  }

  const char *target = (strcmp(raw_url, "/") == 0 || raw_url[0] == '\0') ? "/index.html" : raw_url;

  if (try_serve_disk_file(client, target, head_only)) {
    free(req);
    close(client);
    return NULL;
  }

  const EmbeddedAsset *asset = find_embedded_asset(target);
  if (asset) {
    const char *cache_pol =
        (strncmp(target, "/js/vendor/", 11) == 0 || strncmp(target, "/icons/", 7) == 0 ||
         strncmp(target, "/css/", 5) == 0)
            ? "private, max-age=600"
            : "no-cache";
    send_http_response_cached(
        client, 200, "OK", guess_mime_type(target), cache_pol, asset->data, asset->size, head_only);
    free(req);
    close(client);
    return NULL;
  }

  const char *not_found = "Arquivo nao encontrado";
  send_http_response(
      client, 404, "Not Found", "text/plain; charset=utf-8", (const unsigned char *)not_found, strlen(not_found), head_only);
  free(req);
  close(client);
  return NULL;
}

static void spawn_client_worker(int client) {
  pthread_t tid;
  pthread_attr_t attr;
  pthread_attr_init(&attr);
  pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
  pthread_attr_setstacksize(&attr, 256 * 1024);
  if (pthread_create(&tid, &attr, client_worker_thread, (void *)(intptr_t)client) != 0) {
    pthread_attr_destroy(&attr);
    client_worker_thread((void *)(intptr_t)client);
  } else {
    pthread_attr_destroy(&attr);
  }
}

static void *http_accept_loop(void *sock_ptr) {
  int listen_fd = (int)(intptr_t)sock_ptr;
  while (g_running && listen_fd >= 0) {
    int client = accept(listen_fd, NULL, NULL);
    if (client < 0) {
      if (!g_running) break;
      continue;
    }
    spawn_client_worker(client);
  }
  return NULL;
}

static int start_local_http_server(void) {
  for (int i = 0; i < MAX_PORT_TRIES; i++) {
    int candidate = DEFAULT_PORT + i;
    int s4 = socket(AF_INET, SOCK_STREAM, 0);
    if (s4 < 0) continue;

    int yes = 1;
    setsockopt(s4, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof(yes));

    struct sockaddr_in addr4;
    memset(&addr4, 0, sizeof(addr4));
    addr4.sin_family = AF_INET;
    addr4.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr4.sin_port = htons((uint16_t)candidate);

    if (bind(s4, (struct sockaddr *)&addr4, sizeof(addr4)) == 0 && listen(s4, 64) == 0) {
      g_listen_sock4 = s4;
      g_bound_port = candidate;
      /* IMPORTANTE: usar `localhost` (e nunca 127.0.0.1) para autorização no Firebase Auth! */
      snprintf(g_app_url, sizeof(g_app_url), "http://localhost:%d/", candidate);

      pthread_t tid4;
      if (pthread_create(&tid4, NULL, http_accept_loop, (void *)(intptr_t)s4) != 0) {
        close(s4);
        g_listen_sock4 = -1;
        return 0;
      }
      pthread_detach(tid4);

      /* Também escuta em [::1]:porta para que localhost em sistemas IPv6-first conecte em 0ms */
      int s6 = socket(AF_INET6, SOCK_STREAM, 0);
      if (s6 >= 0) {
        setsockopt(s6, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof(yes));
        setsockopt(s6, IPPROTO_IPV6, IPV6_V6ONLY, &yes, sizeof(yes));
        struct sockaddr_in6 addr6;
        memset(&addr6, 0, sizeof(addr6));
        addr6.sin6_family = AF_INET6;
        addr6.sin6_addr = in6addr_loopback;
        addr6.sin6_port = htons((uint16_t)candidate);
        if (bind(s6, (struct sockaddr *)&addr6, sizeof(addr6)) == 0 && listen(s6, 64) == 0) {
          g_listen_sock6 = s6;
          pthread_t tid6;
          if (pthread_create(&tid6, NULL, http_accept_loop, (void *)(intptr_t)s6) == 0) {
            pthread_detach(tid6);
          } else {
            close(s6);
            g_listen_sock6 = -1;
          }
        } else {
          close(s6);
        }
      }

      return 1;
    }
    close(s4);
  }
  return 0;
}

static void stop_local_http_server(void) {
  g_running = 0;
  if (g_listen_sock4 >= 0) {
    close(g_listen_sock4);
    g_listen_sock4 = -1;
  }
  if (g_listen_sock6 >= 0) {
    close(g_listen_sock6);
    g_listen_sock6 = -1;
  }
}

/* ============================================================================
 * 4. Janela Nativa GTK3 + WebKit2GTK carregada dinamicamente via dlopen()
 * ============================================================================ */

typedef struct {
  int (*gtk_init_check)(int *argc, char ***argv);
  void (*gtk_main)(void);
  void (*gtk_main_quit)(void);
  void *(*gtk_window_new)(int type);
  void (*gtk_window_set_title)(void *win, const char *title);
  void (*gtk_window_set_default_size)(void *win, int w, int h);
  void (*gtk_window_move)(void *win, int x, int y);
  void (*gtk_window_maximize)(void *win);
  void (*gtk_window_fullscreen)(void *win);
  void (*gtk_window_unfullscreen)(void *win);
  void (*gtk_window_present)(void *win);
  void (*gtk_window_get_size)(void *win, int *w, int *h);
  void (*gtk_window_get_position)(void *win, int *x, int *y);
  int (*gtk_window_is_maximized)(void *win);
  void (*gtk_window_set_icon)(void *win, void *pixbuf);
  void (*gtk_container_add)(void *container, void *widget);
  void (*gtk_widget_show_all)(void *widget);
  void (*gtk_widget_destroy)(void *widget);
  void *(*gtk_settings_get_default)(void);

  int (*gdk_event_get_keyval)(const void *event, unsigned int *keyval);

  void *(*gdk_pixbuf_loader_new)(void);
  int (*gdk_pixbuf_loader_write)(void *loader, const unsigned char *buf, size_t count, void **err);
  int (*gdk_pixbuf_loader_close)(void *loader, void **err);
  void *(*gdk_pixbuf_loader_get_pixbuf)(void *loader);

  void (*g_set_prgname)(const char *name);
  void (*g_set_application_name)(const char *name);
  unsigned int (*g_idle_add)(int (*fn)(void *), void *data);
  void (*g_object_set)(void *obj, const char *first_prop, ...);
  void (*g_object_unref)(void *obj);
  int (*g_type_check_instance_is_a)(void *instance, unsigned long iface_type);
  unsigned long (*g_signal_connect_data)(
      void *instance, const char *detailed_signal, void *c_handler, void *data, void *destroy_data, int connect_flags);

  void *(*webkit_website_data_manager_new)(const char *first_prop, ...);
  void *(*webkit_web_context_new_with_website_data_manager)(void *manager);
  void *(*webkit_web_view_new)(void);
  void *(*webkit_web_view_new_with_context)(void *ctx);
  void *(*webkit_web_view_new_with_related_view)(void *web_view);
  void *(*webkit_web_view_get_settings)(void *web_view);
  const char *(*webkit_web_view_get_uri)(void *web_view);
  void (*webkit_web_view_load_uri)(void *web_view, const char *uri);
  void (*webkit_permission_request_allow)(void *request);
  void (*webkit_permission_request_deny)(void *request);
  unsigned long (*webkit_user_media_permission_request_get_type)(void);
  int (*webkit_user_media_permission_is_for_audio_device)(void *request);
  int (*webkit_user_media_permission_is_for_video_device)(void *request);

  int is_fullscreen;
} NativeGtkApi;

static NativeGtkApi g_gtk = {0};

static int on_idle_present_main_window(void *unused) {
  (void)unused;
  if (g_main_gtk_win && g_gtk.gtk_window_present) {
    g_gtk.gtk_window_present(g_main_gtk_win);
  }
  return 0; /* G_SOURCE_REMOVE */
}

static void request_present_main_window(void) {
  if (g_using_native_webkit && g_main_gtk_win && g_gtk.g_idle_add) {
    g_gtk.g_idle_add(on_idle_present_main_window, NULL);
  }
}

static void on_popup_webview_close(void *webview, void *popup_win) {
  (void)webview;
  if (popup_win && g_gtk.gtk_widget_destroy) {
    g_gtk.gtk_widget_destroy(popup_win);
  }
}

static void *on_webview_create_popup(void *parent_webview, void *nav_action, void *user_data) {
  (void)nav_action;
  (void)user_data;
  if (!g_gtk.webkit_web_view_new_with_related_view || !g_gtk.gtk_window_new) return NULL;

  void *popup_win = g_gtk.gtk_window_new(0);
  g_gtk.gtk_window_set_title(popup_win, "Entrar — Farolingo");
  g_gtk.gtk_window_set_default_size(popup_win, 520, 680);

  void *popup_view = g_gtk.webkit_web_view_new_with_related_view(parent_webview);
  if (!popup_view) {
    g_gtk.gtk_widget_destroy(popup_win);
    return NULL;
  }

  g_gtk.gtk_container_add(popup_win, popup_view);
  g_gtk.g_signal_connect_data(popup_view, "close", (void *)on_popup_webview_close, popup_win, NULL, 0);
  g_gtk.gtk_widget_show_all(popup_win);
  return popup_view;
}

static int on_webview_permission_request(void *webview, void *request, void *user_data) {
  (void)user_data;
  if (!request) return 0;

  /* A3: Somente a origem loopback local do Farolingo pode pedir microfone (áudio sem câmera). */
  int is_local_origin = 0;
  if (webview && g_gtk.webkit_web_view_get_uri) {
    const char *uri = g_gtk.webkit_web_view_get_uri(webview);
    if (uri) {
      size_t app_len = strlen(g_app_url);
      if ((app_len > 0 && strncmp(uri, g_app_url, app_len) == 0) ||
          strncmp(uri, "http://127.0.0.1:", 17) == 0 ||
          strncmp(uri, "http://localhost:", 17) == 0) {
        is_local_origin = 1;
      }
    }
  }

  int is_audio_only = 0;
  if (is_local_origin &&
      g_gtk.g_type_check_instance_is_a &&
      g_gtk.webkit_user_media_permission_request_get_type &&
      g_gtk.webkit_user_media_permission_is_for_audio_device &&
      g_gtk.webkit_user_media_permission_is_for_video_device) {
    unsigned long media_type = g_gtk.webkit_user_media_permission_request_get_type();
    if (g_gtk.g_type_check_instance_is_a(request, media_type)) {
      int wants_audio = g_gtk.webkit_user_media_permission_is_for_audio_device(request);
      int wants_video = g_gtk.webkit_user_media_permission_is_for_video_device(request);
      if (wants_audio && !wants_video) {
        is_audio_only = 1;
      }
    }
  }

  if (is_local_origin && is_audio_only && g_gtk.webkit_permission_request_allow) {
    g_gtk.webkit_permission_request_allow(request);
    return 1;
  }

  if (g_gtk.webkit_permission_request_deny) {
    g_gtk.webkit_permission_request_deny(request);
    return 1;
  }
  return 0;
}

static int on_main_window_key_press(void *win, void *event, void *user_data) {
  (void)user_data;
  if (!g_gtk.gdk_event_get_keyval) return 0;
  unsigned int keyval = 0;
  if (g_gtk.gdk_event_get_keyval(event, &keyval) && keyval == GDK_KEY_F11_SYM) {
    if (!g_gtk.is_fullscreen) {
      if (g_gtk.gtk_window_fullscreen) g_gtk.gtk_window_fullscreen(win);
      g_gtk.is_fullscreen = 1;
    } else {
      if (g_gtk.gtk_window_unfullscreen) g_gtk.gtk_window_unfullscreen(win);
      g_gtk.is_fullscreen = 0;
    }
    return 1;
  }
  return 0;
}

static int on_main_window_delete_event(void *win, void *event, void *user_data) {
  (void)event;
  (void)user_data;
  if (!g_gtk.is_fullscreen && g_gtk.gtk_window_get_size && g_gtk.gtk_window_get_position) {
    int w = 0, h = 0, x = 0, y = 0, maximized = 0;
    g_gtk.gtk_window_get_size(win, &w, &h);
    g_gtk.gtk_window_get_position(win, &x, &y);
    if (g_gtk.gtk_window_is_maximized) maximized = g_gtk.gtk_window_is_maximized(win);
    save_window_cfg(x, y, w, h, maximized);
  }
  return 0;
}

static void on_main_window_destroy(void *win, void *user_data) {
  (void)win;
  (void)user_data;
  g_main_gtk_win = NULL;
  g_running = 0;
  if (g_gtk.gtk_main_quit) g_gtk.gtk_main_quit();
}

static void apply_embedded_window_icon(void *win) {
  if (!g_gtk.gdk_pixbuf_loader_new || !g_gtk.gtk_window_set_icon) return;
  const EmbeddedAsset *icon_asset = find_embedded_asset("/icons/icon-192.png");
  if (!icon_asset) return;

  void *loader = g_gtk.gdk_pixbuf_loader_new();
  if (!loader) return;
  if (g_gtk.gdk_pixbuf_loader_write(loader, icon_asset->data, icon_asset->size, NULL)) {
    g_gtk.gdk_pixbuf_loader_close(loader, NULL);
    void *pixbuf = g_gtk.gdk_pixbuf_loader_get_pixbuf(loader);
    if (pixbuf) {
      g_gtk.gtk_window_set_icon(win, pixbuf);
    }
  } else {
    g_gtk.gdk_pixbuf_loader_close(loader, NULL);
  }
  if (g_gtk.g_object_unref) g_gtk.g_object_unref(loader);
}

#define LOAD_SYM(handle, field)                                  \
  do {                                                           \
    *(void **)(&g_gtk.field) = dlsym((handle), #field);          \
  } while (0)

static int try_run_native_webkit_gtk(int argc, char **argv) {
  const char *disp = getenv("DISPLAY");
  const char *wayl = getenv("WAYLAND_DISPLAY");
  if ((!disp || !disp[0]) && (!wayl || !wayl[0])) return 0;

  /*
   * CORREÇÃO CRÍTICA PARA ARCH LINUX / WAYLAND / MESA / NVIDIA:
   * 1) `WEBKIT_DISABLE_DMABUF_RENDERER=1` evita o travamento de GPU/fence do
   *    webkit2gtk-4.1 que derruba a fluidez para 1-3 FPS no Linux.
   * 2) `GDK_BACKEND=x11,wayland` evita o bug de subsuperfícies Wayland do GTK3
   *    no WebKit2GTK em que botões param de responder ao clique do mouse.
   */
  setenv("WEBKIT_DISABLE_DMABUF_RENDERER", "1", 0);
  if (disp && disp[0]) {
    setenv("GDK_BACKEND", "x11,wayland", 0);
  }

  void *h_glib = dlopen("libglib-2.0.so.0", RTLD_LAZY | RTLD_GLOBAL);
  void *h_gobj = dlopen("libgobject-2.0.so.0", RTLD_LAZY | RTLD_GLOBAL);
  void *h_pix = dlopen("libgdk_pixbuf-2.0.so.0", RTLD_LAZY | RTLD_GLOBAL);
  void *h_gdk = dlopen("libgdk-3.so.0", RTLD_LAZY | RTLD_GLOBAL);
  void *h_gtk = dlopen("libgtk-3.so.0", RTLD_LAZY | RTLD_GLOBAL);
  if (!h_glib || !h_gobj || !h_gtk) return 0;

  void *h_wk = dlopen("libwebkit2gtk-4.1.so.0", RTLD_LAZY | RTLD_GLOBAL);
  if (!h_wk) {
    h_wk = dlopen("libwebkit2gtk-4.0.so.37", RTLD_LAZY | RTLD_GLOBAL);
  }
  if (!h_wk) return 0;

  LOAD_SYM(h_glib, g_set_prgname);
  LOAD_SYM(h_glib, g_set_application_name);
  LOAD_SYM(h_glib, g_idle_add);
  LOAD_SYM(h_gobj, g_object_set);
  LOAD_SYM(h_gobj, g_object_unref);
  LOAD_SYM(h_gobj, g_type_check_instance_is_a);
  LOAD_SYM(h_gobj, g_signal_connect_data);

  if (h_gdk) {
    LOAD_SYM(h_gdk, gdk_event_get_keyval);
  }
  if (h_pix) {
    LOAD_SYM(h_pix, gdk_pixbuf_loader_new);
    LOAD_SYM(h_pix, gdk_pixbuf_loader_write);
    LOAD_SYM(h_pix, gdk_pixbuf_loader_close);
    LOAD_SYM(h_pix, gdk_pixbuf_loader_get_pixbuf);
  }

  LOAD_SYM(h_gtk, gtk_init_check);
  LOAD_SYM(h_gtk, gtk_main);
  LOAD_SYM(h_gtk, gtk_main_quit);
  LOAD_SYM(h_gtk, gtk_window_new);
  LOAD_SYM(h_gtk, gtk_window_set_title);
  LOAD_SYM(h_gtk, gtk_window_set_default_size);
  LOAD_SYM(h_gtk, gtk_window_move);
  LOAD_SYM(h_gtk, gtk_window_maximize);
  LOAD_SYM(h_gtk, gtk_window_fullscreen);
  LOAD_SYM(h_gtk, gtk_window_unfullscreen);
  LOAD_SYM(h_gtk, gtk_window_present);
  LOAD_SYM(h_gtk, gtk_window_get_size);
  LOAD_SYM(h_gtk, gtk_window_get_position);
  LOAD_SYM(h_gtk, gtk_window_is_maximized);
  LOAD_SYM(h_gtk, gtk_window_set_icon);
  LOAD_SYM(h_gtk, gtk_container_add);
  LOAD_SYM(h_gtk, gtk_widget_show_all);
  LOAD_SYM(h_gtk, gtk_widget_destroy);
  LOAD_SYM(h_gtk, gtk_settings_get_default);

  LOAD_SYM(h_wk, webkit_website_data_manager_new);
  LOAD_SYM(h_wk, webkit_web_context_new_with_website_data_manager);
  LOAD_SYM(h_wk, webkit_web_view_new);
  LOAD_SYM(h_wk, webkit_web_view_new_with_context);
  LOAD_SYM(h_wk, webkit_web_view_new_with_related_view);
  LOAD_SYM(h_wk, webkit_web_view_get_settings);
  LOAD_SYM(h_wk, webkit_web_view_get_uri);
  LOAD_SYM(h_wk, webkit_web_view_load_uri);
  LOAD_SYM(h_wk, webkit_permission_request_allow);
  LOAD_SYM(h_wk, webkit_permission_request_deny);
  LOAD_SYM(h_wk, webkit_user_media_permission_request_get_type);
  LOAD_SYM(h_wk, webkit_user_media_permission_is_for_audio_device);
  LOAD_SYM(h_wk, webkit_user_media_permission_is_for_video_device);

  if (!g_gtk.gtk_init_check || !g_gtk.gtk_main || !g_gtk.gtk_window_new ||
      !g_gtk.gtk_container_add || !g_gtk.gtk_widget_show_all ||
      !g_gtk.webkit_web_view_load_uri || !g_gtk.g_signal_connect_data) {
    return 0;
  }

  if (g_gtk.g_set_prgname) g_gtk.g_set_prgname("farolingo");
  if (g_gtk.g_set_application_name) g_gtk.g_set_application_name("Farolingo");

  if (!g_gtk.gtk_init_check(&argc, &argv)) {
    return 0;
  }

  if (g_gtk.gtk_settings_get_default && g_gtk.g_object_set) {
    void *gtk_settings = g_gtk.gtk_settings_get_default();
    if (gtk_settings) {
      g_gtk.g_object_set(gtk_settings, "gtk-application-prefer-dark-theme", 1, (char *)NULL);
    }
  }

  void *win = g_gtk.gtk_window_new(0);
  g_main_gtk_win = win;
  g_using_native_webkit = 1;
  g_gtk.gtk_window_set_title(win, "Farolingo");

  int sx = 0, sy = 0, sw = 1240, sh = 800, smax = 0;
  if (load_window_cfg(&sx, &sy, &sw, &sh, &smax)) {
    g_gtk.gtk_window_set_default_size(win, sw, sh);
    if (g_gtk.gtk_window_move) g_gtk.gtk_window_move(win, sx, sy);
    if (smax && g_gtk.gtk_window_maximize) g_gtk.gtk_window_maximize(win);
  } else {
    g_gtk.gtk_window_set_default_size(win, 1240, 800);
  }

  apply_embedded_window_icon(win);

  void *webview = NULL;
  if (g_gtk.webkit_website_data_manager_new &&
      g_gtk.webkit_web_context_new_with_website_data_manager &&
      g_gtk.webkit_web_view_new_with_context) {
    void *mgr = g_gtk.webkit_website_data_manager_new(
        "base-data-directory",
        g_webkit_data_dir,
        "base-cache-directory",
        g_webkit_cache_dir,
        (char *)NULL);
    if (mgr) {
      void *ctx = g_gtk.webkit_web_context_new_with_website_data_manager(mgr);
      if (ctx) {
        webview = g_gtk.webkit_web_view_new_with_context(ctx);
      }
    }
  }
  if (!webview && g_gtk.webkit_web_view_new) {
    webview = g_gtk.webkit_web_view_new();
  }
  if (!webview) {
    g_using_native_webkit = 0;
    g_main_gtk_win = NULL;
    g_gtk.gtk_widget_destroy(win);
    return 0;
  }

  if (g_gtk.webkit_web_view_get_settings && g_gtk.g_object_set) {
    void *wk_settings = g_gtk.webkit_web_view_get_settings(webview);
    if (wk_settings) {
      g_gtk.g_object_set(
          wk_settings,
          "enable-webgl",
          1,
          "enable-webaudio",
          1,
          "enable-media-stream",
          1,
          "enable-html5-local-storage",
          1,
          "enable-html5-database",
          1,
          "enable-smooth-scrolling",
          0,
          "javascript-can-open-windows-automatically",
          1,
          (char *)NULL);
    }
  }

  g_gtk.g_signal_connect_data(webview, "create", (void *)on_webview_create_popup, NULL, NULL, 0);
  g_gtk.g_signal_connect_data(
      webview, "permission-request", (void *)on_webview_permission_request, NULL, NULL, 0);
  g_gtk.g_signal_connect_data(win, "key-press-event", (void *)on_main_window_key_press, NULL, NULL, 0);
  g_gtk.g_signal_connect_data(win, "delete-event", (void *)on_main_window_delete_event, NULL, NULL, 0);
  g_gtk.g_signal_connect_data(win, "destroy", (void *)on_main_window_destroy, NULL, NULL, 0);

  g_gtk.gtk_container_add(win, webview);
  g_gtk.webkit_web_view_load_uri(webview, g_app_url);
  g_gtk.gtk_widget_show_all(win);

  g_gtk.gtk_main();
  g_using_native_webkit = 0;
  return 1;
}

/* ============================================================================
 * 5. Modo Janela Dedicada (--app=) caso WebKit2GTK não esteja instalado
 * ============================================================================ */

static int try_run_dedicated_browser_app_window(void) {
  const char *disp = getenv("DISPLAY");
  const char *wayl = getenv("WAYLAND_DISPLAY");
  if ((!disp || !disp[0]) && (!wayl || !wayl[0])) return 0;

  /* Equivalente Linux de alta performance (144+ FPS GPU + V8) ao Edge WebView2 do Windows */
  static const char *const browsers[] = {
      "chromium",
      "chromium-browser",
      "brave",
      "brave-browser",
      "google-chrome-stable",
      "google-chrome",
      "thorium-browser",
      "ungoogled-chromium",
      "vivaldi-stable",
      "vivaldi",
      "microsoft-edge-stable",
      "microsoft-edge",
      "helium",
      NULL};

  char bin_path[PATH_MAX] = {0};
  for (int i = 0; browsers[i]; i++) {
    if (command_exists_in_path(browsers[i], bin_path, sizeof(bin_path))) {
      char app_arg[256];
      char profile_arg[PATH_MAX + 128];
      char lock_check[PATH_MAX + 160];
      snprintf(app_arg, sizeof(app_arg), "--app=%s", g_app_url);
      snprintf(profile_arg, sizeof(profile_arg), "--user-data-dir=%s", g_chromium_dir);
      snprintf(lock_check, sizeof(lock_check), "%s/SingletonLock", g_chromium_dir);

      pid_t pid = fork();
      if (pid == 0) {
        setsid();
        int devnull = open("/dev/null", O_RDWR);
        if (devnull >= 0) {
          dup2(devnull, STDOUT_FILENO);
          dup2(devnull, STDERR_FILENO);
          if (devnull > 2) close(devnull);
        }
        char *args[] = {
            bin_path,
            app_arg,
            profile_arg,
            "--class=Farolingo",
            "--ozone-platform-hint=auto",
            "--window-size=1260,820",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-features=TranslateUI",
            NULL};
        execv(bin_path, args);
        _exit(127);
      } else if (pid > 0) {
        g_browser_pid = pid;
        int status = 0;
        waitpid(pid, &status, 0);
        g_browser_pid = -1;
        struct stat lst;
        while (g_running && lstat(lock_check, &lst) == 0) {
          usleep(400000);
        }
        return 1;
      }
    }
  }
  return 0;
}

/* ============================================================================
 * 6. Autoteste rápido (--self-test) e Ponto de Entrada Principal
 * ============================================================================ */

static int simple_loopback_request(const char *raw_req, char *out_resp, size_t out_sz) {
  int sock = socket(AF_INET, SOCK_STREAM, 0);
  if (sock < 0) return 0;

  struct sockaddr_in addr;
  memset(&addr, 0, sizeof(addr));
  addr.sin_family = AF_INET;
  addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  addr.sin_port = htons((uint16_t)g_bound_port);

  if (connect(sock, (struct sockaddr *)&addr, sizeof(addr)) != 0) {
    close(sock);
    return 0;
  }

  if (send_all(sock, raw_req, strlen(raw_req)) != 0) {
    close(sock);
    return 0;
  }

  size_t total = 0;
  while (total + 1 < out_sz) {
    ssize_t n = recv(sock, out_resp + total, out_sz - 1 - total, 0);
    if (n <= 0) break;
    total += (size_t)n;
  }
  out_resp[total] = '\0';
  close(sock);
  return total > 0;
}

static int self_test_request(char *resp, size_t resp_sz, const char *fmt, ...) {
  char request[4096];
  va_list ap;
  va_start(ap, fmt);
  int len = vsnprintf(request, sizeof(request), fmt, ap);
  va_end(ap);
  if (len < 0 || (size_t)len >= sizeof(request)) return 0;
  return simple_loopback_request(request, resp, resp_sz);
}

static int run_embedded_self_test(void) {
  init_app_directories();
  if (!start_local_http_server()) {
    fprintf(stderr, "Falha ao iniciar servidor HTTP local no self-test.\n");
    return 1;
  }

  if (strncmp(g_app_url, "http://localhost:", 17) != 0) {
    fprintf(stderr, "URL principal deve usar localhost para Firebase Auth: %s\n", g_app_url);
    stop_local_http_server();
    return 1;
  }

  char resp[8192];
  if (!self_test_request(
          resp,
          sizeof(resp),
          "GET /index.html HTTP/1.1\r\nHost: localhost:%d\r\nSec-Fetch-Site: same-origin\r\nConnection: close\r\n\r\n",
          g_bound_port) ||
      strstr(resp, "200 OK") == NULL || strstr(resp, "Farolingo") == NULL) {
    fprintf(stderr, "Falha ao servir /index.html em localhost.\n");
    stop_local_http_server();
    return 1;
  }

  /* O POST same-origin do bridge OAuth continua aceito com Origin e Fetch Metadata. */
  if (!self_test_request(
          resp,
          sizeof(resp),
          "POST /__farolingo_oauth_bridge?sid=sid-abcdefghijklmnopqrstuv HTTP/1.1\r\n"
          "Host: localhost:%d\r\n"
          "Origin: http://localhost:%d\r\n"
          "Sec-Fetch-Site: same-origin\r\n"
          "Content-Type: application/json\r\n"
          "Content-Length: 27\r\n"
          "Connection: close\r\n\r\n"
          "{\"sid\":\"test123\",\"ok\":true}",
          g_bound_port,
          g_bound_port) ||
      strstr(resp, "\"ok\":true") == NULL) {
    fprintf(stderr, "Falha no POST same-origin /__farolingo_oauth_bridge.\n");
    stop_local_http_server();
    return 1;
  }

  if (!self_test_request(
          resp,
          sizeof(resp),
          "GET /__farolingo_oauth_bridge?sid=sid-abcdefghijklmnopqrstuv HTTP/1.1\r\n"
          "Host: localhost:%d\r\nSec-Fetch-Site: same-origin\r\nConnection: close\r\n\r\n",
          g_bound_port) ||
      strstr(resp, "\"sid\":\"test123\"") == NULL) {
    fprintf(stderr, "Falha no GET same-origin /__farolingo_oauth_bridge.\n");
    stop_local_http_server();
    return 1;
  }

  if (!self_test_request(
          resp,
          sizeof(resp),
          "GET /__farolingo_oauth_bridge?sid=latest HTTP/1.1\r\nHost: localhost:%d\r\nSec-Fetch-Site: same-origin\r\nConnection: close\r\n\r\n",
          g_bound_port) ||
      strstr(resp, "403 Forbidden") == NULL) {
    fprintf(stderr, "A ponte OAuth aceitou um SID sem vínculo (latest).\n");
    stop_local_http_server();
    return 1;
  }

  if (!self_test_request(
          resp,
          sizeof(resp),
          "GET /__farolingo_machine_auth HTTP/1.1\r\nHost: localhost:%d\r\nOrigin: https://evil.example\r\nConnection: close\r\n\r\n",
          g_bound_port) ||
      strstr(resp, "403 Forbidden") == NULL) {
    fprintf(stderr, "Falha na protecao anti-CORS de /__farolingo_machine_auth.\n");
    stop_local_http_server();
    return 1;
  }

  /* Sem Origin e sem Fetch Metadata a rota sensível deve ser recusada. */
  if (!self_test_request(
          resp,
          sizeof(resp),
          "GET /__farolingo_machine_auth HTTP/1.1\r\nHost: localhost:%d\r\nConnection: close\r\n\r\n",
          g_bound_port) ||
      strstr(resp, "403 Forbidden") == NULL) {
    fprintf(stderr, "A rota sensible aceitou requisicao sem prova de mesma origem.\n");
    stop_local_http_server();
    return 1;
  }

  if (!self_test_request(
          resp,
          sizeof(resp),
          "GET /%%5f__farolingo_machine_auth HTTP/1.1\r\nHost: localhost:%d\r\nOrigin: https://evil.example\r\nConnection: close\r\n\r\n",
          g_bound_port) ||
      strstr(resp, "403 Forbidden") == NULL) {
    fprintf(stderr, "Falha no bloqueio de path codificado /%%5f__farolingo_machine_auth.\n");
    stop_local_http_server();
    return 1;
  }

  if (!self_test_request(
          resp,
          sizeof(resp),
          "GET /__desktop_ping HTTP/1.1\r\nHost: evil-rebinding.example\r\nSec-Fetch-Site: same-origin\r\nConnection: close\r\n\r\n") ||
      strstr(resp, "403 Forbidden") == NULL) {
    fprintf(stderr, "Falha no bloqueio de DNS rebinding por Host header.\n");
    stop_local_http_server();
    return 1;
  }

  /* Host válido exige a porta real, não apenas o nome do loopback. */
  if (!self_test_request(
          resp,
          sizeof(resp),
          "GET /__desktop_ping HTTP/1.1\r\nHost: localhost:1\r\nSec-Fetch-Site: same-origin\r\nConnection: close\r\n\r\n") ||
      strstr(resp, "403 Forbidden") == NULL) {
    fprintf(stderr, "Falha no bloqueio de Host com porta divergente.\n");
    stop_local_http_server();
    return 1;
  }

  stop_local_http_server();
  printf("FAROLINGO_LINUX_SELF_TEST_OK url=%s assets=%zu\n", g_app_url, EMBEDDED_ASSETS_COUNT);
  return 0;
}

static void handle_sigterm(int sig) {
  (void)sig;
  pid_t bpid = g_browser_pid;
  if (bpid > 1) {
    kill(-bpid, SIGTERM);
    kill(bpid, SIGTERM);
  }
  stop_local_http_server();
  _exit(0);
}

int main(int argc, char **argv) {
  signal(SIGPIPE, SIG_IGN);
  signal(SIGINT, handle_sigterm);
  signal(SIGTERM, handle_sigterm);

  int force_webkit = 0;
  for (int i = 1; i < argc; i++) {
    if (strcmp(argv[i], "--self-test") == 0) {
      return run_embedded_self_test();
    }
    if (strcmp(argv[i], "--webkit") == 0) {
      force_webkit = 1;
    }
  }

  init_app_directories();
  purge_stale_browser_caches_if_updated();
  detect_local_disk_override();

  /* Instância única por usuário */
  g_lock_fd = open(g_lock_path, O_CREAT | O_RDWR, 0600);
  if (g_lock_fd >= 0 && flock(g_lock_fd, LOCK_EX | LOCK_NB) != 0) {
    FILE *pf = fopen(g_port_path, "rb");
    int active_port = DEFAULT_PORT;
    if (pf) {
      if (fscanf(pf, "%d", &active_port) != 1) active_port = DEFAULT_PORT;
      fclose(pf);
    }
    snprintf(g_app_url, sizeof(g_app_url), "http://localhost:%d/", active_port);
    if (!try_run_dedicated_browser_app_window()) {
      open_url_in_system_browser(g_app_url);
    }
    return 0;
  }

  if (!start_local_http_server()) {
    fprintf(stderr, "Farolingo: nao foi possivel iniciar o motor local em localhost.\n");
    return 1;
  }

  FILE *pf = fopen(g_port_path, "wb");
  if (pf) {
    fprintf(pf, "%d\n", g_bound_port);
    fclose(pf);
  }

  /*
   * 1ª opção (padrão rápido 144 FPS igual ao WebView2 do Windows):
   * Motor Chromium/Brave/Chrome em janela dedicada sem abas (--app=).
   */
  if (!force_webkit && try_run_dedicated_browser_app_window()) {
    stop_local_http_server();
    unlink(g_port_path);
    return 0;
  }

  /*
   * 2ª opção: Janela GTK3 + WebKit2GTK (com WEBKIT_DISABLE_DMABUF_RENDERER=1
   * e GDK_BACKEND=x11,wayland para evitar travamentos e cliques mortos no Linux).
   */
  if (try_run_native_webkit_gtk(argc, argv)) {
    stop_local_http_server();
    unlink(g_port_path);
    return 0;
  }

  /* 3ª opção: Abre via xdg-open e mantém servidor local ativo até encerrar */
  printf("Farolingo iniciado em %s (pressione Ctrl+C para encerrar)\n", g_app_url);
  open_url_in_system_browser(g_app_url);

  while (g_running) {
    sleep(1);
  }

  stop_local_http_server();
  unlink(g_port_path);
  return 0;
}
