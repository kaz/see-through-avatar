#!/usr/bin/env bash
# Run See-through on a GCP GPU VM.
#
#   PROJECT=my-project ZONE=<zone> skills/see-through/scripts/gcp.sh <command> [args]
#
# Commands (in the usual order):
#   network-create          Create a VPC, subnet and IAP SSH firewall rule (only if the project has nothing usable)
#   create [--on-demand]    Create the VM: g2-standard-4 (NVIDIA L4), Spot unless --on-demand
#   setup                   Install See-through and download the models (runs detached; check with status)
#   upload IMAGE...         Copy input images to the VM
#   run SEEDS [IMAGE...]    Run every image × seed, e.g. run 42,1,2,3 (detached, resumable; check with status)
#   status                  VM state, setup / run progress
#   start                   Start the VM again (after a Spot preemption or stop); then re-run `run`
#   fetch                   Download the results and export them to work/NAME/seed-N/
#   delete                  Delete the VM and its disk
#   network-delete          Delete what network-create made
#
# Env: PROJECT (required), ZONE (required, or gcloud config compute/zone), VM (default seethrough-gpu),
#      NETWORK / SUBNET (default: the project's default network; network-create uses seethrough-net / seethrough-subnet)
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
PROJECT="${PROJECT:-$(gcloud config get-value project 2>/dev/null || true)}"
ZONE="${ZONE:-$(gcloud config get-value compute/zone 2>/dev/null || true)}"
VM="${VM:-seethrough-gpu}"
[ -n "$PROJECT" ] || { echo "set PROJECT" >&2; exit 2; }
[ -n "$ZONE" ] || { echo "set ZONE (a zone that has NVIDIA L4 / g2-standard-4)" >&2; exit 2; }
REGION="${ZONE%-*}"
G=(--project "$PROJECT")
Z=(--project "$PROJECT" --zone "$ZONE")
SSH=(--project "$PROJECT" --zone "$ZONE" --tunnel-through-iap --quiet)

ssh_vm() { gcloud compute ssh "$VM" "${SSH[@]}" --command "$1" 2>&1 | grep -v -e 'increasing_the_tcp' -e '^WARNING:' -e '^$' || true; }
scp_to() { gcloud compute scp "${@:1:$#-1}" "$VM:${!#}" "${SSH[@]}" 2>&1 | grep -v -e 'increasing_the_tcp' -e '^WARNING:' -e '^$' || true; }

