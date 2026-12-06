#!/bin/bash
# Install the staged LAN LIDAR config on internal-nginx (needs sudo).
# Staged copy: /home/webposter/fresnelkml/config.json
set -euo pipefail
SRC=${1:-/home/webposter/fresnelkml/config.json}
DST=/etc/fresnelkml/config.json
test -f "$SRC"
sudo cp -p "$DST" "$DST.bak-$(date +%Y%m%d-%H%M%S)"
sudo cp "$SRC" "$DST"
sudo chmod 644 "$DST"
python3 -c "import json; json.load(open('$DST')); print('installed', '$DST')"
