#!/usr/bin/env bash
set -euo pipefail

case "${AUTUMN_PROD_SECRET_KEY:-}" in
  am_sk_live_?*) ;;
  *)
    echo 'Configure AUTUMN_PROD_SECRET_KEY with an Autumn live secret key in the yello / production GitHub environment.' >&2
    exit 1
    ;;
esac

cd "$(dirname "$0")/../../packages/server"

# Generate decisions from the catalog so newly added plans get the same policy.
# Create versions instead of changing existing subscribers' pricing in place.
plan_intents="$(bun -e '
  import config from "./src/autumn.config.ts";
  console.log(JSON.stringify(Object.fromEntries(config.plans.map(plan => [plan.id, "create_version"]))));
')"
migration_drafts="$(bun -e '
  import config from "./src/autumn.config.ts";
  console.log(JSON.stringify(Object.fromEntries(config.plans.map(plan => [plan.id, false]))));
')"

# Use the lockfile-installed CLI, never download a different version during release.
exec bun ./node_modules/atmn/dist/cli.js push --prod --headless --yes \
  --config src/autumn.config.ts \
  --plan-intents "$plan_intents" \
  --migration-drafts "$migration_drafts"