cmd="${1:-}"; shift || true
case "$cmd" in
  network-create)
    NETWORK="${NETWORK:-seethrough-net}"; SUBNET="${SUBNET:-seethrough-subnet}"
    gcloud compute networks create "$NETWORK" "${G[@]}" --subnet-mode custom
    gcloud compute networks subnets create "$SUBNET" "${G[@]}" --network "$NETWORK" --region "$REGION" --range 10.10.0.0/24
    # IAP TCP forwarding range, SSH only
    gcloud compute firewall-rules create "$NETWORK-allow-iap-ssh" "${G[@]}" --network "$NETWORK" \
      --direction INGRESS --allow tcp:22 --source-ranges 35.235.240.0/20
    echo "export NETWORK=$NETWORK SUBNET=$SUBNET"
    ;;
  network-delete)
    NETWORK="${NETWORK:-seethrough-net}"; SUBNET="${SUBNET:-seethrough-subnet}"
    gcloud compute firewall-rules delete "$NETWORK-allow-iap-ssh" "${G[@]}" --quiet || true
    gcloud compute networks subnets delete "$SUBNET" "${G[@]}" --region "$REGION" --quiet || true
    gcloud compute networks delete "$NETWORK" "${G[@]}" --quiet || true
    ;;
  create)
    model=(--provisioning-model SPOT --instance-termination-action STOP)
    [ "${1:-}" = "--on-demand" ] && model=()
    net=()
    [ -n "${NETWORK:-}" ] && net+=(--network "$NETWORK")
    [ -n "${SUBNET:-}" ] && net+=(--subnet "$SUBNET")
    # Deep Learning VM image with the NVIDIA driver; Shielded VM and OS Login are on because many orgs require them.
    gcloud compute instances create "$VM" "${Z[@]}" \
      --machine-type g2-standard-4 "${model[@]}" --maintenance-policy TERMINATE "${net[@]}" \
      --image-family common-cu129-ubuntu-2204-nvidia-580 --image-project deeplearning-platform-release \
      --boot-disk-size 200GB --boot-disk-type pd-balanced \
      --shielded-secure-boot --shielded-vtpm --shielded-integrity-monitoring \
      --metadata install-nvidia-driver=True,enable-oslogin=TRUE
    echo "waiting for SSH..."
    for _ in $(seq 1 30); do
      if gcloud compute ssh "$VM" "${SSH[@]}" --command 'nvidia-smi --query-gpu=name --format=csv,noheader' 2>/dev/null | grep -q .; then
        echo "VM ready"; exit 0; fi
      sleep 10
    done
    echo "VM created but SSH / GPU not ready yet; try: $0 status" >&2
    ;;
  setup)
    scp_to "$HERE/remote_setup.sh" "$HERE/remote_run.sh" "~/"
    ssh_vm 'chmod +x ~/remote_setup.sh ~/remote_run.sh && (nohup ~/remote_setup.sh > ~/setup.log 2>&1 < /dev/null &) && echo setup started'
    ;;
  upload)
    [ $# -gt 0 ] || { echo "usage: upload IMAGE..." >&2; exit 2; }
    ssh_vm 'mkdir -p ~/see-through/workspace/input'
    scp_to "$@" "~/see-through/workspace/input/"
    ;;
  run)
    [ $# -gt 0 ] || { echo "usage: run SEEDS [IMAGE...]  e.g. run 42,1,2,3" >&2; exit 2; }
    seeds="$1"; shift
    names=""; for f in "$@"; do names="$names $(basename "$f")"; done
    ssh_vm "(nohup ~/remote_run.sh '$seeds'$names > ~/run.log 2>&1 < /dev/null &) && echo run started"
    ;;
  status)
    gcloud compute instances describe "$VM" "${Z[@]}" --format='value(name,status)' || true
    ssh_vm 'echo "--- setup"; tail -n 2 ~/setup.log 2>/dev/null; echo "--- run"; cat ~/run_status 2>/dev/null; pgrep -fa "[i]nference_psd" > /dev/null && echo "(inference running)" || true'
    ;;
  start)
    gcloud compute instances start "$VM" "${Z[@]}" --quiet
    ;;
  fetch)
    stamp="$(date +%Y%m%d-%H%M%S)"; raw="$ROOT/work/_raw/$stamp"; mkdir -p "$raw"
    ssh_vm 'cd ~/see-through/workspace && tar czf ~/seethrough_out.tgz out'
    gcloud compute scp "$VM:~/seethrough_out.tgz" "$raw/" "${SSH[@]}" 2>&1 | grep -v -e 'increasing_the_tcp' -e '^WARNING:' -e '^$' || true
    tar xzf "$raw/seethrough_out.tgz" -C "$raw" && rm "$raw/seethrough_out.tgz"
    # out/NAME/seed_N/{NAME.psd, NAME/} → work/NAME/seed-N/
    for d in "$raw"/out/*/seed_*; do
      [ -d "$d" ] || continue
      name="$(basename "$(dirname "$d")")"; seed="${d##*seed_}"
      [ -f "$d/$name.psd" ] || { echo "skip $d (no PSD, not finished?)"; continue; }
      uv run --quiet "$HERE/export_layers.py" "$d" "$name" "$ROOT/work/$name/seed-$seed" --seed "$seed"
    done
    echo "raw results kept in work/_raw/$stamp"
    ;;
  delete)
    gcloud compute instances delete "$VM" "${Z[@]}" --delete-disks=all --quiet
    ;;
  *)
    sed -n '2,22p' "$0"; exit 2
    ;;
esac
