package engine

import (
	"fmt"
	"net/http"
	"path"
	"strings"
)

// IsWindowsPathPrefix reports whether prefix uses Windows drive or UNC path
// syntax (e.g. "Z:\", "Z:", "Z:/media", or "\\nas\timelapses").
func IsWindowsPathPrefix(prefix string) bool {
	p := strings.TrimSpace(prefix)
	if p == "" {
		return false
	}
	if strings.Contains(p, `\`) {
		return true
	}
	if len(p) >= 2 && p[1] == ':' {
		c := p[0]
		if (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') {
			return true
		}
	}
	return false
}

// NormalizeOpenPrefix normalizes a configured OPEN_PATH_PREFIX to use the
// appropriate OS path separator and always end with a trailing separator.
func NormalizeOpenPrefix(prefix string) string {
	p := strings.TrimSpace(prefix)
	if p == "" {
		return ""
	}
	if IsWindowsPathPrefix(p) {
		p = strings.ReplaceAll(p, "/", `\`)
		if !strings.HasSuffix(p, `\`) {
			p += `\`
		}
		return p
	}
	if !strings.HasSuffix(p, "/") {
		p += "/"
	}
	return p
}

// FormatSystemPath derives a client-facing OS path for a job output file by
// combining a configured prefix (Windows drive/UNC or POSIX path) with the
// job's relative directory under fsroot and output filename.
func FormatSystemPath(prefix, relDir, filename string) string {
	normPrefix := NormalizeOpenPrefix(prefix)
	if normPrefix == "" || strings.TrimSpace(filename) == "" {
		return ""
	}

	// Clean the relative directory using POSIX slashes.
	cleanDir := strings.ReplaceAll(strings.TrimSpace(relDir), `\`, "/")
	cleanDir = strings.TrimLeft(cleanDir, "/")
	if cleanDir != "" {
		cleanDir = path.Clean(cleanDir)
		if cleanDir == "." || cleanDir == "/" {
			cleanDir = ""
		}
	}

	cleanFile := strings.TrimLeft(strings.ReplaceAll(strings.TrimSpace(filename), `\`, "/"), "/")
	rel := cleanFile
	if cleanDir != "" {
		rel = cleanDir + "/" + cleanFile
	}

	if IsWindowsPathPrefix(normPrefix) {
		return normPrefix + strings.ReplaceAll(rel, "/", `\`)
	}
	return normPrefix + rel
}

// escapeJSStringASCII returns s escaped for embedding inside a double-quoted
// Windows JScript string literal using pure 7-bit ASCII (\uXXXX for non-ASCII)
// so wscript.exe parses it identically regardless of Windows ANSI code page.
func escapeJSStringASCII(s string) string {
	var b strings.Builder
	for _, r := range s {
		switch {
		case r == '\\':
			b.WriteString(`\\`)
		case r == '"':
			b.WriteString(`\"`)
		case r == '\r':
			b.WriteString(`\r`)
		case r == '\n':
			b.WriteString(`\n`)
		case r >= 0x20 && r <= 0x7e:
			b.WriteRune(r)
		case r <= 0xffff:
			fmt.Fprintf(&b, `\u%04x`, r)
		default:
			// Encode supplementary planes as UTF-16 surrogate pair.
			r -= 0x10000
			hi := 0xd800 + (r >> 10)
			lo := 0xdc00 + (r & 0x3ff)
			fmt.Fprintf(&b, `\u%04x\u%04x`, hi, lo)
		}
	}
	return b.String()
}

