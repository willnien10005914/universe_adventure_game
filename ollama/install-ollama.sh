#!/usr/bin/env bash
# 在 virtual PC（Linux x86_64，無 GPU）安裝 Ollama 並拉船員 OS 用的兩個模型。
# 用法：bash ollama/install-ollama.sh
# 模型：qwen2.5:0.5b（約 400MB）、llama3.2:1b（約 1.3GB），CPU 即可跑。
set -euo pipefail

OLLAMA_HOME="${OLLAMA_HOME:-$HOME/workspace/tools/ollama-old}"
OLLAMA_MODELS="${OLLAMA_MODELS:-$HOME/workspace/ollama-data}"
OLLAMA_HOST="${OLLAMA_HOST:-127.0.0.1:11434}"
export OLLAMA_MODELS OLLAMA_HOST
mkdir -p "$OLLAMA_HOME" "$OLLAMA_MODELS" "$HOME/workspace/universe-crewos/logs"

if [ ! -x "$OLLAMA_HOME/bin/ollama" ]; then
  echo "下載 Ollama（v0.9.6，含 CPU runner）..."
  tmp="$(mktemp -d)"
  curl -L -o "$tmp/ollama.tgz" \
    https://github.com/ollama/ollama/releases/download/v0.9.6/ollama-linux-amd64.tgz
  # 只解 CPU 需要的部分，跳過 CUDA/HIP 大型函式庫
  tar -xzf "$tmp/ollama.tgz" -C "$OLLAMA_HOME" \
    --exclude='*cuda*' --exclude='*cublas*' --exclude='*hip*'
  rm -rf "$tmp"
fi

# 啟動 serve（若尚未啟動）
if ! curl -sf "http://$OLLAMA_HOST/api/version" >/dev/null 2>&1; then
  echo "啟動 ollama serve（$OLLAMA_HOST）..."
  setsid -f env OLLAMA_HOST="$OLLAMA_HOST" OLLAMA_MODELS="$OLLAMA_MODELS" \
    "$OLLAMA_HOME/bin/ollama" serve \
    >"$HOME/workspace/universe-crewos/logs/ollama.log" 2>&1
  for _ in $(seq 1 30); do
    curl -sf "http://$OLLAMA_HOST/api/version" >/dev/null 2>&1 && break
    sleep 1
  done
fi

echo "拉模型 qwen2.5:0.5b 與 llama3.2:1b ..."
"$OLLAMA_HOME/bin/ollama" pull qwen2.5:0.5b
"$OLLAMA_HOME/bin/ollama" pull llama3.2:1b
"$OLLAMA_HOME/bin/ollama" list
echo "完成。產生船員 OS：python3 ollama/generate-crew-os.py（先準備 context.json，格式見 context.example.json）"
