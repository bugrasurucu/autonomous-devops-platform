#!/bin/sh
# Provisioning job for a real AWS account. Usage: cloud <plan|apply|discard>
#  plan     reads .tf files (a tar on stdin), plans against the state in the customer's bucket and keeps the files and the
#           saved plan in /state. It takes no lock and writes nothing to the account; its credentials are read-only.
#  apply    applies the plan saved in /state, only if its SHA-256 is $PLAN_DIGEST, then forgets it.
#  discard  forgets it.
# Environment: STATE_BUCKET, STATE_KEY, STATE_REGION, short-lived AWS_* credentials, PLAN_DIGEST for apply.
# Exit codes: 10 init, 11 plan, 12 apply, 21 no such saved plan, 22 the running image is unknown, 64, 70.
set -u
action="${1:-}"
SAVED=/state/saved
mkdir -p /work && cd /work || exit 70
tail_err() { grep -A6 -m3 'Error' "$1" >/tmp/err || tail -n 20 "$1" >/tmp/err; head -c 4000 /tmp/err >&2; }

if [ -f /mirror/tofurc ]; then export TF_CLI_CONFIG_FILE=/mirror/tofurc; else unset TF_CLI_CONFIG_FILE; fi
unset TF_LOG

init() {
  set -- -backend-config="bucket=$STATE_BUCKET" -backend-config="key=$STATE_KEY" -backend-config="region=$STATE_REGION"
  # only tests against a local AWS API set an endpoint; it has no per-bucket host names
  [ -n "${AWS_ENDPOINT_URL:-}" ] && set -- "$@" -backend-config="use_path_style=true"
  tofu init -input=false -no-color "$@" >/tmp/init.out 2>&1 || { tail_err /tmp/init.out; exit 10; }
}

case "$action" in
  plan)
    rm -rf "$SAVED"
    tar -x -f - -C /work 2>/dev/null || { echo "could not read artifacts" >&2; exit 70; }
    init
    # keep the image the generated workflow deployed last; the default tag would roll the service back
    tag="$(tofu output -no-color -raw image_tag 2>/dev/null)" || tag=""
    case "$tag" in *[!A-Za-z0-9._-]*) tag="" ;; esac
    if [ -z "$tag" ] && tofu state list -no-color 2>/dev/null | grep -q '^aws_ecs_task_definition'; then
      echo "Error: the state does not say which image is running. Merge the newest generated files, let the workflow run once, then try again." >&2
      exit 22
    fi
    tofu plan -input=false -no-color -lock=false ${tag:+-var=image_tag=$tag} -out=/work/tfplan >/tmp/plan.out 2>&1 || { tail_err /tmp/plan.out; exit 11; }
    mkdir -p "$SAVED" && cp /work/*.tf /work/tfplan "$SAVED"/ && cp /work/.terraform.lock.hcl "$SAVED"/ || exit 70
    echo "@@@DIGEST@@@"
    sha256sum "$SAVED/tfplan" | cut -d' ' -f1
    echo "@@@PLAN_JSON@@@"
    tofu show -json /work/tfplan
    ;;
  apply)
    [ -f "$SAVED/tfplan" ] && [ "$(sha256sum "$SAVED/tfplan" | cut -d' ' -f1)" = "${PLAN_DIGEST:-none}" ] || { echo "Error: the approved plan is not here" >&2; exit 21; }
    # stopped before anything was applied: end here (the first process of a container ignores a stop it has no trap for)
    trap 'echo "Error: stopped before the apply began; nothing was changed" >&2; exit 12' TERM INT
    cp -R "$SAVED"/. /work/ || exit 70
    init
    # a stop request is passed on, so OpenTofu finishes what it is creating and writes the state before it ends
    tofu apply -input=false -no-color -lock-timeout=60s /work/tfplan >/tmp/apply.out 2>&1 &
    pid=$!
    trap 'kill -INT "$pid"' TERM INT
    wait "$pid"; code=$?
    while kill -0 "$pid" 2>/dev/null; do wait "$pid"; code=$?; done
    rm -rf "$SAVED"
    [ "$code" -eq 0 ] || { tail_err /tmp/apply.out; exit 12; }
    echo "@@@OUTPUT_JSON@@@"
    tofu output -json
    ;;
  discard) rm -rf "$SAVED" ;;
  *) echo "unknown action" >&2; exit 64 ;;
esac
exit 0
