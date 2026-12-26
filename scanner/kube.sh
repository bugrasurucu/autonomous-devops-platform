#!/bin/sh
# Kubernetes release job. The runner builds every argument and checks it; nothing comes from a request as is.
#   kube apply <namespace> <deployment> <timeout-s>        a v1 List (JSON) on stdin, then waits for the rollout
#   kube image <namespace> <deployment> <image> <timeout-s> runs an earlier image (rollback); a stopped release gets 1 pod
#   kube run <namespace> <deployment> <patch> <timeout-s>   the same with the app's variables: their Secret (JSON) on stdin, then
#                                                           one patch (JSON, no values in it) for the image and the variables
#   kube restart <namespace> <deployment> <timeout-s>
#   kube resources <namespace> <deployment> <memory|-> <cpu|-> <timeout-s>
#   kube stop <namespace> <deployment>                      scales to 0, keeps the namespace
#   kube status <namespace>                                 deployments, services and pods as JSON
#   kube logs <namespace> <deployment> <tail>
#   kube delete <namespace>
# The kubeconfig is mounted read-only at $KUBECONFIG. Exit codes: 10 apply failed, 11 rollout failed or timed out,
# 12 change failed, 64 usage. When a rollout fails, pods, events and logs go to stderr.
set -u
action="${1:-}"
ns="${2:-}"
[ -n "$ns" ] || { echo "usage: kube <action> <namespace> ..." >&2; exit 64; }
k() { kubectl --namespace "$ns" --request-timeout=30s "$@"; }

# an error can repeat the objects kubectl was given, a Secret's values with them: every line ends at its first {
failed() { sed 's/{.*/{...}/' "$1" | tail -c "$2" >&2; }

diagnose() {
  echo "--- pods" >&2
  k get pods -o wide >&2 2>&1
  echo "--- events" >&2
  # without metrics-server every autoscaler repeats a metrics warning; it says nothing about the rollout
  k get events --sort-by=.lastTimestamp 2>&1 | grep -v -e FailedGetResourceMetric -e FailedComputeMetricsReplicas | tail -n 20 >&2
  # the logs of a pod that is not ready (the new one), from its last crash when it has one
  pod=$(k get pods -o jsonpath='{range .items[*]}{.metadata.name}{" "}{.status.containerStatuses[0].ready}{"\n"}{end}' 2>/dev/null | awk '$2 != "true" { print $1; exit }')
  if [ -n "$pod" ]; then
    echo "--- logs of $pod" >&2
    k logs "pod/$pod" --all-containers --tail=40 --previous >&2 2>/dev/null || k logs "pod/$pod" --all-containers --tail=40 >&2 2>&1
  else
    echo "--- logs" >&2
    k logs "deployment/$1" --all-containers --tail=40 >&2 2>&1
  fi
}

rollout() {
  k rollout status "deployment/$1" --timeout="${2}s" >/tmp/rollout.out 2>&1 && return 0
  tail -c 2000 /tmp/rollout.out >&2
  diagnose "$1"
  return 1
}

# a stopped release (0 replicas) runs one pod again; the next release restores the manifest's count
wake() {
  [ "$(k get "deployment/$1" -o jsonpath='{.spec.replicas}' 2>/dev/null)" = 0 ] || return 0
  k scale "deployment/$1" --replicas=1 >/dev/null 2>/tmp/scale.err || { tail -c 2000 /tmp/scale.err >&2; return 1; }
}

case "$action" in
  apply)
    [ $# -eq 4 ] || exit 64
    k apply -f - >/tmp/apply.out 2>&1 || { failed /tmp/apply.out 4000; exit 10; }
    cat /tmp/apply.out
    rollout "$3" "$4" || exit 11
    ;;
  image)
    [ $# -eq 5 ] || exit 64
    k set image "deployment/$3" "*=$4" >/tmp/set.out 2>&1 || { tail -c 2000 /tmp/set.out >&2; exit 12; }
    wake "$3" || exit 12
    rollout "$3" "$5" || exit 11
    ;;
  run)
    [ $# -eq 5 ] || exit 64
    k apply -f - >/tmp/secret.out 2>&1 || { failed /tmp/secret.out 2000; exit 12; }
    k patch "deployment/$3" --type=strategic --patch "$4" >/tmp/patch.out 2>&1 || { failed /tmp/patch.out 2000; exit 12; }
    wake "$3" || exit 12
    rollout "$3" "$5" || exit 11
    ;;
  restart)
    [ $# -eq 4 ] || exit 64
    wake "$3" || exit 12
    k rollout restart "deployment/$3" >/dev/null 2>/tmp/restart.err || { tail -c 2000 /tmp/restart.err >&2; exit 12; }
    rollout "$3" "$4" || exit 11
    ;;
  resources)
    [ $# -eq 6 ] || exit 64
    limits=""
    [ "$4" != - ] && limits="memory=$4"
    [ "$5" != - ] && limits="${limits:+$limits,}cpu=$5"
    [ -n "$limits" ] || exit 64
    k set resources "deployment/$3" --limits="$limits" >/tmp/res.out 2>&1 || { tail -c 2000 /tmp/res.out >&2; exit 12; }
    wake "$3" || exit 12
    rollout "$3" "$6" || exit 11
    ;;
  stop)
    [ $# -eq 3 ] || exit 64
    k scale "deployment/$3" --replicas=0 >/dev/null 2>/tmp/scale.err || { tail -c 2000 /tmp/scale.err >&2; exit 12; }
    ;;
  status)
    [ $# -eq 2 ] || exit 64
    k get deployments,services,pods -o json 2>/tmp/status.err || { tail -c 2000 /tmp/status.err >&2; exit 12; }
    ;;
  logs)
    [ $# -eq 4 ] || exit 64
    k logs "deployment/$3" --all-containers --tail="$4" 2>&1
    ;;
  delete)
    [ $# -eq 2 ] || exit 64
    kubectl --request-timeout=30s delete namespace "$ns" --ignore-not-found --wait=false 2>&1 || exit 12
    ;;
  *) echo "unknown action" >&2; exit 64 ;;
esac
exit 0
