#!/bin/sh
set -eu
root=$(mktemp -d)
trap 'kill "$http_pid" 2>/dev/null || true; rm -rf "$root"' EXIT
mkdir -p "$root/plugin/scripts" "$root/plugin/.codex-plugin" "$root/plugin/runtime" "$root/stage" "$root/web/releases/1.2.3"
cp /fixture/runtime "$root/plugin/scripts/runtime"
printf '{\n"version": "1.2.3"\n}\n' > "$root/plugin/.codex-plugin/plugin.json"
printf '#!/bin/sh\nif [ "$1" = --version ]; then echo yello 1.2.3; else echo fixture-ok; fi\n' > "$root/stage/yello"
chmod +x "$root/stage/yello"
case $(uname -m) in aarch64) arch=arm64 ;; x86_64) arch=x64 ;; esac
artifact=yello-v1.2.3-linux-$arch-musl.tar.gz
tar -czf "$root/web/releases/1.2.3/$artifact" -C "$root/stage" yello
digest=$(sha256sum "$root/web/releases/1.2.3/$artifact" | awk '{print $1}')
printf '%s  %s\n' "$digest" "$artifact" > "$root/plugin/runtime/SHA256SUMS"
export YELLO_TEST_ARCHIVE="$root/web/releases/1.2.3/$artifact"
cat > "$root/http-handler" <<'HANDLER'
#!/bin/sh
while IFS= read -r header; do
  [ "$header" = "$(printf '\r')" ] && break
done
printf 'HTTP/1.1 200 OK\r\nContent-Length: %s\r\nConnection: close\r\n\r\n' "$(wc -c < "$YELLO_TEST_ARCHIVE")"
cat "$YELLO_TEST_ARCHIVE"
HANDLER
chmod +x "$root/http-handler"
nc -lk -p 8080 -e "$root/http-handler" &
http_pid=$!
export YELLO_DOWNLOAD_BASE_URL=http://127.0.0.1:8080
sleep 0.1
for mode in fresh reused legacy-reused dead; do
  export YELLO_PLUGIN_CACHE="$root/cache-$mode"
  lock="$YELLO_PLUGIN_CACHE/1.2.3-linux-$arch-musl-$digest.lock"
  mkdir -p "$YELLO_PLUGIN_CACHE"
  if [ "$mode" != fresh ]; then
    mkdir "$lock"
    case "$mode" in
      reused) printf 'v2:00000000-0000-0000-0000-000000000000:1\n' > "$lock/owner.$$.stale" ;;
      legacy-reused) touch -t 200001010000 "$lock/owner.$$.stale" ;;
      dead) touch "$lock/owner.999999999.stale" ;;
    esac
  fi
  runtime=$(/bin/sh "$root/plugin/scripts/runtime")
  [ "$("$runtime" check)" = fixture-ok ]
  [ ! -d "$lock" ]
  echo "$mode: pass"
done
export YELLO_PLUGIN_CACHE="$root/cache-fresh"
kill "$http_pid"
http_pid=""
runtime=$(/bin/sh "$root/plugin/scripts/runtime")
[ "$("$runtime" check)" = fixture-ok ]
echo 'offline-cache: pass'
