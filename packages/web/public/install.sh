#!/bin/sh

set -eu

VERSION="${YELLO_VERSION:-latest}"
DOWNLOAD_BASE="${YELLO_DOWNLOAD_BASE_URL:-https://downloads.yello.sh/cli}"
INSTALL_ROOT="${YELLO_HOME:-${XDG_DATA_HOME:-$HOME/.local/share}/yello}"
INSTALL_ROOT="${INSTALL_ROOT%/}"
BIN_DIR="${YELLO_INSTALL_DIR:-$HOME/.local/bin}"
QUIET=false
PRINT_VERSION=false
UNINSTALL=false
TMP_DIR=""
LOCK_DIR=""
LOCKED=false

step() {
  if [ "$QUIET" = false ]; then
    printf '==> %s\n' "$1"
  fi
}

warn() {
  printf 'WARNING: %s\n' "$1" >&2
}

usage() {
  cat <<'EOF'
Usage: install.sh [--version X.Y.Z] [--install-dir PATH] [--uninstall]

Options:
  --version X.Y.Z     Install an exact version instead of latest.
  --install-dir PATH  Put the visible yello command in PATH.
  --uninstall         Remove the direct installation, preserving user data.
  --non-interactive   Disable installer prompts (currently the default).
  --quiet             Suppress progress output.
  --print-version     Print only the installed version after success.
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --version)
      [ "$#" -ge 2 ] || { echo "--version requires a value." >&2; exit 1; }
      VERSION="$2"
      shift
      ;;
    --install-dir)
      [ "$#" -ge 2 ] || { echo "--install-dir requires a value." >&2; exit 1; }
      BIN_DIR="$2"
      shift
      ;;
    --uninstall) UNINSTALL=true ;;
    --non-interactive) : ;;
    --quiet) QUIET=true ;;
    --print-version) PRINT_VERSION=true ;;
    --help|-h) usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; exit 1 ;;
  esac
  shift
done

if [ -z "$INSTALL_ROOT" ] || [ "$INSTALL_ROOT" = / ] || [ "$INSTALL_ROOT" = "$HOME" ]; then
  echo "Refusing unsafe YELLO_HOME: $INSTALL_ROOT" >&2
  exit 1
fi
case "$INSTALL_ROOT" in
  */yello) ;;
  *)
    echo "Refusing unsafe YELLO_HOME: $INSTALL_ROOT" >&2
    exit 1
    ;;
esac

BIN_PATH="$BIN_DIR/yello"
RELEASES_DIR="$INSTALL_ROOT/releases"
CURRENT_LINK="$INSTALL_ROOT/current"
LOCK_DIR="$INSTALL_ROOT/install.lock.d"
EXISTING_COMMAND="$(command -v yello 2>/dev/null || true)"

cleanup() {
  if [ -n "$TMP_DIR" ] && [ -d "$TMP_DIR" ]; then
    rm -rf "$TMP_DIR"
  fi
  if [ "$LOCKED" = true ] && [ -d "$LOCK_DIR" ]; then
    rm -f "$LOCK_DIR/pid"
    rmdir "$LOCK_DIR" 2>/dev/null || true
  fi
}
trap cleanup EXIT HUP INT TERM

pick_profile() {
  case "${SHELL:-}" in
    */zsh) printf '%s\n' "$HOME/.zprofile" ;;
    */bash)
      if [ -f "$HOME/.bash_profile" ]; then printf '%s\n' "$HOME/.bash_profile"; else printf '%s\n' "$HOME/.profile"; fi
      ;;
    *) printf '%s\n' "$HOME/.profile" ;;
  esac
}

remove_path_block() {
  profile="$(pick_profile)"
  [ -f "$profile" ] || return 0
  temp_profile="$profile.yello.$$"
  awk '
    $0 == "# >>> Yello installer >>>" { skip = 1; next }
    $0 == "# <<< Yello installer <<<" { skip = 0; next }
    !skip { print }
  ' "$profile" > "$temp_profile"
  mv "$temp_profile" "$profile"
}

