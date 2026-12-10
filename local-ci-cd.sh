#!/bin/sh
# Local release builds are intentionally disabled. Authoritative validation,
# packaging, checksums, SBOM and publication run only on GitHub-hosted runners.
set -eu

cat >&2 <<'EOF'
Local EDMS release builds are not supported.

Use the GitHub-hosted workflows instead:
- CI / Security / Database compatibility / Browser E2E / Performance
- Windows Desktop (x64) for the candidate installer
- Release for the fully gated, signed publication

Open the repository Actions tab or the current modernization pull request for
artifacts and evidence. Do not use this script as a release-authority path.
EOF
exit 64
