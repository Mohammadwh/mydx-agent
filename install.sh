#!/bin/sh
# Installs only the MyDX client launcher for the current user. Does not enable autostart.
set -eu
command -v python3 >/dev/null || { echo "Install Python 3.10+ first."; exit 1; }
python3 -c 'import sys; assert sys.version_info >= (3,10), "Python 3.10+ required"'
command -v node >/dev/null && command -v npx >/dev/null || { echo "Install Node.js 22+ (with npm/npx) first."; exit 1; }
node -e 'if (+process.versions.node.split(".")[0] < 22) process.exit(1)' || { echo "Node.js 22+ required."; exit 1; }
mkdir -p "$HOME/.mydx/bin"
chmod 700 "$HOME/.mydx" "$HOME/.mydx/bin"
tmp=$(mktemp "$HOME/.mydx/bin/agent.XXXXXX")
trap 'rm -f "$tmp"' EXIT HUP INT TERM
curl --proto '=https' --tlsv1.2 --fail --silent --show-error https://mcp.skyfalcon.ir/download/agent.py -o "$tmp"
python3 -c 'import ast,sys; ast.parse(open(sys.argv[1],encoding="utf-8").read())' "$tmp"
chmod 700 "$tmp"
mv -f "$tmp" "$HOME/.mydx/bin/mydx-agent.py"
echo 'Installed. Run: python3 "$HOME/.mydx/bin/mydx-agent.py" --pair YOUR_CODE'
echo 'After pairing, omit --pair to reconnect. No automatic startup is configured.'
