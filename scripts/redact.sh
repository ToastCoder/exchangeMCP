#!/usr/bin/env sh
# Filter for CI logs. On a public repository, workflow logs are public too, and
# wrangler prints resource IDs, hostnames and emails. Mask them.
#   some-command 2>&1 | sh scripts/redact.sh
exec sed -E \
  -e 's/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/<redacted-id>/g' \
  -e 's/[0-9a-f]{32}/<redacted-id>/g' \
  -e 's#[A-Za-z0-9.-]+\.workers\.dev#<redacted-host>#g' \
  -e 's/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/<redacted-email>/g'
