#!/usr/bin/env bash
# Installs dependencies, builds, and links the `stockalert` command onto your PATH.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

fail() { echo "错误：$1" >&2; exit 1; }

command -v node >/dev/null || fail "没有找到 node，请先安装 Node 22 或更高版本"
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' \
  || fail "Node 版本过低（当前 $(node -v)），需要 22 或更高"
command -v pnpm >/dev/null || fail "没有找到 pnpm，请先安装：npm install -g pnpm"

echo "==> 安装依赖"
pnpm install

echo "==> 构建"
pnpm -r build
chmod +x packages/cli/dist/main.js

# Prefer the directory npm already uses for global commands; fall back to ~/.local/bin.
BIN_DIR="$(npm prefix -g 2>/dev/null)/bin"
if [ ! -d "$BIN_DIR" ] || [ ! -w "$BIN_DIR" ]; then
  BIN_DIR="$HOME/.local/bin"
  mkdir -p "$BIN_DIR"
fi

echo "==> 链接命令到 $BIN_DIR/stockalert"
ln -sf "$ROOT/packages/cli/dist/main.js" "$BIN_DIR/stockalert"

echo
case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *) echo "注意：$BIN_DIR 不在你的 PATH 里，请把下面这行加到 ~/.zshrc 后重开终端："
     echo "  export PATH=\"$BIN_DIR:\$PATH\""
     echo ;;
esac

"$BIN_DIR/stockalert" --help >/dev/null
echo "安装完成。试试：stockalert --help"
