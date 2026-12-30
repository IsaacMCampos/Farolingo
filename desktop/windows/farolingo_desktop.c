/**
 * ============================================================================
 * FAROLINGO DESKTOP — Aplicativo Nativo Windows (Win32 + WebView2)
 * Arquivo: desktop/windows/farolingo_desktop.c
 * ============================================================================
 *
 * Arquitetura limpa e 100% autônoma:
 *   1. Abre uma janela nativa própria do Windows (`HWND` com ícone, barra de
 *      título escura moderna, redimensionamento fluido e tela cheia com F11),
 *      NUNCA uma aba solta de navegador.
 *   2. Incorpora o motor nativo Microsoft Edge WebView2 (`ICoreWebView2`) com
 *      `WebView2Loader.dll` embutida dentro do próprio `.exe` (portátil em
 *      arquivo único — não exige DLLs externas ao lado do executável).
 *   3. Persiste dados, login, cookies OAuth Google, IndexedDB e sincronização
 *      em nuvem automaticamente em `%LOCALAPPDATA%\Farolingo\UserData`.
 *   4. Mantém instância única: clicar novamente no `.exe` traz a janela já
 *      aberta do Farolingo para o primeiro plano.
 *   5. Servidor HTTP local silencioso em `127.0.0.1:45731` em thread dedicada
 *      para máxima velocidade de ES Modules, áudio, Web Workers e Firebase Auth.
 */

#define COBJMACROS
#define WIN32_LEAN_AND_MEAN
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <objbase.h>
#include <shellapi.h>
#include <shlobj.h>
#include <ctype.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "WebView2.h"
#include "embedded_assets.h"
#include "embedded_wv2.h"

#define DEFAULT_PORT 45731
#define MAX_PORT_TRIES 15
#define MAX_HTTP_BODY_BYTES (64 * 1024 * 1024)
#define OAUTH_SLOTS 8
#define WM_FAROLINGO_PRESENT (WM_APP + 7)
#define WM_FAROLINGO_REOPEN (WM_APP + 8)
#define FALLBACK_WATCHDOG_TIMER_ID 1
#define WINDOW_CLASS_NAME L"FarolingoDesktopWindow"
#define WINDOW_TITLE L"Farolingo"
#define SINGLE_INSTANCE_MUTEX L"Local\\FarolingoDesktopSingleInstanceV2"

/* Protótipo dinâmico da função exportada pela WebView2Loader.dll */
typedef HRESULT(STDAPICALLTYPE *PFN_CreateCoreWebView2EnvironmentWithOptions)(
    PCWSTR browserExecutableFolder,
    PCWSTR userDataFolder,
    ICoreWebView2EnvironmentOptions *environmentOptions,
    ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler *environmentCreatedHandler);

/* Protótipo opcional da DwmSetWindowAttribute para barra de título escura no Windows 10/11 */
typedef HRESULT(WINAPI *PFN_DwmSetWindowAttribute)(HWND hwnd, DWORD dwAttribute, LPCVOID pvAttribute, DWORD cbAttribute);

typedef struct {
  char sid[96];
  char *payload;
} OAuthBridgeSlot;

/* Estado global enxuto da aplicação nativa */
static char g_root_dir[MAX_PATH] = {0};
static int g_has_disk_files = 0;
static volatile SOCKET g_listen_sock = INVALID_SOCKET;
static volatile SOCKET g_listen_sock6 = INVALID_SOCKET;
static volatile int g_running = 1;
static int g_bound_port = DEFAULT_PORT;
static wchar_t g_app_url[128] = {0};
static wchar_t g_app_data_dir[MAX_PATH] = {0};
static wchar_t g_user_data_dir[MAX_PATH] = {0};
static wchar_t g_machine_data_dir[MAX_PATH] = {0};
static wchar_t g_window_cfg_path[MAX_PATH] = {0};

static CRITICAL_SECTION g_bridge_cs;
static BOOL g_bridge_cs_ready = FALSE;
static CRITICAL_SECTION g_file_write_cs;
static BOOL g_file_write_cs_ready = FALSE;
static volatile LONG g_tmp_file_seq = 0;
static OAuthBridgeSlot g_oauth_slots[OAUTH_SLOTS] = {{{0}, NULL}};
static size_t g_oauth_next_idx = 0;

static HWND g_hwnd = NULL;
static ICoreWebView2Controller *g_wv_controller = NULL;
static ICoreWebView2 *g_wv_view = NULL;
static BOOL g_is_fullscreen = FALSE;
static volatile BOOL g_fallback_browser_mode = FALSE;
static volatile DWORD g_last_heartbeat_tick = 0;
static volatile DWORD g_bye_received_tick = 0;
static WINDOWPLACEMENT g_prev_placement;

/* ============================================================================
 * 1. Utilitários de Diretório de Dados e Geometria da Janela
 * ============================================================================ */

static void init_app_directories(void) {
  wchar_t local_app_data[MAX_PATH] = {0};
  DWORD len = GetEnvironmentVariableW(L"LOCALAPPDATA", local_app_data, MAX_PATH);
  if (len == 0 || len >= MAX_PATH) {
    GetTempPathW(MAX_PATH, local_app_data);
  }

  _snwprintf(g_app_data_dir, MAX_PATH - 1, L"%s\\Farolingo", local_app_data);
  CreateDirectoryW(g_app_data_dir, NULL);

  _snwprintf(g_user_data_dir, MAX_PATH - 1, L"%s\\UserData", g_app_data_dir);
  CreateDirectoryW(g_user_data_dir, NULL);

  _snwprintf(g_machine_data_dir, MAX_PATH - 1, L"%s\\MachineData", g_app_data_dir);
  CreateDirectoryW(g_machine_data_dir, NULL);

  _snwprintf(g_window_cfg_path, MAX_PATH - 1, L"%s\\window.cfg", g_app_data_dir);
}

