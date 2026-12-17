#!/bin/sh
# LocalStack provisioning job. Usage: provision <plan|apply|destroy>; artifacts (a tar of .tf files plus the
# runner-generated provider override) arrive on stdin for plan/apply. State lives in /state (a per-deployment
# docker volume for apply/destroy, a throw-away tmpfs for plan).
# Exit codes: 10 init failed, 11 plan failed, 12 apply failed, 13 destroy failed, 20 no state/config to destroy,
# 70 could not read artifacts, 64 unknown action. Diagnostics go to stderr; machine output between @@@ markers.
set -u
action="${1:-}"
STATE=/state/terraform.tfstate
mkdir -p /work && cd /work || exit 70
tail_err() { head -c 4000 "$1" >&2; }

# use the runner-filled provider mirror when one is mounted (read-only); otherwise providers come from the registry
if [ -f /mirror/tofurc ]; then export TF_CLI_CONFIG_FILE=/mirror/tofurc; else unset TF_CLI_CONFIG_FILE; fi

case "$action" in
  plan|apply)
    tar -x -f - -C /work 2>/dev/null || { echo "could not read artifacts" >&2; exit 70; }
    ;;
  destroy)
    [ -f "$STATE" ] && [ -d /state/src ] || { echo "no provisioned state found" >&2; exit 20; }
    cp -R /state/src/. /work/ || exit 70
    ;;
  *) echo "unknown action" >&2; exit 64 ;;
esac

tofu init -input=false -no-color >/tmp/init.out 2>&1 || { tail_err /tmp/init.out; exit 10; }

if [ "$action" = destroy ]; then
  tofu destroy -auto-approve -input=false -no-color -state="$STATE" >/tmp/destroy.out 2>&1 || { tail_err /tmp/destroy.out; exit 13; }
  rm -rf /state/src /state/terraform.tfstate /state/terraform.tfstate.backup
  exit 0
fi

# plan never writes state (the volume may be read-only), so it must not try to lock it
plan_lock=""; [ "$action" = plan ] && plan_lock="-lock=false"
tofu plan -input=false -no-color $plan_lock -state="$STATE" -out=/work/tfplan >/tmp/plan.out 2>&1 || { tail_err /tmp/plan.out; exit 11; }
echo "@@@PLAN_JSON@@@"
tofu show -json /work/tfplan
if [ "$action" = apply ]; then
  tofu apply -input=false -no-color -state="$STATE" /work/tfplan >/tmp/apply.out 2>&1 || { tail_err /tmp/apply.out; exit 12; }
  # keep the configuration next to the state so a later destroy has both
  rm -rf /state/src && mkdir -p /state/src && cp -R /work/. /state/src/ && rm -rf /state/src/.terraform /state/src/tfplan
  echo "@@@OUTPUT_JSON@@@"
  tofu output -json -state="$STATE"
fi
exit 0
