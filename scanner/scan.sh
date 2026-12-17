#!/bin/sh
# Reads a tar of artifacts on stdin into /work (a tmpfs), then runs exactly one allow-listed tool.
# Exit code 10 = `tofu init` failed (message on stderr); 70 = could not read the artifacts; 64 = unknown tool.
set -u
tool="${1:-}"
mkdir -p /work && cd /work || exit 70
tar -x -f - -C /work 2>/dev/null || { echo "could not read artifacts" >&2; exit 70; }
# use the runner-filled provider mirror when one is mounted (read-only); otherwise providers come from the registry
if [ -f /mirror/tofurc ]; then export TF_CLI_CONFIG_FILE=/mirror/tofurc; else unset TF_CLI_CONFIG_FILE; fi

case "$tool" in
  validate)
    tofu init -backend=false -input=false -no-color >/tmp/init.out 2>&1 || { head -c 2000 /tmp/init.out >&2; exit 10; }
    exec tofu validate -json -no-color ;;
  checkov)
    exec checkov -d /work --quiet --compact -o json ;;
  hadolint)
    find /work -type f -iname 'Dockerfile*' -print0 | xargs -0 hadolint --format json ;;
  *)
    echo "unknown tool" >&2; exit 64 ;;
esac