static BOOL extract_embedded_webview2_loader(wchar_t *out_dll_path, size_t max_chars) {
  wchar_t bin_dir[MAX_PATH] = {0};
  _snwprintf(bin_dir, MAX_PATH - 1, L"%s\\bin", g_app_data_dir);
  CreateDirectoryW(bin_dir, NULL);

  _snwprintf(out_dll_path, max_chars - 1, L"%s\\WebView2Loader.dll", bin_dir);

  /* Se já existe no disco com o tamanho exato, reutiliza imediatamente */
  WIN32_FILE_ATTRIBUTE_DATA fad;
  if (GetFileAttributesExW(out_dll_path, GetFileExInfoStandard, &fad)) {
    if (fad.nFileSizeHigh == 0 && fad.nFileSizeLow == (DWORD)EMBEDDED_WV2_LOADER_DLL_SIZE) {
      return TRUE;
    }
  }

  HANDLE hFile = CreateFileW(
      out_dll_path, GENERIC_WRITE, FILE_SHARE_READ, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
  if (hFile == INVALID_HANDLE_VALUE) return FALSE;

  DWORD written = 0;
  BOOL ok = WriteFile(hFile, EMBEDDED_WV2_LOADER_DLL, (DWORD)EMBEDDED_WV2_LOADER_DLL_SIZE, &written, NULL);
  CloseHandle(hFile);
  return ok && written == (DWORD)EMBEDDED_WV2_LOADER_DLL_SIZE;
}

static void save_window_bounds(HWND hwnd) {
  if (!hwnd || g_is_fullscreen) return;
  WINDOWPLACEMENT wp;
  ZeroMemory(&wp, sizeof(wp));
  wp.length = sizeof(wp);
  if (!GetWindowPlacement(hwnd, &wp)) return;

  FILE *f = _wfopen(g_window_cfg_path, L"wb");
  if (!f) return;
  int maximized = (wp.showCmd == SW_SHOWMAXIMIZED) ? 1 : 0;
  int x = (int)wp.rcNormalPosition.left;
  int y = (int)wp.rcNormalPosition.top;
  int w = (int)(wp.rcNormalPosition.right - wp.rcNormalPosition.left);
  int h = (int)(wp.rcNormalPosition.bottom - wp.rcNormalPosition.top);
  fprintf(f, "%d %d %d %d %d\n", x, y, w, h, maximized);
  fclose(f);
}

static BOOL load_window_bounds(int *x, int *y, int *w, int *h, int *maximized) {
  FILE *f = _wfopen(g_window_cfg_path, L"rb");
  if (!f) return FALSE;
  int rx = 0, ry = 0, rw = 0, rh = 0, rmax = 0;
  int n = fscanf(f, "%d %d %d %d %d", &rx, &ry, &rw, &rh, &rmax);
  fclose(f);
  if (n != 5 || rw < 420 || rh < 480) return FALSE;

  int screen_w = GetSystemMetrics(SM_CXVIRTUALSCREEN);
  int screen_h = GetSystemMetrics(SM_CYVIRTUALSCREEN);
  if (screen_w > 0 && screen_h > 0) {
    if (rx < -200 || ry < -200 || rx > screen_w - 100 || ry > screen_h - 100) return FALSE;
  }

  *x = rx;
  *y = ry;
  *w = rw;
  *h = rh;
  *maximized = rmax;
  return TRUE;
}

static void enable_modern_dark_titlebar(HWND hwnd) {
  HMODULE hDwm = LoadLibraryW(L"dwmapi.dll");
  if (!hDwm) return;
  PFN_DwmSetWindowAttribute fn = (PFN_DwmSetWindowAttribute)(void *)GetProcAddress(hDwm, "DwmSetWindowAttribute");
  if (fn) {
    BOOL dark = TRUE;
    /* 20 = DWMWA_USE_IMMERSIVE_DARK_MODE (Windows 10 20H1+ e Windows 11) */
    fn(hwnd, 20, &dark, sizeof(dark));
  }
  FreeLibrary(hDwm);
}

static void toggle_fullscreen(HWND hwnd) {
  DWORD style = (DWORD)GetWindowLongPtrW(hwnd, GWL_STYLE);
  if (!g_is_fullscreen) {
    MONITORINFO mi;
    ZeroMemory(&mi, sizeof(mi));
    mi.cbSize = sizeof(mi);
    ZeroMemory(&g_prev_placement, sizeof(g_prev_placement));
    g_prev_placement.length = sizeof(WINDOWPLACEMENT);
    if (GetWindowPlacement(hwnd, &g_prev_placement) &&
        GetMonitorInfoW(MonitorFromWindow(hwnd, MONITOR_DEFAULTTOPRIMARY), &mi)) {
      SetWindowLongPtrW(hwnd, GWL_STYLE, style & ~WS_OVERLAPPEDWINDOW);
      SetWindowPos(
          hwnd,
          HWND_TOP,
          mi.rcMonitor.left,
          mi.rcMonitor.top,
          mi.rcMonitor.right - mi.rcMonitor.left,
          mi.rcMonitor.bottom - mi.rcMonitor.top,
          SWP_NOOWNERZORDER | SWP_FRAMECHANGED);
      g_is_fullscreen = TRUE;
    }
  } else {
    SetWindowLongPtrW(hwnd, GWL_STYLE, style | WS_OVERLAPPEDWINDOW);
    SetWindowPlacement(hwnd, &g_prev_placement);
    SetWindowPos(
        hwnd, NULL, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOOWNERZORDER | SWP_FRAMECHANGED);
    g_is_fullscreen = FALSE;
  }
}

/* ============================================================================
 * 2. Servidor HTTP Local Multithread (localhost IPv4 + IPv6 + Backup Nativo)
 * ============================================================================ */

static const char *guess_mime_type(const char *path) {
  const char *dot = strrchr(path, '.');
  if (!dot) return "application/octet-stream";
  if (_stricmp(dot, ".html") == 0 || _stricmp(dot, ".htm") == 0) return "text/html; charset=utf-8";
  if (_stricmp(dot, ".js") == 0 || _stricmp(dot, ".mjs") == 0) return "text/javascript; charset=utf-8";
  if (_stricmp(dot, ".css") == 0) return "text/css; charset=utf-8";
  if (_stricmp(dot, ".json") == 0 || _stricmp(dot, ".webmanifest") == 0) return "application/json; charset=utf-8";
  if (_stricmp(dot, ".wasm") == 0) return "application/wasm";
  if (_stricmp(dot, ".svg") == 0) return "image/svg+xml";
  if (_stricmp(dot, ".png") == 0) return "image/png";
  if (_stricmp(dot, ".ico") == 0) return "image/x-icon";
  if (_stricmp(dot, ".jpg") == 0 || _stricmp(dot, ".jpeg") == 0) return "image/jpeg";
  if (_stricmp(dot, ".webp") == 0) return "image/webp";
  if (_stricmp(dot, ".gif") == 0) return "image/gif";
  if (_stricmp(dot, ".woff2") == 0) return "font/woff2";
  if (_stricmp(dot, ".woff") == 0) return "font/woff";
  if (_stricmp(dot, ".ttf") == 0) return "font/ttf";
  if (_stricmp(dot, ".otf") == 0) return "font/otf";
  if (_stricmp(dot, ".pdf") == 0) return "application/pdf";
  if (_stricmp(dot, ".mp3") == 0) return "audio/mpeg";
  if (_stricmp(dot, ".wav") == 0) return "audio/wav";
  if (_stricmp(dot, ".ogg") == 0 || _stricmp(dot, ".oga") == 0) return "audio/ogg";
  if (_stricmp(dot, ".mp4") == 0 || _stricmp(dot, ".m4a") == 0) return "audio/mp4";
  if (_stricmp(dot, ".webm") == 0) return "audio/webm";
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
    if (*s == '%' && s[1] && s[2]) {
      int hi = hex_val(s[1]);
      int lo = hex_val(s[2]);
      if (hi >= 0 && lo >= 0) {
        *dst++ = (char)((hi << 4) | lo);
        s += 3;
        continue;
      }
    } else if (*s == '+') {
      *dst++ = ' ';
      s++;
      continue;
    }
    *dst++ = *s++;
  }
  *dst = '\0';
}

static void extract_query_param(const char *query, const char *key, char *out, size_t out_sz) {
  if (!out || out_sz == 0) return;
  out[0] = '\0';
  if (!query || !key || !key[0]) return;
  size_t klen = strlen(key);
  const char *p = query;
  while (*p) {
    const char *amp = strchr(p, '&');
    size_t seg_len = amp ? (size_t)(amp - p) : strlen(p);
    const char *eq = memchr(p, '=', seg_len);
    size_t name_len = eq ? (size_t)(eq - p) : seg_len;
    if (name_len == klen && strncmp(p, key, klen) == 0) {
      if (eq) {
        size_t vlen = seg_len - name_len - 1;
        if (vlen >= out_sz) vlen = out_sz - 1;
        memcpy(out, eq + 1, vlen);
        out[vlen] = '\0';
        url_decode_inplace(out);
      }
      return;
    }
    if (!amp) break;
    p = amp + 1;
  }
}

