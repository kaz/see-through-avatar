#!/bin/bash
# Runs on the VM (started by `gcp.sh setup`): installs See-through and downloads its models.
set -euxo pipefail
sudo DEBIAN_FRONTEND=noninteractive apt-get update -qq
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq libgl1 libglib2.0-0
# g2-standard-4 has 16 GB RAM; loading the models needs more. Keep the swap across restarts.
if [ ! -f /swapfile ]; then
  sudo fallocate -l 16G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile
  echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
fi
sudo swapon /swapfile 2>/dev/null || true
curl -LsSf https://astral.sh/uv/install.sh | sh
export PATH="$HOME/.local/bin:$PATH"
cd ~ && [ -d see-through ] || git clone -q https://github.com/shitagaki-lab/see-through.git
cd ~/see-through && git log -1 --format="see-through %h %ci %s"
uv venv --python 3.12 .venv
source .venv/bin/activate
uv pip install torch==2.8.0+cu128 torchvision==0.23.0+cu128 torchaudio==2.8.0+cu128 --index-url https://download.pytorch.org/whl/cu128
uv pip install -r requirements.txt
ln -sf common/assets assets
python -c "import torch; print('torch', torch.__version__, torch.cuda.is_available(), torch.cuda.get_device_name(0))"
hf download layerdifforg/seethroughv0.0.2_layerdiff3d
hf download 24yearsold/seethroughv0.0.1_marigold
mkdir -p workspace/input workspace/out
echo SETUP_DONE
