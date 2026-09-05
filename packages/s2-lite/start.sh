#!/bin/sh
set -eu

# Never fall back to the upstream binary's in-memory mode in a deployment.
: "${S2LITE_BUCKET:?Set S2LITE_BUCKET to the stream database bucket}"
: "${AWS_ACCESS_KEY_ID:?Set the stream bucket access key}"
: "${AWS_SECRET_ACCESS_KEY:?Set the stream bucket secret key}"
: "${AWS_ENDPOINT_URL_S3:?Set the stream bucket S3 endpoint}"
: "${AWS_REGION:?Set the stream bucket region}"
: "${AWS_VIRTUAL_HOSTED_STYLE_REQUEST:?Set true for Railway virtual-hosted buckets or false for path-style buckets}"

S2_BASIN=${S2_BASIN:-yello-chats}
S2LITE_PATH=${S2LITE_PATH:-yello}
PORT=${PORT:-8080}
case "$S2_BASIN" in
  *[!a-z0-9-]*|-*|*-) echo 'S2_BASIN must contain lowercase letters, numbers, and interior hyphens' >&2; exit 1 ;;
esac
if [ "${#S2_BASIN}" -lt 8 ] || [ "${#S2_BASIN}" -gt 48 ]; then
  echo 'S2_BASIN must contain 8–48 characters' >&2
  exit 1
fi
case "$AWS_VIRTUAL_HOSTED_STYLE_REQUEST" in
  true|false) ;;
  *) echo 'AWS_VIRTUAL_HOSTED_STYLE_REQUEST must be true or false' >&2; exit 1 ;;
esac

# Rust object_store expects a bucket-qualified endpoint in virtual-hosted mode.
# Railway exposes a base endpoint, unlike that client's expectation.
if [ "$AWS_VIRTUAL_HOSTED_STYLE_REQUEST" = true ]; then
  scheme=${AWS_ENDPOINT_URL_S3%%://*}
  authority=${AWS_ENDPOINT_URL_S3#*://}
  authority=${authority%/}
  case "$scheme" in http|https) ;; *) echo 'The S3 endpoint must use HTTP or HTTPS' >&2; exit 1 ;; esac
  case "$authority" in
    ''|*/*|*@*|*\?*|*\#*) echo 'The S3 endpoint must be an origin without credentials, a path, or a query' >&2; exit 1 ;;
  esac
  case "$authority" in
    "$S2LITE_BUCKET".*) ;;
    *) authority="$S2LITE_BUCKET.$authority" ;;
  esac
  AWS_ENDPOINT_URL_S3="$scheme://$authority"
  export AWS_ENDPOINT_URL_S3
fi

# Validation above makes substitution safe. The init file is reapplied on every start.
/bin/busybox sed "s/\"name\": \"yello-chats\"/\"name\": \"$S2_BASIN\"/" /app/init-template.json > /tmp/s2-init.json
exec /app/s2 lite --bucket "$S2LITE_BUCKET" --path "$S2LITE_PATH" \
  --port "$PORT" --init-file /tmp/s2-init.json --no-cors