static void sanitize_file_token_w(const char *in, wchar_t *out, size_t max_chars) {
  size_t oi = 0;
  for (size_t i = 0; in && in[i] && oi + 1 < max_chars; i++) {
    unsigned char ch = (unsigned char)in[i];
    if (isalnum(ch) || ch == '_' || ch == '-') {
      out[oi++] = (wchar_t)ch;
    } else {
      out[oi++] = L'_';
    }
  }
  if (oi == 0 && max_chars > 8) {
    wcscpy(out, L"default");
    return;
  }
  out[oi] = L'\0';
}

static BOOL write_buffer_to_wfile_atomic(const wchar_t *target_path, const char *data, size_t len) {
  if (g_file_write_cs_ready) EnterCriticalSection(&g_file_write_cs);
  LONG seq = InterlockedIncrement(&g_tmp_file_seq);
  wchar_t tmp_path[MAX_PATH * 2];
  _snwprintf(tmp_path, (MAX_PATH * 2) - 1, L"%s.tmp.%ld", target_path, (long)seq);

  HANDLE hFile = CreateFileW(
      tmp_path, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
  if (hFile == INVALID_HANDLE_VALUE) {
    if (g_file_write_cs_ready) LeaveCriticalSection(&g_file_write_cs);
    return FALSE;
  }

  size_t written_total = 0;
  BOOL ok = TRUE;
  while (written_total < len) {
    DWORD chunk = (DWORD)((len - written_total) > (4 * 1024 * 1024) ? (4 * 1024 * 1024) : (len - written_total));
    DWORD written = 0;
    if (!WriteFile(hFile, data + written_total, chunk, &written, NULL) || written == 0) {
      ok = FALSE;
      break;
    }
    written_total += (size_t)written;
  }
  FlushFileBuffers(hFile);
  CloseHandle(hFile);

  if (!ok) {
    DeleteFileW(tmp_path);
    if (g_file_write_cs_ready) LeaveCriticalSection(&g_file_write_cs);
    return FALSE;
  }
  if (!MoveFileExW(tmp_path, target_path, MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)) {
    DeleteFileW(tmp_path);
    if (g_file_write_cs_ready) LeaveCriticalSection(&g_file_write_cs);
    return FALSE;
  }
  if (g_file_write_cs_ready) LeaveCriticalSection(&g_file_write_cs);
  return TRUE;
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
  if (!g_bridge_cs_ready || !is_valid_oauth_sid(sid) || !body || body_len == 0) return;
  char *copy = (char *)malloc(body_len + 1);
  if (!copy) return;
  memcpy(copy, body, body_len);
  copy[body_len] = '\0';

  EnterCriticalSection(&g_bridge_cs);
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
  LeaveCriticalSection(&g_bridge_cs);
}

static char *take_oauth_bridge_payload(const char *sid) {
  if (!g_bridge_cs_ready || !is_valid_oauth_sid(sid)) return NULL;
  char *found = NULL;
  EnterCriticalSection(&g_bridge_cs);
  for (size_t i = 0; i < OAUTH_SLOTS; i++) {
    if (g_oauth_slots[i].payload && strcmp(g_oauth_slots[i].sid, sid) == 0) {
      found = g_oauth_slots[i].payload;
      g_oauth_slots[i].payload = NULL;
      g_oauth_slots[i].sid[0] = '\0';
      break;
    }
  }
  LeaveCriticalSection(&g_bridge_cs);
  return found;
}

static int send_all(SOCKET sock, const char *buf, size_t len) {
  size_t sent = 0;
  while (sent < len) {
    int n = send(sock, buf + sent, (int)((len - sent) > 65536 ? 65536 : (len - sent)), 0);
    if (n <= 0) return -1;
    sent += (size_t)n;
  }
  return 0;
}

static void send_http_response_cached(
    SOCKET client,
    int status,
    const char *status_text,
    const char *mime,
    const char *cache_ctrl,
    const unsigned char *body,
    size_t body_len,
    int head_only) {
  char header[640];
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
      cache_ctrl ? cache_ctrl : "no-store");
  if (hlen > 0) {
    send_all(client, header, (size_t)hlen);
    if (!head_only && body && body_len > 0) {
      send_all(client, (const char *)body, body_len);
    }
  }
}

static void send_http_response(
    SOCKET client,
    int status,
    const char *status_text,
    const char *mime,
    const unsigned char *body,
    size_t body_len,
    int head_only) {
  send_http_response_cached(client, status, status_text, mime, "no-store", body, body_len, head_only);
}

static void send_json_str(SOCKET client, int status, const char *status_text, const char *json) {
  const char *safe = json ? json : "{}";
  send_http_response(
      client, status, status_text, "application/json; charset=utf-8", (const unsigned char *)safe, strlen(safe), 0);
}

