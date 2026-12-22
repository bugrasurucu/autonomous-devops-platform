#!/bin/sh
# Reads a tar of artifacts on stdin into /work (a tmpfs), then runs exactly one allow-listed tool.
# Exit code 10 = `tofu init` failed (message on stderr); 70 = could not read the artifacts; 64 = unknown tool;
# 71 = the image did not fit in the workdir; 72 = no image was received; 73 = trivy produced no report.
set -u
tool="${1:-}"
mkdir -p /work && cd /work || exit 70

# trivy-image: stdin is a `docker save` tar, not artifacts. Offline: the DB baked into this image, never updated here.
if [ "$tool" = "trivy-image" ]; then
  cat > /work/image.tar 2>/dev/null || { echo "image does not fit in the scan workdir" >&2; exit 71; }
  [ -s /work/image.tar ] || { echo "no image received" >&2; exit 72; }
  TMPDIR=/work trivy image --input /work/image.tar --cache-dir /opt/trivy --cache-backend memory --skip-db-update \
    --skip-java-db-update --offline-scan --scanners vuln --format json --quiet --no-progress \
    --output /tmp/trivy.json 2>/tmp/trivy.err || { head -c 2000 /tmp/trivy.err >&2; exit 73; }
  # compact summary (counts by severity, worst first) so a large report never crosses the runner's output cap
  exec python3 - /tmp/trivy.json /opt/trivy/db/metadata.json <<'PY'
import json, sys
report = json.load(open(sys.argv[1]))
try:
    db = json.load(open(sys.argv[2])).get("UpdatedAt")
except Exception:
    db = None
order = ["CRITICAL", "HIGH", "MEDIUM", "LOW", "UNKNOWN"]
counts = {s: 0 for s in order}
vulns = []
for r in report.get("Results") or []:
    for v in r.get("Vulnerabilities") or []:
        sev = v.get("Severity") if v.get("Severity") in counts else "UNKNOWN"
        counts[sev] += 1
        vulns.append({"id": v.get("VulnerabilityID"), "severity": sev, "package": v.get("PkgName"),
                      "installed": v.get("InstalledVersion"), "fixed": v.get("FixedVersion"), "target": r.get("Target")})
vulns.sort(key=lambda v: order.index(v["severity"]))
os_ = (report.get("Metadata") or {}).get("OS") or {}
print(json.dumps({"counts": counts, "total": len(vulns), "top": vulns[:15], "dbUpdatedAt": db,
                  "os": " ".join(x for x in [os_.get("Family"), os_.get("Name")] if x) or None}))
PY
fi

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
