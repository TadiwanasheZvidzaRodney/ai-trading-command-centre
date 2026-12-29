#!/usr/bin/env bash
# Install only the local research worker, never the cloud Observer or execution EA.
set -euo pipefail
umask 077
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
state="${XDG_DATA_HOME:-$HOME/.local/share}/atc-local/hybrid"
units="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
venv="${XDG_DATA_HOME:-$HOME/.local/share}/atc-local/hybrid-venv"
[[ "$root$state$venv" != *$'\n'* && "$root$state$venv" != *'"'* && "$root$state$venv" != *'%'* ]] || exit 2
mkdir -p "$state" "$units"
chmod 700 "$state"
python3 -m venv "$venv"
"$venv/bin/pip" install -r "$root/scripts/hybrid/requirements.txt"
"$venv/bin/python" -m unittest discover -s "$root/scripts/hybrid" -v
node_dir=$(dirname "$(command -v node)")
cat > "$units/atc-local-research.service" <<UNIT
[Unit]
Description=ATC local offline research worker
[Service]
Type=simple
WorkingDirectory=$root
Environment="PATH=$node_dir:/usr/local/bin:/usr/bin:/bin"
ExecStart="$venv/bin/python" "$root/scripts/hybrid/worker.py" --state "$state" serve
Restart=on-failure
RestartSec=10
KillMode=control-group
NoNewPrivileges=true
UMask=0077
Nice=10
IOSchedulingClass=idle
[Install]
WantedBy=default.target
UNIT
cat > "$units/atc-local-research-health.service" <<UNIT
[Unit]
Description=ATC local research health snapshot
[Service]
Type=oneshot
ExecStart="$venv/bin/python" "$root/scripts/hybrid/worker.py" --state "$state" health
NoNewPrivileges=true
UMask=0077
UNIT
cat > "$units/atc-local-research-health.timer" <<'UNIT'
[Unit]
Description=ATC research health every 15 minutes
[Timer]
OnBootSec=2min
OnUnitActiveSec=15min
[Install]
WantedBy=timers.target
UNIT
systemctl --user daemon-reload
systemctl --user enable --now atc-local-research.service atc-local-research-health.timer
echo 'Local research worker and health timer enabled; no cloud credentials required.'
