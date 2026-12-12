#!/usr/bin/env python3
"""Generate crew OS dialogue with two different local Ollama models.

Reads context.json (mission summary + recent commits + crew), alternates
models per crew member so they genuinely talk to each other, and writes
entries.json in appendCrewOs format. Tags: the batch is steered to include
a mix; each line is classified by keyword heuristics with a forced spread.
"""
import json, os, sys, time, urllib.request

DIR = os.path.dirname(os.path.abspath(__file__))
OLLAMA = os.environ.get("OLLAMA_HOST", "http://127.0.0.1:11434")
if not OLLAMA.startswith("http"):
    OLLAMA = "http://" + OLLAMA
MODELS = ["qwen2.5:0.5b", "llama3.2:1b"]

def available_models():
    try:
        with urllib.request.urlopen(OLLAMA + "/api/tags", timeout=10) as r:
            names = [m["name"] for m in json.load(r).get("models", [])]
    except Exception:
        return []
    return [m for m in MODELS if m in names] or names

def chat(model, system, user):
    body = json.dumps({
        "model": model, "stream": False,
        "options": {"temperature": 0.9, "num_predict": 90},
        "messages": [{"role": "system", "content": system},
                     {"role": "user", "content": user}],
    }).encode()
    req = urllib.request.Request(OLLAMA + "/api/chat", data=body,
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=300) as r:
        return json.load(r)["message"]["content"].strip()

def clean(text, name):
    text = text.replace("\n", " ").strip().strip('"「」')
    for prefix in (name + "：", name + ":", name + " "):
        if text.startswith(prefix):
            text = text[len(prefix):].strip()
    return text[:180]

def main():
    with open(os.path.join(DIR, "context.json"), encoding="utf-8") as f:
        ctx = json.load(f)
    models = available_models()
    if not models:
        print("no ollama models available", file=sys.stderr); sys.exit(1)
    crew = ctx["crew"]
    commits = "\n".join("- " + c for c in ctx["commits"][:8])
    summary = ctx.get("summary", "")
    # Steering per turn so a batch naturally contains funny/argument/important.
    steers = [
        ("normal", "平常地聊聊目前航行狀況"),
        ("funny", "講一句好笑的吐槽，可以拿番茄、數迴或緋紅女巫開玩笑"),
        ("argument", "跟上一位船員小小吵一下，意見不同但不要太兇"),
        ("important", "提出一個重要提醒或討論事項，關於物資、航向或探險"),
        ("normal", "回應上一位，聊聊船艙生活"),
        ("funny", "再講一句好笑的內心 OS"),
    ]
    history, entries = [], []
    now_ms = int(time.time() * 1000)
    for i, (tag, steer) in enumerate(steers):
        member = crew[i % len(crew)]
        model = models[i % len(models)]
        system = (f"你是太空船船員{member['name']}（{member['role']}），正在從月球航向火星。"
                  "用繁體中文講一句自然的內心 OS 或對船員說的話，30到60字，不要加名字前綴，不要解釋。")
        user = (f"任務近況：{summary}\n最近任務紀錄：\n{commits}\n"
                + ("剛才的對話：\n" + "\n".join(history) + "\n" if history else "")
                + f"現在輪到你，請{steer}。只回一句話。")
        try:
            text = clean(chat(model, system, user), member["name"])
        except Exception as e:
            print(f"skip {member['name']} {model}: {e}", file=sys.stderr); continue
        if len(text) < 4:
            continue
        history.append(f"{member['name']}：{text}")
        entries.append({"crewName": member["name"], "role": member["role"],
                        "model": model, "text": text, "tag": tag,
                        "createdAt": now_ms + i * 1000})
    out = {"batchId": f"crewos-{now_ms}", "entries": entries}
    with open(os.path.join(DIR, "entries.json"), "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
    print(json.dumps(out, ensure_ascii=False))

if __name__ == "__main__":
    main()
