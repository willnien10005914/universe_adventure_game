# Ollama 船員 OS 環境設置

遊戲本體不直接連 Ollama；船員 OS 對話由 virtual PC 上的排程產生後，
透過遊戲的 `appendCrewOs` action 寫回單一任務線。

## 安裝

```bash
bash ollama/install-ollama.sh
```

腳本會：

1. 下載 Ollama v0.9.6（Linux x86_64，含 CPU runner，跳過 CUDA/HIP 大型函式庫）
   到 `~/workspace/tools/ollama-old/`。
2. 以 `OLLAMA_HOST=127.0.0.1:11434`、`OLLAMA_MODELS=~/workspace/ollama-data`
   背景啟動 `ollama serve`（log：`~/workspace/universe-crewos/logs/ollama.log`）。
3. 拉兩個不同模型輪流扮演船員對話：
   - `qwen2.5:0.5b`（約 400 MB）
   - `llama3.2:1b`（約 1.3 GB）

## 環境變數

見 `.env.example`：`OLLAMA_HOST`、`OLLAMA_MODELS`、`OLLAMA_HOME`。
不要把任何 token 或密鑰放進 repo。

## 產生對話

1. 依目前任務狀態準備 `context.json`（格式見 `context.example.json`：
   `summary`、`crew`、`commits`），放在產生器同目錄或
   `~/workspace/universe-crewos/context.json`。
2. 執行 `python3 ollama/generate-crew-os.py`，輸出 `entries.json`
   （`batchId` + `entries`，tag 含 normal/funny/argument/important）。
3. 把 `entries.json` 內容當參數呼叫遊戲 action `appendCrewOs` 寫回；
   funny/argument/important 會精選進任務紀錄供 review。

目前正式環境由排程約每 6 小時自動執行上述流程，並每天注入地球
top news 與世界經濟指數（`setWorldEconomy`，100 為中性、越高救援越快）。
CPU 產生一批對話約需數分鐘。
