#!/bin/bash
# J.A.R.V.I.S launcher for macOS — double-click in Finder.
# (First time only: if macOS says it can't be opened, right-click → Open, or run: chmod +x Run.command)
cd "$(dirname "$0")" || exit 1

say_err() { printf '\n[JARVIS] %s\n' "$1"; read -r -p "Press Enter to close…" _; exit 1; }

if ! command -v node >/dev/null 2>&1; then
  # Homebrew / nvm installs may not be on PATH for Finder-launched shells.
  for p in /opt/homebrew/bin /usr/local/bin "$HOME/.nvm/versions/node/"*/bin; do [ -x "$p/node" ] && PATH="$p:$PATH"; done
fi
command -v node >/dev/null 2>&1 || say_err "Node.js is not installed. Get it from https://nodejs.org (v22 or newer), then double-click Run.command again."

NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
[ "$NODE_MAJOR" -ge 20 ] || say_err "Node.js $NODE_MAJOR is too old — install v22 or newer from https://nodejs.org"

if [ ! -d "node_modules/electron/dist/Electron.app" ]; then
  echo "[JARVIS] First run: installing dependencies (a few minutes)…"
  npm install || say_err "npm install failed — see the messages above."
fi

echo "[JARVIS] Building…"
node build.mjs >/dev/null 2>&1 || { node build.mjs; say_err "Build failed — see the messages above."; }

echo "[JARVIS] Launching… (look for the reactor icon in the menu bar)"
nohup "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron" . >/dev/null 2>&1 &
disown

# Close this Terminal window once JARVIS is running.
sleep 1
osascript -e 'tell application "Terminal" to close (every window whose name contains "Run.command")' >/dev/null 2>&1 &
exit 0
