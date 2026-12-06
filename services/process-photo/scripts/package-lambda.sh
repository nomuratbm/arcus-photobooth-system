#!/usr/bin/env bash
set -euo pipefail

# Package Lambda for AWS Linux Runtime
# Usage: ./package-lambda.sh [arm64|x64]
# Default architecture is arm64 (Graviton2 - better price/performance)

ARCH="${1:-arm64}"
if (($#)); then shift; fi
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec bash "$SCRIPT_DIR/../../../infra/scripts/build-artifacts.sh" \
  --arch "$ARCH" --service process-photo "$@"