// WindowsOpenerScript generates a self-contained, no-admin Windows .cmd
// installer that registers the tqopen:// URI scheme for the current user and
// installs a silent WScript handler restricted to existing .mp4 files (and
// locked to prefix when prefix is a Windows path).
func WindowsOpenerScript(prefix string) string {
	allowedPrefix := ""
	if IsWindowsPathPrefix(prefix) {
		allowedPrefix = NormalizeOpenPrefix(prefix)
	}
	jsEscapedPrefix := escapeJSStringASCII(allowedPrefix)

	var b strings.Builder
	lines := []string{
		`@echo off`,
		`setlocal`,
		`echo ==========================================================`,
		`echo   Timelapse Queue - Windows Video Opener Setup (tqopen://)`,
		`echo ==========================================================`,
		`echo.`,
		`set "INSTALL_DIR=%LOCALAPPDATA%\TimelapseQueue"`,
		`set "HANDLER=%INSTALL_DIR%\open-video.js"`,
		`set "SELF=%~f0"`,
		``,
		`if not exist "%INSTALL_DIR%" mkdir "%INSTALL_DIR%"`,
		``,
		`powershell -NoProfile -Command "$m = '::---' + 'OPEN_VIDEO_JS---'; $raw = Get-Content -Raw -LiteralPath $env:SELF; $parts = $raw -split [regex]::Escape($m), 2; if ($parts.Length -lt 2) { throw 'Handler payload missing' }; [IO.File]::WriteAllText($env:HANDLER, $parts[1].TrimStart(), [Text.UTF8Encoding]::new($false))"`,
		`if errorlevel 1 (`,
		`  echo Failed to write handler script to "%HANDLER%".`,
		`  pause`,
		`  exit /b 1`,
		`)`,
		``,
		`reg add "HKCU\Software\Classes\tqopen" /ve /d "URL:Timelapse Queue Video Opener" /f >nul`,
		`reg add "HKCU\Software\Classes\tqopen" /v "URL Protocol" /d "" /f >nul`,
		`reg add "HKCU\Software\Classes\tqopen\shell\open" /v "FriendlyAppName" /d "Timelapse Queue Video Opener" /f >nul`,
		`reg add "HKCU\Software\Classes\tqopen\shell\open\command" /ve /d "\"%SystemRoot%\System32\wscript.exe\" //E:JScript //Nologo \"%HANDLER%\" \"%%1\"" /f >nul`,
		`if errorlevel 1 (`,
		`  echo Failed to register tqopen:// protocol in HKCU registry.`,
		`  pause`,
		`  exit /b 1`,
		`)`,
		``,
		`echo Installed handler: %HANDLER%`,
		`echo Registered protocol: tqopen:// (current user only, no admin required)`,
	}
	if allowedPrefix != "" {
		lines = append(lines, `echo Allowed folder prefix: `+allowedPrefix)
	}
	lines = append(lines,
		`echo.`,
		`echo All set! You can close this window, return to Timelapse Queue,`,
		`echo and click "Open Video Now" (check "Always allow" in Chrome once).`,
		`echo.`,
		`pause`,
		`exit /b 0`,
		``,
		`::---OPEN_VIDEO_JS---`,
		`// Timelapse Queue local video opener (tqopen://)`,
		`// Launches existing .mp4 files with Windows' default media player via ShellExecute.`,
		`var allowedPrefix = "`+jsEscapedPrefix+`";`,
		`function showError(msg) {`,
		`  WScript.Echo("Timelapse Queue Opener\n\n" + msg);`,
		`}`,
		`try {`,
		`  if (WScript.Arguments.Length < 1) { WScript.Quit(0); }`,
		`  var raw = WScript.Arguments(0);`,
		`  var idx = raw.indexOf("path=");`,
		`  var encoded = idx >= 0 ? raw.substring(idx + 5) : raw.replace(/^tqopen:\/\/\/?/i, "");`,
		`  var amp = encoded.indexOf("&");`,
		`  if (amp >= 0) { encoded = encoded.substring(0, amp); }`,
		`  encoded = encoded.replace(/\/+$/, "");`,
		`  var target = decodeURIComponent(encoded).replace(/\//g, "\\");`,
		`  if (/(^|\\)\.\.(\\|$)/.test(target)) {`,
		`    showError("Blocked invalid path:\n" + target);`,
		`    WScript.Quit(1);`,
		`  }`,
		`  if (!/\.mp4$/i.test(target)) {`,
		`    showError("Only .mp4 video files can be opened:\n" + target);`,
		`    WScript.Quit(1);`,
		`  }`,
		`  if (allowedPrefix && target.toLowerCase().indexOf(allowedPrefix.toLowerCase()) !== 0) {`,
		`    showError("Blocked file outside configured folder (" + allowedPrefix + "):\n" + target);`,
		`    WScript.Quit(1);`,
		`  }`,
		`  var fso = new ActiveXObject("Scripting.FileSystemObject");`,
		`  if (!fso.FileExists(target)) {`,
		`    showError("Could not find video file:\n" + target + "\n\nMake sure your network drive is connected.");`,
		`    WScript.Quit(1);`,
		`  }`,
		`  var shell = new ActiveXObject("Shell.Application");`,
		`  shell.ShellExecute(target, "", "", "open", 1);`,
		`} catch (err) {`,
		`  showError("Unable to open video:\n" + err.message);`,
		`  WScript.Quit(1);`,
		`}`,
	)
	for _, line := range lines {
		b.WriteString(line)
		b.WriteString("\r\n")
	}
	return b.String()
}