static int serve_wfile_from_path(SOCKET client, const wchar_t *wpath, const char *mime, int head_only) {
  HANDLE hFile = CreateFileW(
      wpath, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
  if (hFile == INVALID_HANDLE_VALUE) return 0;

  LARGE_INTEGER sz;
  if (!GetFileSizeEx(hFile, &sz) || sz.QuadPart < 0 || sz.QuadPart > MAX_HTTP_BODY_BYTES) {
    CloseHandle(hFile);
    return 0;
  }

  size_t total = (size_t)sz.QuadPart;
  unsigned char *buf = (unsigned char *)malloc(total + 1);
  if (!buf) {
    CloseHandle(hFile);
    return 0;
  }

  size_t rd_total = 0;
  while (rd_total < total) {
    DWORD chunk = (DWORD)((total - rd_total) > (4 * 1024 * 1024) ? (4 * 1024 * 1024) : (total - rd_total));
    DWORD got = 0;
    if (!ReadFile(hFile, buf + rd_total, chunk, &got, NULL) || got == 0) break;
    rd_total += (size_t)got;
  }
  CloseHandle(hFile);

  send_http_response(client, 200, "OK", mime, buf, rd_total, head_only);
  free(buf);
  return 1;
}

static const EmbeddedAsset *find_embedded_asset(const char *url_path) {
  for (size_t i = 0; i < EMBEDDED_ASSETS_COUNT; i++) {
    if (strcmp(EMBEDDED_ASSETS[i].path, url_path) == 0) {
      return &EMBEDDED_ASSETS[i];
    }
  }
  return NULL;
}

static int try_serve_disk_file(SOCKET client, const char *url_path, int head_only) {
  if (!g_has_disk_files) return 0;
  if (strstr(url_path, "..") != NULL) return 0;

  char full_path[MAX_PATH * 2];
  snprintf(full_path, sizeof(full_path), "%s%s", g_root_dir, url_path);
  for (char *p = full_path; *p; p++) {
    if (*p == '/') *p = '\\';
  }

  FILE *f = fopen(full_path, "rb");
  if (!f) return 0;

  if (fseek(f, 0, SEEK_END) != 0) {
    fclose(f);
    return 0;
  }
  long sz = ftell(f);
  if (sz < 0) {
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

  send_http_response(client, 200, "OK", guess_mime_type(url_path), buf, rd, head_only);
  free(buf);
  return 1;
}

static long long parse_content_length(const char *headers, size_t headers_len) {
  const char *p = headers;
  const char *end = headers + headers_len;
  while (p < end) {
    const char *eol = memchr(p, '\n', (size_t)(end - p));
    size_t line_len = eol ? (size_t)(eol - p) : (size_t)(end - p);
    if (line_len >= 15 && _strnicmp(p, "Content-Length:", 15) == 0) {
      const char *val = p + 15;
      while (val < p + line_len && (*val == ' ' || *val == '\t')) val++;
      unsigned long long parsed = strtoull(val, NULL, 10);
      if (parsed > (unsigned long long)MAX_HTTP_BODY_BYTES) return -1;
      return (long long)parsed;
    }
    if (!eol) break;
    p = eol + 1;
  }
  return 0;
}

static char *read_full_http_request(
    SOCKET client, size_t *out_header_len, size_t *out_body_len, BOOL *out_too_large) {
  if (out_too_large) *out_too_large = FALSE;
  size_t cap = 8192;
  size_t len = 0;
  char *buf = (char *)malloc(cap);
  if (!buf) return NULL;

  int header_end_pos = -1;
  long long expected_body = 0;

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

    int r = recv(client, buf + len, (int)(cap - len - 1), 0);
    if (r <= 0) break;
    len += (size_t)r;
    buf[len] = '\0';

    if (header_end_pos < 0) {
      char *sep = strstr(buf, "\r\n\r\n");
      if (sep) {
        header_end_pos = (int)((sep - buf) + 4);
        expected_body = parse_content_length(buf, (size_t)header_end_pos);
        if (expected_body < 0) {
          if (out_too_large) *out_too_large = TRUE;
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

static BOOL http_header_value_equals(const char *value, size_t value_len, const char *expected) {
  size_t expected_len = strlen(expected);
  return value_len == expected_len && _strnicmp(value, expected, expected_len) == 0;
}

static BOOL is_loopback_authority(const char *value, size_t value_len, int bound_port) {
  char localhost[64], loopback[64], ipv6[64];
  snprintf(localhost, sizeof(localhost), "localhost:%d", bound_port);
  snprintf(loopback, sizeof(loopback), "127.0.0.1:%d", bound_port);
  snprintf(ipv6, sizeof(ipv6), "[::1]:%d", bound_port);
  return http_header_value_equals(value, value_len, localhost) ||
         http_header_value_equals(value, value_len, loopback) ||
         http_header_value_equals(value, value_len, ipv6);
}

static BOOL is_allowed_host_header(const char *headers, size_t hlen, int bound_port) {
  const char *p = headers;
  const char *end = headers + hlen;
  BOOL found = FALSE;
  while (p < end) {
    const char *eol = memchr(p, '\n', (size_t)(end - p));
    size_t line_len = eol ? (size_t)(eol - p) : (size_t)(end - p);
    if (line_len >= 5 && _strnicmp(p, "Host:", 5) == 0) {
      if (found) return FALSE;
      found = TRUE;
      const char *value = p + 5;
      size_t value_len = line_len - 5;
      trim_http_header_value(&value, &value_len);
      if (!is_loopback_authority(value, value_len, bound_port)) return FALSE;
    }
    if (!eol) break;
    p = eol + 1;
  }
  return found;
}

static BOOL contains_host_127(const char *headers, size_t hlen, int bound_port) {
  char expected[64];
  snprintf(expected, sizeof(expected), "127.0.0.1:%d", bound_port);
  const char *p = headers;
  const char *end = headers + hlen;
  while (p < end) {
    const char *eol = memchr(p, '\n', (size_t)(end - p));
    size_t line_len = eol ? (size_t)(eol - p) : (size_t)(end - p);
    if (line_len >= 5 && _strnicmp(p, "Host:", 5) == 0) {
      const char *value = p + 5;
      size_t value_len = line_len - 5;
      trim_http_header_value(&value, &value_len);
      return http_header_value_equals(value, value_len, expected);
    }
    if (!eol) break;
    p = eol + 1;
  }
  return FALSE;
}

static BOOL is_allowed_internal_origin(const char *headers, size_t hlen, int bound_port) {
  char ok1[64], ok2[64], ok3[64];
  snprintf(ok1, sizeof(ok1), "http://localhost:%d", bound_port);
  snprintf(ok2, sizeof(ok2), "http://127.0.0.1:%d", bound_port);
  snprintf(ok3, sizeof(ok3), "http://[::1]:%d", bound_port);

  const char *p = headers;
  const char *end = headers + hlen;
  BOOL origin_ok = FALSE;
  BOOL fetch_same_origin = FALSE;
  BOOL origin_seen = FALSE;
  BOOL fetch_seen = FALSE;
  while (p < end) {
    const char *eol = memchr(p, '\n', (size_t)(end - p));
    size_t line_len = eol ? (size_t)(eol - p) : (size_t)(end - p);
    if (line_len >= 7 && _strnicmp(p, "Origin:", 7) == 0) {
      if (origin_seen) return FALSE;
      origin_seen = TRUE;
      const char *value = p + 7;
      size_t value_len = line_len - 7;
      trim_http_header_value(&value, &value_len);
      if (!(http_header_value_equals(value, value_len, ok1) ||
            http_header_value_equals(value, value_len, ok2) ||
            http_header_value_equals(value, value_len, ok3))) {
        return FALSE;
      }
      origin_ok = TRUE;
    } else if (line_len >= 15 && _strnicmp(p, "Sec-Fetch-Site:", 15) == 0) {
      if (fetch_seen) return FALSE;
      fetch_seen = TRUE;
      const char *value = p + 15;
      size_t value_len = line_len - 15;
      trim_http_header_value(&value, &value_len);
      if (!http_header_value_equals(value, value_len, "same-origin")) return FALSE;
      fetch_same_origin = TRUE;
    }
    if (!eol) break;
    p = eol + 1;
  }
  return origin_ok || fetch_same_origin;
}

static BOOL has_dangerous_encoded_sequence(const char *raw) {
  for (size_t i = 0; raw[i]; i++) {
    if (raw[i] == '%' && raw[i + 1] && raw[i + 2]) {
      if ((raw[i + 1] == '0' && raw[i + 2] == '0') ||
          (raw[i + 1] == '2' && raw[i + 2] == '5')) {
        return TRUE;
      }
    }
  }
  return FALSE;
}

static DWORD WINAPI client_worker_thread(LPVOID param) {
  SOCKET client = (SOCKET)(ULONG_PTR)param;

  BOOL nodelay = TRUE;
  setsockopt(client, IPPROTO_TCP, TCP_NODELAY, (const char *)&nodelay, sizeof(nodelay));

  DWORD timeout_ms = 20000;
  setsockopt(client, SOL_SOCKET, SO_RCVTIMEO, (const char *)&timeout_ms, sizeof(timeout_ms));

  size_t header_len = 0;
  size_t body_len = 0;
  BOOL too_large = FALSE;
  char *req = read_full_http_request(client, &header_len, &body_len, &too_large);
  if (!req) {
    if (too_large) {
      send_json_str(client, 413, "Payload Too Large", "{\"error\":\"payload_too_large\"}");
    }
    closesocket(client);
    return 0;
  }

  char method[16] = {0};
  char raw_url[2048] = {0};
  if (sscanf(req, "%15s %2047s", method, raw_url) != 2) {
    free(req);
    closesocket(client);
    return 0;
  }

  if (!is_allowed_host_header(req, header_len, g_bound_port)) {
    send_json_str(client, 403, "Forbidden", "{\"error\":\"forbidden_host\"}");
    free(req);
    closesocket(client);
    return 0;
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
    closesocket(client);
    return 0;
  }

  /* Decodifica ANTES da guarda /__ para bloquear /%5f__farolingo_machine_auth */
  url_decode_inplace(raw_url);
  if (strstr(raw_url, "..") != NULL || strchr(raw_url, '\\') != NULL) {
    send_json_str(client, 400, "Bad Request", "{\"error\":\"invalid_path\"}");
    free(req);
    closesocket(client);
    return 0;
  }

  if (_stricmp(method, "OPTIONS") == 0) {
    if (!is_allowed_internal_origin(req, header_len, g_bound_port)) {
      send_json_str(client, 403, "Forbidden", "{\"error\":\"forbidden_origin\"}");
    } else {
      send_http_response(client, 204, "No Content", "text/plain; charset=utf-8", NULL, 0, 1);
    }
    free(req);
    closesocket(client);
    return 0;
  }

  if (strncmp(raw_url, "/__", 3) == 0 && !is_allowed_internal_origin(req, header_len, g_bound_port)) {
    send_json_str(client, 403, "Forbidden", "{\"error\":\"forbidden_origin\"}");
    free(req);
    closesocket(client);
    return 0;
  }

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
    closesocket(client);
    return 0;
  }

  const char *body_ptr = req + header_len;

  if (strcmp(raw_url, "/__desktop_ping") == 0) {
    char ping_json[160];
    snprintf(
        ping_json,
        sizeof(ping_json),
        "{\"ok\":true,\"platform\":\"windows\",\"version\":\"2.1.0\",\"fallbackBrowser\":%s}",
        g_fallback_browser_mode ? "true" : "false");
    send_json_str(client, 200, "OK", ping_json);
    free(req);
    closesocket(client);
    return 0;
  }

  if (strcmp(raw_url, "/__farolingo_heartbeat") == 0) {
    g_last_heartbeat_tick = GetTickCount();
    g_bye_received_tick = 0;
    send_json_str(client, 200, "OK", "{\"ok\":true}");
    free(req);
    closesocket(client);
    return 0;
  }

  if (strcmp(raw_url, "/__farolingo_bye") == 0) {
    if (g_fallback_browser_mode) {
      DWORD now_tick = GetTickCount();
      g_bye_received_tick = now_tick ? now_tick : 1;
    }
    send_json_str(client, 200, "OK", "{\"ok\":true}");
    free(req);
    closesocket(client);
    return 0;
  }

  if (strcmp(raw_url, "/__farolingo_open_external_oauth") == 0 && _stricmp(method, "POST") == 0) {
    char sid[96] = {0};
    extract_query_param(raw_query, "sid", sid, sizeof(sid));
    if (!is_valid_oauth_sid(sid)) {
      send_json_str(client, 400, "Bad Request", "{\"error\":\"invalid_sid\"}");
      free(req);
      closesocket(client);
      return 0;
    }

    char safe_sid[96] = {0};
    size_t si = 0;
    for (size_t i = 0; sid[i] && si + 1 < sizeof(safe_sid); i++) {
      unsigned char ch = (unsigned char)sid[i];
      safe_sid[si++] = (isalnum(ch) || ch == '_' || ch == '-') ? (char)ch : '_';
    }
    safe_sid[si] = '\0';

    char bridge_url[512];
    snprintf(
        bridge_url,
        sizeof(bridge_url),
        "http://localhost:%d/google-auth-bridge.html?sid=%s&platform=windows",
        g_bound_port,
        safe_sid[0] ? safe_sid : "default");
    HINSTANCE hRes = ShellExecuteA(NULL, "open", bridge_url, NULL, NULL, SW_SHOWNORMAL);
    send_json_str(
        client,
        200,
        "OK",
        ((INT_PTR)hRes > 32) ? "{\"ok\":true,\"opened\":true}" : "{\"ok\":true,\"opened\":false}");
    free(req);
    closesocket(client);
    return 0;
  }

  if (strcmp(raw_url, "/__farolingo_oauth_bridge") == 0) {
    char sid[96] = {0};
    extract_query_param(raw_query, "sid", sid, sizeof(sid));
    if (!is_valid_oauth_sid(sid)) {
      send_json_str(client, 403, "Forbidden", "{\"error\":\"invalid_sid\"}");
      free(req);
      closesocket(client);
      return 0;
    }

    if (_stricmp(method, "POST") == 0) {
      store_oauth_bridge_payload(sid, body_ptr, body_len);
      if (g_hwnd) PostMessageW(g_hwnd, WM_FAROLINGO_PRESENT, 0, 0);
      send_json_str(client, 200, "OK", "{\"ok\":true}");
      free(req);
      closesocket(client);
      return 0;
    }

    char *found = take_oauth_bridge_payload(sid);
    if (found) {
      send_json_str(client, 200, "OK", found);
      free(found);
    } else {
      send_json_str(client, 200, "OK", "{\"pending\":true}");
    }
    free(req);
    closesocket(client);
    return 0;
  }

  if (strcmp(raw_url, "/__farolingo_machine_auth") == 0) {
    wchar_t auth_file[MAX_PATH * 2];
    _snwprintf(auth_file, (MAX_PATH * 2) - 1, L"%s\\machine_auth.json", g_machine_data_dir);
    if (_stricmp(method, "POST") == 0) {
      write_buffer_to_wfile_atomic(auth_file, body_ptr, body_len);
      send_json_str(client, 200, "OK", "{\"ok\":true}");
    } else if (_stricmp(method, "DELETE") == 0) {
      DeleteFileW(auth_file);
      send_json_str(client, 200, "OK", "{\"ok\":true}");
    } else {
      if (!serve_wfile_from_path(client, auth_file, "application/json; charset=utf-8", 0)) {
        send_json_str(client, 200, "OK", "{}");
      }
    }
    free(req);
    closesocket(client);
    return 0;
  }

  if (strcmp(raw_url, "/__farolingo_machine_userdata") == 0) {
    char raw_uid[128] = {0};
    wchar_t safe_uid[128] = {0};
    extract_query_param(raw_query, "uid", raw_uid, sizeof(raw_uid));
    sanitize_file_token_w(raw_uid, safe_uid, 128);

    wchar_t data_file[MAX_PATH * 2];
    _snwprintf(data_file, (MAX_PATH * 2) - 1, L"%s\\userdata_%s.json", g_machine_data_dir, safe_uid);

    if (_stricmp(method, "POST") == 0) {
      write_buffer_to_wfile_atomic(data_file, body_ptr, body_len);
      send_json_str(client, 200, "OK", "{\"ok\":true}");
    } else {
      if (!serve_wfile_from_path(client, data_file, "application/json; charset=utf-8", 0)) {
        send_json_str(client, 404, "Not Found", "{\"empty\":true}");
      }
    }
    free(req);
    closesocket(client);
    return 0;
  }

  int head_only = (_stricmp(method, "HEAD") == 0);
  if (_stricmp(method, "GET") != 0 && !head_only) {
    const char *msg = "Metodo nao suportado";
    send_http_response(
        client, 405, "Method Not Allowed", "text/plain; charset=utf-8", (const unsigned char *)msg, strlen(msg), 1);
    free(req);
    closesocket(client);
    return 0;
  }

  const char *target = (strcmp(raw_url, "/") == 0 || raw_url[0] == '\0') ? "/index.html" : raw_url;

  if (try_serve_disk_file(client, target, head_only)) {
    free(req);
    closesocket(client);
    return 0;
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
    closesocket(client);
    return 0;
  }

  const char *not_found = "Arquivo nao encontrado";
  send_http_response(
      client, 404, "Not Found", "text/plain; charset=utf-8", (const unsigned char *)not_found, strlen(not_found), head_only);
  free(req);
  closesocket(client);
  return 0;
}

static void spawn_client_worker(SOCKET client) {
  HANDLE hWorker = CreateThread(NULL, 256 * 1024, client_worker_thread, (LPVOID)(ULONG_PTR)client, STACK_SIZE_PARAM_IS_A_RESERVATION, NULL);
  if (hWorker) {
    CloseHandle(hWorker);
  } else {
    client_worker_thread((LPVOID)(ULONG_PTR)client);
  }
}

static DWORD WINAPI http_accept_loop(LPVOID param) {
  SOCKET listen_sock = (SOCKET)(ULONG_PTR)param;
  while (g_running && listen_sock != INVALID_SOCKET) {
    SOCKET client = accept(listen_sock, NULL, NULL);
    if (client == INVALID_SOCKET) {
      if (!g_running) break;
      continue;
    }
    spawn_client_worker(client);
  }
  return 0;
}

static BOOL start_local_http_server(void) {
  WSADATA wsa;
  if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) return FALSE;

  if (!g_bridge_cs_ready) {
    InitializeCriticalSection(&g_bridge_cs);
    g_bridge_cs_ready = TRUE;
  }
  if (!g_file_write_cs_ready) {
    InitializeCriticalSection(&g_file_write_cs);
    g_file_write_cs_ready = TRUE;
  }

  for (int i = 0; i < MAX_PORT_TRIES; i++) {
    int candidate = DEFAULT_PORT + i;
    SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (s == INVALID_SOCKET) continue;

    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr.sin_port = htons((u_short)candidate);

    if (bind(s, (struct sockaddr *)&addr, sizeof(addr)) == 0 && listen(s, SOMAXCONN) == 0) {
      g_listen_sock = s;
      g_bound_port = candidate;
      break;
    }
    closesocket(s);
  }

  if (g_listen_sock == INVALID_SOCKET) return FALSE;

  /* Também escuta em ::1 (IPv6 loopback) na mesma porta para resolução instantânea de `localhost` */
  SOCKET s6 = socket(AF_INET6, SOCK_STREAM, IPPROTO_TCP);
  if (s6 != INVALID_SOCKET) {
    DWORD v6only = 1;
    setsockopt(s6, IPPROTO_IPV6, IPV6_V6ONLY, (const char *)&v6only, sizeof(v6only));
    struct sockaddr_in6 addr6;
    memset(&addr6, 0, sizeof(addr6));
    addr6.sin6_family = AF_INET6;
    addr6.sin6_addr = in6addr_loopback;
    addr6.sin6_port = htons((u_short)g_bound_port);
    if (bind(s6, (struct sockaddr *)&addr6, sizeof(addr6)) == 0 && listen(s6, SOMAXCONN) == 0) {
      g_listen_sock6 = s6;
    } else {
      closesocket(s6);
    }
  }

  _snwprintf(g_app_url, 127, L"http://localhost:%d/", g_bound_port);
  HANDLE hThread4 = CreateThread(NULL, 0, http_accept_loop, (LPVOID)(ULONG_PTR)g_listen_sock, 0, NULL);
  if (hThread4) CloseHandle(hThread4);
  if (g_listen_sock6 != INVALID_SOCKET) {
    HANDLE hThread6 = CreateThread(NULL, 0, http_accept_loop, (LPVOID)(ULONG_PTR)g_listen_sock6, 0, NULL);
    if (hThread6) CloseHandle(hThread6);
  }
  return TRUE;
}

/* ============================================================================
 * 3. Handlers COM Puros em C para o Motor Nativo Microsoft WebView2
 * ============================================================================ */

typedef struct {
  ICoreWebView2AcceleratorKeyPressedEventHandler iface;
  LONG ref_count;
} AccelHandler;

static HRESULT STDMETHODCALLTYPE Accel_QueryInterface(
    ICoreWebView2AcceleratorKeyPressedEventHandler *This, REFIID riid, void **ppv) {
  if (!ppv) return E_POINTER;
  if (IsEqualIID(riid, &IID_IUnknown) ||
      IsEqualIID(riid, &IID_ICoreWebView2AcceleratorKeyPressedEventHandler)) {
    *ppv = This;
    This->lpVtbl->AddRef(This);
    return S_OK;
  }
  *ppv = NULL;
  return E_NOINTERFACE;
}

static ULONG STDMETHODCALLTYPE Accel_AddRef(ICoreWebView2AcceleratorKeyPressedEventHandler *This) {
  AccelHandler *self = (AccelHandler *)This;
  return (ULONG)InterlockedIncrement(&self->ref_count);
}

static ULONG STDMETHODCALLTYPE Accel_Release(ICoreWebView2AcceleratorKeyPressedEventHandler *This) {
  AccelHandler *self = (AccelHandler *)This;
  LONG c = InterlockedDecrement(&self->ref_count);
  if (c == 0) free(self);
  return (ULONG)c;
}

static HRESULT STDMETHODCALLTYPE Accel_Invoke(
    ICoreWebView2AcceleratorKeyPressedEventHandler *This,
    ICoreWebView2Controller *sender,
    ICoreWebView2AcceleratorKeyPressedEventArgs *args) {
  (void)This;
  (void)sender;
  COREWEBVIEW2_KEY_EVENT_KIND kind;
  UINT vkey = 0;
  if (SUCCEEDED(ICoreWebView2AcceleratorKeyPressedEventArgs_get_KeyEventKind(args, &kind)) &&
      kind == COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN &&
      SUCCEEDED(ICoreWebView2AcceleratorKeyPressedEventArgs_get_VirtualKey(args, &vkey))) {
    if (vkey == VK_F11 && g_hwnd) {
      toggle_fullscreen(g_hwnd);
      ICoreWebView2AcceleratorKeyPressedEventArgs_put_Handled(args, TRUE);
    }
  }
  return S_OK;
}

static ICoreWebView2AcceleratorKeyPressedEventHandlerVtbl g_accel_vtbl = {
    Accel_QueryInterface,
    Accel_AddRef,
    Accel_Release,
    Accel_Invoke,
};

typedef struct {
  ICoreWebView2CreateCoreWebView2ControllerCompletedHandler iface;
  LONG ref_count;
} ControllerHandler;

static HRESULT STDMETHODCALLTYPE Ctrl_QueryInterface(
    ICoreWebView2CreateCoreWebView2ControllerCompletedHandler *This, REFIID riid, void **ppv) {
  if (!ppv) return E_POINTER;
  if (IsEqualIID(riid, &IID_IUnknown) ||
      IsEqualIID(riid, &IID_ICoreWebView2CreateCoreWebView2ControllerCompletedHandler)) {
    *ppv = This;
    This->lpVtbl->AddRef(This);
    return S_OK;
  }
  *ppv = NULL;
  return E_NOINTERFACE;
}

static ULONG STDMETHODCALLTYPE Ctrl_AddRef(
    ICoreWebView2CreateCoreWebView2ControllerCompletedHandler *This) {
  ControllerHandler *self = (ControllerHandler *)This;
  return (ULONG)InterlockedIncrement(&self->ref_count);
}

static ULONG STDMETHODCALLTYPE Ctrl_Release(
    ICoreWebView2CreateCoreWebView2ControllerCompletedHandler *This) {
  ControllerHandler *self = (ControllerHandler *)This;
  LONG c = InterlockedDecrement(&self->ref_count);
  if (c == 0) free(self);
  return (ULONG)c;
}

static void resize_webview_to_client(HWND hwnd) {
  if (!g_wv_controller || !hwnd) return;
  RECT bounds;
  GetClientRect(hwnd, &bounds);
  ICoreWebView2Controller_put_Bounds(g_wv_controller, bounds);
}

/* Fallback caso uma máquina antiga não possua o runtime WebView2 instalado */
static void launch_chromeless_app_fallback(void) {
  g_fallback_browser_mode = TRUE;
  g_last_heartbeat_tick = GetTickCount();
  g_bye_received_tick = 0;
  if (g_hwnd) {
    SetTimer(g_hwnd, FALLBACK_WATCHDOG_TIMER_ID, 2000, NULL);
  }

  char url_utf8[128];
  snprintf(url_utf8, sizeof(url_utf8), "http://localhost:%d/", g_bound_port);

  const char *candidates[] = {
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  };
  char args[256];
  snprintf(args, sizeof(args), "--app=%s --window-size=1280,820", url_utf8);

  for (size_t i = 0; i < sizeof(candidates) / sizeof(candidates[0]); i++) {
    if (GetFileAttributesA(candidates[i]) != INVALID_FILE_ATTRIBUTES) {
      ShellExecuteA(NULL, "open", candidates[i], args, NULL, SW_SHOWNORMAL);
      return;
    }
  }
  ShellExecuteW(NULL, L"open", g_app_url, NULL, NULL, SW_SHOWNORMAL);
}

static HRESULT STDMETHODCALLTYPE Ctrl_Invoke(
    ICoreWebView2CreateCoreWebView2ControllerCompletedHandler *This,
    HRESULT errorCode,
    ICoreWebView2Controller *controller) {
  (void)This;
  if (FAILED(errorCode) || !controller) {
    if (g_hwnd) ShowWindow(g_hwnd, SW_HIDE);
    launch_chromeless_app_fallback();
    return S_OK;
  }

  g_wv_controller = controller;
  ICoreWebView2Controller_AddRef(g_wv_controller);
  ICoreWebView2Controller_get_CoreWebView2(g_wv_controller, &g_wv_view);

  if (g_wv_view) {
    ICoreWebView2Settings *settings = NULL;
    if (SUCCEEDED(ICoreWebView2_get_Settings(g_wv_view, &settings)) && settings) {
      ICoreWebView2Settings_put_IsScriptEnabled(settings, TRUE);
      ICoreWebView2Settings_put_AreDefaultScriptDialogsEnabled(settings, TRUE);
      ICoreWebView2Settings_put_IsWebMessageEnabled(settings, TRUE);
      ICoreWebView2Settings_put_IsStatusBarEnabled(settings, FALSE);
      ICoreWebView2Settings_put_AreDevToolsEnabled(settings, TRUE);
      ICoreWebView2Settings_put_IsZoomControlEnabled(settings, TRUE);
      ICoreWebView2Settings_Release(settings);
    }

    /* Atalho F11 para tela cheia nativa */
    AccelHandler *accel = (AccelHandler *)calloc(1, sizeof(AccelHandler));
    if (accel) {
      accel->iface.lpVtbl = &g_accel_vtbl;
      accel->ref_count = 1;
      EventRegistrationToken token;
      ICoreWebView2Controller_add_AcceleratorKeyPressed(g_wv_controller, &accel->iface, &token);
      Accel_Release(&accel->iface);
    }

    resize_webview_to_client(g_hwnd);
    ICoreWebView2Controller_put_IsVisible(g_wv_controller, TRUE);
    ICoreWebView2_Navigate(g_wv_view, g_app_url);
  }
  return S_OK;
}

static ICoreWebView2CreateCoreWebView2ControllerCompletedHandlerVtbl g_ctrl_vtbl = {
    Ctrl_QueryInterface,
    Ctrl_AddRef,
    Ctrl_Release,
    Ctrl_Invoke,
};

typedef struct {
  ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler iface;
  LONG ref_count;
} EnvHandler;

static HRESULT STDMETHODCALLTYPE Env_QueryInterface(
    ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler *This, REFIID riid, void **ppv) {
  if (!ppv) return E_POINTER;
  if (IsEqualIID(riid, &IID_IUnknown) ||
      IsEqualIID(riid, &IID_ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler)) {
    *ppv = This;
    This->lpVtbl->AddRef(This);
    return S_OK;
  }
  *ppv = NULL;
  return E_NOINTERFACE;
}

static ULONG STDMETHODCALLTYPE Env_AddRef(
    ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler *This) {
  EnvHandler *self = (EnvHandler *)This;
  return (ULONG)InterlockedIncrement(&self->ref_count);
}

static ULONG STDMETHODCALLTYPE Env_Release(
    ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler *This) {
  EnvHandler *self = (EnvHandler *)This;
  LONG c = InterlockedDecrement(&self->ref_count);
  if (c == 0) free(self);
  return (ULONG)c;
}

static HRESULT STDMETHODCALLTYPE Env_Invoke(
    ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler *This,
    HRESULT errorCode,
    ICoreWebView2Environment *env) {
  (void)This;
  if (FAILED(errorCode) || !env || !g_hwnd) {
    if (g_hwnd) ShowWindow(g_hwnd, SW_HIDE);
    launch_chromeless_app_fallback();
    return S_OK;
  }

  ControllerHandler *ch = (ControllerHandler *)calloc(1, sizeof(ControllerHandler));
  if (!ch) return E_OUTOFMEMORY;
  ch->iface.lpVtbl = &g_ctrl_vtbl;
  ch->ref_count = 1;

  ICoreWebView2Environment_CreateCoreWebView2Controller(env, g_hwnd, &ch->iface);
  Ctrl_Release(&ch->iface);
  return S_OK;
}

static ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandlerVtbl g_env_vtbl = {
    Env_QueryInterface,
    Env_AddRef,
    Env_Release,
    Env_Invoke,
};

static BOOL init_embedded_webview2(HWND hwnd) {
  wchar_t dll_path[MAX_PATH] = {0};
  if (!extract_embedded_webview2_loader(dll_path, MAX_PATH)) {
    return FALSE;
  }

  HMODULE hWv2 = LoadLibraryW(dll_path);
  if (!hWv2) return FALSE;

  PFN_CreateCoreWebView2EnvironmentWithOptions fnCreateEnv =
      (PFN_CreateCoreWebView2EnvironmentWithOptions)(void *)GetProcAddress(
          hWv2, "CreateCoreWebView2EnvironmentWithOptions");
  if (!fnCreateEnv) return FALSE;

  EnvHandler *eh = (EnvHandler *)calloc(1, sizeof(EnvHandler));
  if (!eh) return FALSE;
  eh->iface.lpVtbl = &g_env_vtbl;
  eh->ref_count = 1;

  HRESULT hr = fnCreateEnv(NULL, g_user_data_dir, NULL, &eh->iface);
  Env_Release(&eh->iface);
  (void)hwnd;
  return SUCCEEDED(hr);
}

/* ============================================================================
 * 4. Loop Principal da Janela Nativa Win32 (`WndProc` & `WinMain`)
 * ============================================================================ */

static LRESULT CALLBACK FarolingoWndProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
  switch (msg) {
    case WM_SIZE:
      resize_webview_to_client(hwnd);
      return 0;

    case WM_MOVE:
      if (g_wv_controller) {
        ICoreWebView2Controller_NotifyParentWindowPositionChanged(g_wv_controller);
      }
      return 0;

    case WM_GETMINMAXINFO: {
      MINMAXINFO *mmi = (MINMAXINFO *)lParam;
      mmi->ptMinTrackSize.x = 400;
      mmi->ptMinTrackSize.y = 520;
      return 0;
    }

    case WM_KEYDOWN:
      if (wParam == VK_F11) {
        toggle_fullscreen(hwnd);
        return 0;
      }
      break;

    case WM_FAROLINGO_PRESENT:
      if (!g_fallback_browser_mode) {
        if (IsIconic(hwnd)) ShowWindow(hwnd, SW_RESTORE);
        ShowWindow(hwnd, SW_SHOW);
        SetForegroundWindow(hwnd);
      }
      return 0;

    case WM_FAROLINGO_REOPEN:
      if (g_fallback_browser_mode) {
        launch_chromeless_app_fallback();
      } else {
        if (IsIconic(hwnd)) ShowWindow(hwnd, SW_RESTORE);
        ShowWindow(hwnd, SW_SHOW);
        SetForegroundWindow(hwnd);
      }
      return 0;

    case WM_TIMER:
      if (wParam == FALLBACK_WATCHDOG_TIMER_ID && g_fallback_browser_mode) {
        DWORD now_tick = GetTickCount();
        DWORD bye_tick = g_bye_received_tick;
        if ((bye_tick != 0 && (DWORD)(now_tick - bye_tick) >= 4500) ||
            (DWORD)(now_tick - g_last_heartbeat_tick) >= 45000) {
          KillTimer(hwnd, FALLBACK_WATCHDOG_TIMER_ID);
          DestroyWindow(hwnd);
        }
      }
      return 0;

    case WM_CLOSE:
      if (!g_fallback_browser_mode) {
        save_window_bounds(hwnd);
      }
      DestroyWindow(hwnd);
      return 0;

    case WM_DESTROY:
      g_running = 0;
      if (g_wv_view) {
        ICoreWebView2_Release(g_wv_view);
        g_wv_view = NULL;
      }
      if (g_wv_controller) {
        ICoreWebView2Controller_Close(g_wv_controller);
        ICoreWebView2Controller_Release(g_wv_controller);
        g_wv_controller = NULL;
      }
      if (g_listen_sock != INVALID_SOCKET) {
        closesocket(g_listen_sock);
        g_listen_sock = INVALID_SOCKET;
      }
      if (g_listen_sock6 != INVALID_SOCKET) {
        closesocket(g_listen_sock6);
        g_listen_sock6 = INVALID_SOCKET;
      }
      PostQuitMessage(0);
      return 0;
  }
  return DefWindowProcW(hwnd, msg, wParam, lParam);
}

static void detect_disk_workspace(void) {
  GetModuleFileNameA(NULL, g_root_dir, MAX_PATH);
  char *slash = strrchr(g_root_dir, '\\');
  if (slash) *slash = '\0';

  char check_index[MAX_PATH * 2];
  snprintf(check_index, sizeof(check_index), "%s\\index.html", g_root_dir);
  DWORD attr = GetFileAttributesA(check_index);
  g_has_disk_files = (attr != INVALID_FILE_ATTRIBUTES && !(attr & FILE_ATTRIBUTE_DIRECTORY));
}

int WINAPI WinMain(HINSTANCE hInst, HINSTANCE hPrev, LPSTR lpCmdLine, int nCmdShow) {
  (void)hPrev;
  (void)lpCmdLine;

  /* 1. Se o aplicativo já estiver aberto, ativa a janela existente em vez de duplicar */
  HANDLE hMutex = CreateMutexW(NULL, TRUE, SINGLE_INSTANCE_MUTEX);
  if (hMutex && GetLastError() == ERROR_ALREADY_EXISTS) {
    HWND existing = FindWindowW(WINDOW_CLASS_NAME, NULL);
    if (existing) {
      if (IsWindowVisible(existing)) {
        if (IsIconic(existing)) ShowWindow(existing, SW_RESTORE);
        SetForegroundWindow(existing);
      } else {
        PostMessageW(existing, WM_FAROLINGO_REOPEN, 0, 0);
      }
    }
    CloseHandle(hMutex);
    return 0;
  }

  CoInitializeEx(NULL, COINIT_APARTMENTTHREADED);
  init_app_directories();
  detect_disk_workspace();

  if (!start_local_http_server()) {
    MessageBoxW(
        NULL,
        L"Não foi possível iniciar o motor local do Farolingo.",
        WINDOW_TITLE,
        MB_ICONERROR | MB_OK);
    CoUninitialize();
    if (hMutex) CloseHandle(hMutex);
    return 1;
  }

  /* 2. Registra a classe da janela nativa com ícone oficial do executável */
  HICON hIconBig = (HICON)LoadImageW(hInst, MAKEINTRESOURCEW(1), IMAGE_ICON, 64, 64, LR_DEFAULTCOLOR);
  HICON hIconSmall = (HICON)LoadImageW(hInst, MAKEINTRESOURCEW(1), IMAGE_ICON, 16, 16, LR_DEFAULTCOLOR);
  HBRUSH bgBrush = CreateSolidBrush(RGB(15, 23, 42));

  WNDCLASSEXW wc;
  ZeroMemory(&wc, sizeof(wc));
  wc.cbSize = sizeof(wc);
  wc.style = CS_HREDRAW | CS_VREDRAW;
  wc.lpfnWndProc = FarolingoWndProc;
  wc.hInstance = hInst;
  wc.hIcon = hIconBig ? hIconBig : LoadIcon(NULL, IDI_APPLICATION);
  wc.hIconSm = hIconSmall ? hIconSmall : wc.hIcon;
  wc.hCursor = LoadCursor(NULL, IDC_ARROW);
  wc.hbrBackground = bgBrush;
  wc.lpszClassName = WINDOW_CLASS_NAME;

  if (!RegisterClassExW(&wc)) {
    DeleteObject(bgBrush);
    CoUninitialize();
    if (hMutex) CloseHandle(hMutex);
    return 1;
  }

  /* 3. Calcula posição centralizada ou restaura posição anterior salva pelo usuário */
  int win_w = 1280;
  int win_h = 820;
  int screen_w = GetSystemMetrics(SM_CXSCREEN);
  int screen_h = GetSystemMetrics(SM_CYSCREEN);
  if (screen_w > 0 && win_w > screen_w - 60) win_w = screen_w - 60;
  if (screen_h > 0 && win_h > screen_h - 80) win_h = screen_h - 80;
  int win_x = (screen_w > win_w) ? (screen_w - win_w) / 2 : CW_USEDEFAULT;
  int win_y = (screen_h > win_h) ? (screen_h - win_h) / 2 : CW_USEDEFAULT;
  int start_maximized = 0;
  load_window_bounds(&win_x, &win_y, &win_w, &win_h, &start_maximized);

  g_hwnd = CreateWindowExW(
      0,
      WINDOW_CLASS_NAME,
      WINDOW_TITLE,
      WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN,
      win_x,
      win_y,
      win_w,
      win_h,
      NULL,
      NULL,
      hInst,
      NULL);

  if (!g_hwnd) {
    DeleteObject(bgBrush);
    CoUninitialize();
    if (hMutex) CloseHandle(hMutex);
    return 1;
  }

  enable_modern_dark_titlebar(g_hwnd);
  ShowWindow(g_hwnd, start_maximized ? SW_SHOWMAXIMIZED : (nCmdShow ? nCmdShow : SW_SHOWNORMAL));
  UpdateWindow(g_hwnd);

  if (!init_embedded_webview2(g_hwnd)) {
    ShowWindow(g_hwnd, SW_HIDE);
    launch_chromeless_app_fallback();
  }

  MSG msg;
  while (GetMessageW(&msg, NULL, 0, 0) > 0) {
    TranslateMessage(&msg);
    DispatchMessageW(&msg);
  }

  DeleteObject(bgBrush);
  WSACleanup();
  CoUninitialize();
  if (hMutex) CloseHandle(hMutex);
  return (int)msg.wParam;
}