managed_bin_link() {
  [ -L "$BIN_PATH" ] || return 1
  case "$(readlink "$BIN_PATH")" in
    "$CURRENT_LINK"/*) return 0 ;;
    *) return 1 ;;
  esac
}

if [ "$UNINSTALL" = true ]; then
  if managed_bin_link; then rm -f "$BIN_PATH"; fi
  if [ -d "$INSTALL_ROOT" ]; then rm -rf "$INSTALL_ROOT"; fi
  remove_path_block
  step "Removed the direct Yello installation. User credentials and chat state were preserved."
  exit 0
fi

valid_version() {
  candidate="$1"
  case "$candidate" in
    *[!0-9.]*|.*|*..*|*.) return 1 ;;
  esac
  old_ifs=$IFS
  IFS=.
  set -- $candidate
  IFS=$old_ifs
  [ "$#" -eq 3 ]
}

if [ "$VERSION" != latest ] && ! valid_version "$VERSION"; then
  echo "Invalid Yello version: $VERSION (expected X.Y.Z or latest)." >&2
  exit 1
fi

download() {
  url="$1"
  output="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --connect-timeout 10 --max-time 300 "$url" -o "$output"
  elif command -v wget >/dev/null 2>&1; then
    wget -q -T 300 -O "$output" "$url"
  else
    echo "curl or wget is required to install Yello." >&2
    exit 1
  fi
}

download_stdout() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --connect-timeout 10 --max-time 30 "$1"
  elif command -v wget >/dev/null 2>&1; then
    wget -q -T 30 -O - "$1"
  else
    echo "curl or wget is required to install Yello." >&2
    exit 1
  fi
}

if [ "$VERSION" = latest ]; then
  VERSION="$(download_stdout "$DOWNLOAD_BASE/latest" | tr -d '\r\n')"
  valid_version "$VERSION" || { echo "The Yello release service returned an invalid version." >&2; exit 1; }
fi

os_name="$(uname -s)"
machine="$(uname -m)"
case "$os_name" in
  Darwin)
    os="darwin"
    if [ "$(sysctl -n hw.optional.arm64 2>/dev/null || printf 0)" = 1 ]; then machine="arm64"; fi
    ;;
  Linux) os="linux" ;;
  *) echo "install.sh supports macOS and Linux. Use install.ps1 on Windows." >&2; exit 1 ;;
esac

case "$machine" in
  x86_64|amd64) arch="x64" ;;
  arm64|aarch64) arch="arm64" ;;
  *) echo "Unsupported CPU architecture: $machine (Yello supports x64 and arm64)." >&2; exit 1 ;;
esac

if [ "$os" = linux ]; then
  libc="glibc"
  if (ldd --version 2>&1 || true) | grep -qi musl; then
    libc="musl"
  elif find /lib -maxdepth 2 -name 'ld-musl-*.so.1' -print -quit 2>/dev/null | grep -q .; then
    libc="musl"
  fi
  target="$os-$arch-$libc"
else
  target="$os-$arch"
fi

artifact="yello-v$VERSION-$target.tar.gz"
release_url="$DOWNLOAD_BASE/releases/$VERSION"
TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/yello-install.XXXXXX")"
archive_path="$TMP_DIR/$artifact"
checksums_path="$TMP_DIR/SHA256SUMS"

if [ -n "$EXISTING_COMMAND" ] && [ "$EXISTING_COMMAND" != "$BIN_PATH" ]; then
  warn "An existing Yello command was found at $EXISTING_COMMAND. The direct installer will take precedence after PATH reloads."
  case "$EXISTING_COMMAND" in
    *node_modules*|*/.bun/*) warn "Remove the older package with: bun remove -g @yellobook/cli" ;;
  esac
fi
step "Downloading Yello $VERSION for $target"
download "$release_url/SHA256SUMS" "$checksums_path"
download "$release_url/$artifact" "$archive_path"

expected="$(awk -v name="$artifact" '$2 == name { print $1; exit }' "$checksums_path")"
case "$expected" in
  ""|*[!0-9a-fA-F]*) echo "No valid checksum was published for $artifact." >&2; exit 1 ;;
esac
if command -v sha256sum >/dev/null 2>&1; then
  actual="$(sha256sum "$archive_path" | awk '{ print $1 }')"
else
  actual="$(shasum -a 256 "$archive_path" | awk '{ print $1 }')"
fi
[ "$actual" = "$expected" ] || { echo "Checksum verification failed for $artifact." >&2; exit 1; }

stage="$TMP_DIR/stage"
mkdir -p "$stage"
tar -xzf "$archive_path" -C "$stage"
chmod 755 "$stage/yello"
if ! version_output="$("$stage/yello" --version 2>&1)"; then
  echo "The downloaded Yello binary could not run:" >&2
  printf '%s\n' "$version_output" >&2
  case "$target" in
    *-musl) echo "On Alpine Linux, install the C++ runtime with: apk add libstdc++" >&2 ;;
  esac
  exit 1
fi
reported_version="$(printf '%s\n' "$version_output" | awk '{ print $NF }' | sed 's/^v//')"
[ "$reported_version" = "$VERSION" ] || { echo "Downloaded binary reported version $reported_version, expected $VERSION." >&2; exit 1; }

if [ -e "$BIN_PATH" ] || [ -L "$BIN_PATH" ]; then
  managed_bin_link || { echo "Refusing to replace unmanaged file at $BIN_PATH." >&2; exit 1; }
fi

mkdir -p "$RELEASES_DIR"
attempt=0
until mkdir "$LOCK_DIR" 2>/dev/null; do
  if [ -f "$LOCK_DIR/pid" ]; then
    lock_pid="$(sed -n '1p' "$LOCK_DIR/pid" 2>/dev/null || true)"
    case "$lock_pid" in
      ''|*[!0-9]*) ;;
      *)
        if ! kill -0 "$lock_pid" 2>/dev/null; then
          warn "Removing a stale Yello installer lock."
          rm -f "$LOCK_DIR/pid"
          rmdir "$LOCK_DIR" 2>/dev/null || true
          continue
        fi
        ;;
    esac
  fi
  attempt=$((attempt + 1))
  [ "$attempt" -lt 60 ] || { echo "Timed out waiting for another Yello installation." >&2; exit 1; }
  sleep 1
done
LOCKED=true
printf '%s\n' "$$" > "$LOCK_DIR/pid"

release_dir="$RELEASES_DIR/$VERSION-$target"
release_stage="$RELEASES_DIR/.staging-$VERSION-$target-$$"
rm -rf "$release_stage"
mkdir -p "$release_stage"
cp "$stage/yello" "$release_stage/yello"
cp "$stage/LICENSE" "$release_stage/LICENSE"
if [ -d "$stage/privacy" ]; then cp -R "$stage/privacy" "$release_stage/privacy"; fi
if [ -d "$stage/notifications" ]; then cp -R "$stage/notifications" "$release_stage/notifications"; fi
chmod 755 "$release_stage/yello"
if [ -e "$release_dir" ]; then rm -rf "$release_dir"; fi
mv "$release_stage" "$release_dir"

current_stage="$INSTALL_ROOT/.current.$$"
rm -f "$current_stage"
ln -s "$release_dir" "$current_stage"
# Replace the link itself, not a file inside the release directory it points to.
if [ "$os" = darwin ]; then
  mv -fh "$current_stage" "$CURRENT_LINK"
else
  mv -fT "$current_stage" "$CURRENT_LINK"
fi

mkdir -p "$BIN_DIR"
bin_stage="$BIN_DIR/.yello.$$"
rm -f "$bin_stage"
ln -s "$CURRENT_LINK/yello" "$bin_stage"
mv -f "$bin_stage" "$BIN_PATH"
active_version="$("$BIN_PATH" --version | awk '{ print $NF }' | sed 's/^v//')"
[ "$active_version" = "$VERSION" ] || { echo "Active Yello binary reported version $active_version, expected $VERSION." >&2; exit 1; }

case ":$PATH:" in
  *":$BIN_DIR:"*) path_configured=true ;;
  *) path_configured=false ;;
esac
if [ "$path_configured" = false ]; then
  profile="$(pick_profile)"
  if ! { [ -f "$profile" ] && grep -F "# >>> Yello installer >>>" "$profile" >/dev/null 2>&1; }; then
    {
      printf '\n# >>> Yello installer >>>\n'
      printf 'export PATH="%s:$PATH"\n' "$BIN_DIR"
      printf '# <<< Yello installer <<<\n'
    } >> "$profile"
  fi
fi

rm -f "$LOCK_DIR/pid"
rmdir "$LOCK_DIR"
LOCKED=false

if [ "$PRINT_VERSION" = true ]; then
  printf '%s\n' "$VERSION"
else
  step "Yello $VERSION installed successfully."
  if [ "$path_configured" = false ]; then step "Current terminal: export PATH=\"$BIN_DIR:\$PATH\""; fi
fi
