#!/bin/sh
# Omega AI installer for macOS (and Linux).
#   curl -fsSL https://johnelliotpaul2010-stack.github.io/revitalize/install.sh | sh
# Puts Omega in ~/.omega/app, adds the `omega` command, and opens it. Safe to run again to update.
set -e
REPO="https://github.com/johnelliotpaul2010-stack/revitalize.git"
APP="$HOME/.omega/app"
say() { printf '\033[1;35m▸\033[0m %s\n' "$1"; }

command -v git >/dev/null 2>&1 || { echo "Omega needs git. On a Mac run: xcode-select --install"; exit 1; }
if ! command -v node >/dev/null 2>&1; then
  echo "Omega needs Node.js 24 or newer. Get it from https://nodejs.org (the LTS installer), then run this again."; exit 1
fi
MAJOR=$(node -p 'process.versions.node.split(".")[0]')
if [ "$MAJOR" -lt 23 ]; then echo "Omega needs Node.js 24 or newer (you have $(node -v)). Update at https://nodejs.org"; exit 1; fi

mkdir -p "$HOME/.omega"
if [ -d "$APP/.git" ]; then
  say "Updating Omega…"; git -C "$APP" pull --ff-only -q
else
  say "Downloading Omega…"; git clone -q --depth 1 "$REPO" "$APP"
fi
say "Installing…"
(cd "$APP" && npm install --silent --no-audit --no-fund >/dev/null)

# The `omega` command: a small launcher in ~/.local/bin (no sudo needed).
BIN="$HOME/.local/bin"; mkdir -p "$BIN"
cat > "$BIN/omega" <<LAUNCH
#!/bin/sh
exec node --use-system-ca "$APP/bin/omega.js" "\$@"
LAUNCH
chmod +x "$BIN/omega"
case ":$PATH:" in *":$BIN:"*) ;; *)
  for rc in "$HOME/.zshrc" "$HOME/.bashrc"; do
    [ -f "$rc" ] || [ "$rc" = "$HOME/.zshrc" ] || continue
    grep -q '.local/bin' "$rc" 2>/dev/null || printf '\nexport PATH="$HOME/.local/bin:$PATH"\n' >> "$rc"
  done
  export PATH="$BIN:$PATH";;
esac
mkdir -p "$HOME/Omega Projects"

say "Omega is installed."
echo
echo "  Next:"
echo "  1. Get a free AI key at https://build.nvidia.com (sign in, then 'Get API Key'), and save it with:"
echo "       omega keys add nvidia"
echo "  2. Open Omega:   omega        (then click 'Install Omega app' in the sidebar for a Dock icon)"
echo "  3. Optional:     omega autostart on    (starts Omega when you log in)"
echo