// LinuxOpenerScript generates a self-contained, no-sudo Linux shell installer
// that registers tqopen:// via XDG desktop entry and validates existing .mp4
// files before invoking xdg-open.
func LinuxOpenerScript(prefix string) string {
	allowedPrefix := ""
	if prefix != "" && !IsWindowsPathPrefix(prefix) {
		allowedPrefix = NormalizeOpenPrefix(prefix)
	}
	// Escape single quotes for safe embedding inside single-quoted bash assignment.
	bashEscapedPrefix := strings.ReplaceAll(allowedPrefix, `'`, `'\''`)

	return fmt.Sprintf(`#!/usr/bin/env bash
set -euo pipefail

echo "=========================================================="
echo "  Timelapse Queue - Linux Video Opener Setup (tqopen://)"
echo "=========================================================="
echo ""

BIN_DIR="$HOME/.local/bin"
APP_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
HANDLER="$BIN_DIR/tqopen-handler.sh"
DESKTOP="$APP_DIR/tqopen.desktop"
LOG_FILE="${XDG_CACHE_HOME:-$HOME/.cache}/timelapse-queue-opener.log"

mkdir -p "$BIN_DIR" "$APP_DIR"

HANDLER_TMP="$(mktemp "$BIN_DIR/.tqopen-handler.sh.XXXXXX")"
cat > "$HANDLER_TMP" <<'TQ_HANDLER_EOF'
#!/usr/bin/env bash
set -euo pipefail

ALLOWED_PREFIX='%s'
LOG_DIR="${XDG_CACHE_HOME:-$HOME/.cache}"
mkdir -p "$LOG_DIR" 2>/dev/null || true
LOG_FILE="$LOG_DIR/timelapse-queue-opener.log"

log_msg() {
  printf '[%%s] %%s\n' "$(date -Iseconds 2>/dev/null || date)" "$1" >>"$LOG_FILE" 2>/dev/null || true
}

notify_err() {
  log_msg "ERROR: $1"
  echo "$1" >&2
  if command -v notify-send >/dev/null 2>&1; then
    notify-send "Timelapse Queue" "$1" 2>/dev/null || true
  fi
}

RAW="${1:-}"
if [ -z "$RAW" ]; then
  log_msg "Invoked with empty argument"
  exit 0
fi
log_msg "Invoked with RAW=$RAW"

# Extract path= query parameter or strip tqopen:// prefix.
if [[ "$RAW" == *"path="* ]]; then
  ENCODED="${RAW#*path=}"
  ENCODED="${ENCODED%%&*}"
else
  ENCODED="${RAW#tqopen://}"
  ENCODED="${ENCODED#/}"
fi
ENCODED="${ENCODED%%/}"

if command -v python3 >/dev/null 2>&1; then
  TARGET="$(python3 -c 'import sys, urllib.parse; print(urllib.parse.unquote(sys.argv[1]))' "$ENCODED")"
else
  printf -v TARGET '%%b' "${ENCODED//%%/\\x}"
fi

# Reject path traversal segments.
if [[ "$TARGET" == *"/../"* || "$TARGET" == "../"* || "$TARGET" == *"/.." || "$TARGET" == ".." ]]; then
  notify_err "Blocked invalid path: $TARGET"
  exit 1
fi

# Only allow .mp4 video files.
if [[ "${TARGET,,}" != *.mp4 ]]; then
  notify_err "Only .mp4 video files can be opened: $TARGET"
  exit 1
fi

# Enforce configured folder prefix when set.
if [ -n "$ALLOWED_PREFIX" ] && [[ "$TARGET" != "$ALLOWED_PREFIX"* ]]; then
  notify_err "Blocked file outside configured folder ($ALLOWED_PREFIX): $TARGET"
  exit 1
fi

if [ ! -f "$TARGET" ]; then
  notify_err "Could not find video file: $TARGET"
  exit 1
fi

# Wayland browsers (e.g. Chromium with --ozone-platform=wayland) often omit DISPLAY
# when invoking URL handlers, causing players like VLC 3.x Qt GUI to fall back to CLI.
if [ -z "${DISPLAY:-}" ] || [ -z "${WAYLAND_DISPLAY:-}" ]; then
  if command -v systemctl >/dev/null 2>&1; then
    while IFS='=' read -r k v; do
      case "$k" in
        DISPLAY) [ -z "${DISPLAY:-}" ] && [ -n "$v" ] && export DISPLAY="$v" ;;
        WAYLAND_DISPLAY) [ -z "${WAYLAND_DISPLAY:-}" ] && [ -n "$v" ] && export WAYLAND_DISPLAY="$v" ;;
        XAUTHORITY) [ -z "${XAUTHORITY:-}" ] && [ -n "$v" ] && export XAUTHORITY="$v" ;;
      esac
    done < <(systemctl --user show-environment 2>/dev/null || true)
  fi
fi
if [ -z "${DISPLAY:-}" ]; then
  for sock in /tmp/.X11-unix/X*; do
    if [ -S "$sock" ]; then
      export DISPLAY=":${sock##*/X}"
      break
    fi
  done
fi

log_msg "Opening TARGET=$TARGET (DISPLAY=${DISPLAY:-} WAYLAND_DISPLAY=${WAYLAND_DISPLAY:-})"
if command -v gio >/dev/null 2>&1 && gio open "$TARGET" >>"$LOG_FILE" 2>&1; then
  exit 0
fi
if command -v setsid >/dev/null 2>&1; then
  setsid -f xdg-open "$TARGET" </dev/null >>"$LOG_FILE" 2>&1
else
  nohup xdg-open "$TARGET" </dev/null >>"$LOG_FILE" 2>&1 &
fi
TQ_HANDLER_EOF

chmod 755 "$HANDLER_TMP"
mv -f "$HANDLER_TMP" "$HANDLER"

DESKTOP_TMP="$(mktemp "$APP_DIR/.tqopen.desktop.XXXXXX")"
cat > "$DESKTOP_TMP" <<EOF
[Desktop Entry]
Name=Timelapse Queue Video Opener
Comment=Open finished timelapse videos in the default media player
Exec=$HANDLER %%u
Type=Application
Terminal=false
NoDisplay=true
StartupNotify=false
MimeType=x-scheme-handler/tqopen;
EOF

chmod 644 "$DESKTOP_TMP"
mv -f "$DESKTOP_TMP" "$DESKTOP"

if command -v xdg-mime >/dev/null 2>&1; then
  xdg-mime default tqopen.desktop x-scheme-handler/tqopen
fi
if command -v gio >/dev/null 2>&1; then
  gio mime x-scheme-handler/tqopen tqopen.desktop >/dev/null 2>&1 || true
fi
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$APP_DIR" >/dev/null 2>&1 || true
fi

echo "Installed handler: $HANDLER"
echo "Installed desktop entry: $DESKTOP"
echo "Registered protocol: tqopen:// (current user only, no sudo required)"
if command -v xdg-mime >/dev/null 2>&1; then
  echo "Verified handler: $(xdg-mime query default x-scheme-handler/tqopen 2>/dev/null || echo 'unknown')"
fi
if [ -n '%s' ]; then
  echo "Allowed folder prefix: %s"
fi
echo "Diagnostics log: $LOG_FILE"
echo ""
echo "All set! Return to Timelapse Queue and click \"Open Video Now\""
echo "(check \"Always allow\" in your browser prompt once)."
`, bashEscapedPrefix, bashEscapedPrefix, bashEscapedPrefix)
}

