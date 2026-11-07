#!/bin/bash
# Runs on the VM (started by `gcp.sh run`): every input image × seed, skipping results that already exist,
# so it can simply be started again after a Spot preemption.
#   remote_run.sh 42,1,2,3 [IMAGE_FILE_NAME...]   (default: every image in workspace/input)
set -uo pipefail
cd ~/see-through && source .venv/bin/activate
sudo swapon /swapfile 2>/dev/null || true
IFS=',' read -r -a seeds <<< "$1"; shift
if [ $# -gt 0 ]; then images=("$@"); else images=(); for f in workspace/input/*; do images+=("$(basename "$f")"); done; fi
log() { echo "$(date +%T) $*" >> ~/run_status; }
for img in "${images[@]}"; do
  name="${img%.*}"
  for s in "${seeds[@]}"; do
    out="workspace/out/$name/seed_$s"
    if [ -f "$out/$name.psd" ]; then log "$name seed $s: already done"; continue; fi
    log "$name seed $s: start"
    # resolution 1280 and 30 steps are the defaults
    if python inference/scripts/inference_psd.py --srcp "workspace/input/$img" --seed "$s" \
         --save_dir "$out" --save_to_psd --disable_progressbar > ~/"run_${name}_$s.log" 2>&1; then
      log "$name seed $s: done"
    else
      log "$name seed $s: FAILED (see ~/run_${name}_$s.log)"
    fi
  done
done
log "ALL_DONE"