// MacOpenerScript generates a self-contained, no-sudo macOS shell installer
// that creates a background-only .app bundle via built-in osacompile, declares
// the tqopen:// URL scheme in Info.plist, ad-hoc signs it, and registers it
// with Launch Services.
func MacOpenerScript(prefix string) string {
	allowedPrefix := ""
	if prefix != "" && !IsWindowsPathPrefix(prefix) {
		allowedPrefix = NormalizeOpenPrefix(prefix)
	}
	bashEscapedPrefix := strings.ReplaceAll(allowedPrefix, `'`, `'\''`)

	return fmt.Sprintf(`#!/usr/bin/env bash
set -euo pipefail

echo "=========================================================="
echo "  Timelapse Queue - Mac Video Opener Setup (tqopen://)"
echo "=========================================================="
echo ""

BIN_DIR="$HOME/.local/bin"
APP_DIR="$HOME/Applications"
HANDLER="$BIN_DIR/tqopen-mac-handler.sh"
APP_PATH="$APP_DIR/Timelapse Queue Video Opener.app"

mkdir -p "$BIN_DIR" "$APP_DIR"

cat > "$HANDLER" <<'TQ_MAC_HANDLER_EOF'
#!/usr/bin/env bash
set -euo pipefail

ALLOWED_PREFIX='%s'
RAW="${1:-}"
if [ -z "$RAW" ]; then
  exit 0
fi

if [[ "$RAW" == *"path="* ]]; then
  ENCODED="${RAW#*path=}"
  ENCODED="${ENCODED%%&*}"
else
  ENCODED="${RAW#tqopen://}"
  ENCODED="${ENCODED#/}"
fi
ENCODED="${ENCODED%%/}"

if command -v python3 >/dev/null 2>&1; then
  TARGET="$(python3 -c 'import sys, urllib.parse; print(urllib.parse.unquote(sys.argv[1]))' "$ENCODED")"
else
  printf -v TARGET '%%b' "${ENCODED//%%/\\x}"
fi

show_alert() {
  osascript -e "display alert \"Timelapse Queue\" message \"$1\" as warning" >/dev/null 2>&1 || true
}

if [[ "$TARGET" == *"/../"* || "$TARGET" == "../"* || "$TARGET" == *"/.." || "$TARGET" == ".." ]]; then
  show_alert "Blocked invalid path."
  exit 1
fi

LOWER="$(printf '%%s' "$TARGET" | tr '[:upper:]' '[:lower:]')"
if [[ "$LOWER" != *.mp4 ]]; then
  show_alert "Only .mp4 video files can be opened."
  exit 1
fi

if [ -n "$ALLOWED_PREFIX" ] && [[ "$TARGET" != "$ALLOWED_PREFIX"* ]]; then
  show_alert "Blocked file outside configured folder ($ALLOWED_PREFIX)."
  exit 1
fi

if [ ! -f "$TARGET" ]; then
  show_alert "Could not find video file: $TARGET. Make sure your network drive is connected."
  exit 1
fi

open "$TARGET"
TQ_MAC_HANDLER_EOF

chmod +x "$HANDLER"

rm -rf "$APP_PATH"
osacompile -o "$APP_PATH" <<EOF
on open location this_URL
  do shell script (quoted form of "$HANDLER") & " " & (quoted form of this_URL)
end open location
EOF

PLIST="$APP_PATH/Contents/Info.plist"
plutil -replace CFBundleIdentifier -string "com.timelapsequeue.videoopener" "$PLIST"
plutil -replace LSUIElement -bool true "$PLIST"
plutil -replace CFBundleURLTypes -json '[{"CFBundleURLName":"Timelapse Queue Video Opener","CFBundleURLSchemes":["tqopen"]}]' "$PLIST"

codesign --force --sign - --timestamp=none "$APP_PATH" >/dev/null 2>&1 || true

LSREG="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
if [ ! -x "$LSREG" ]; then
  LSREG="/System/Library/Frameworks/CoreServices.framework/Versions/Current/Frameworks/LaunchServices.framework/Support/lsregister"
fi
if [ -x "$LSREG" ]; then
  "$LSREG" -f "$APP_PATH"
fi

echo "Installed app: $APP_PATH"
echo "Registered protocol: tqopen:// (current user only, no admin required)"
if [ -n '%s' ]; then
  echo "Allowed folder prefix: %s"
fi
echo ""
echo "All set! Return to Timelapse Queue and click \"Open Video Now\""
echo "(check \"Always allow\" in your browser prompt once)."
`, bashEscapedPrefix, bashEscapedPrefix, bashEscapedPrefix)
}

// OpenerHandler serves dynamically generated Windows, Mac, and Linux 1-click
// tqopen:// protocol installers pre-configured with OpenPathPrefix.
type OpenerHandler struct {
	OpenPathPrefix string
}

func (h *OpenerHandler) ServeWindows(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", `attachment; filename="Install-Timelapse-Opener.cmd"`)
	w.Header().Set("Cache-Control", "no-store")
	w.Write([]byte(WindowsOpenerScript(h.OpenPathPrefix)))
}

func (h *OpenerHandler) ServeMac(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/x-shellscript; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="install-timelapse-opener-mac.sh"`)
	w.Header().Set("Cache-Control", "no-store")
	w.Write([]byte(MacOpenerScript(h.OpenPathPrefix)))
}

func (h *OpenerHandler) ServeLinux(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/x-shellscript; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="install-timelapse-opener.sh"`)
	w.Header().Set("Cache-Control", "no-store")
	w.Write([]byte(LinuxOpenerScript(h.OpenPathPrefix)))
}
