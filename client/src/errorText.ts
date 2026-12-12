// The game UI is Traditional Chinese, but the SDK's generic failure
// message ("Something went wrong. Please try again.") and browser network
// errors are English. Map those to a clear Chinese message the player can
// act on; keep the server's own Chinese messages untouched.
export function friendlyError(error: unknown, fallback = "操作失敗，請再試一次。"): string {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  if (!message) return fallback;
  if (/[\u4e00-\u9fff]/.test(message)) return message;
  if (/something went wrong/i.test(message)) {
    return "連線或伺服器暫時出問題，任務進度已保存在伺服器端，沒有遺失。請稍等幾秒再試一次；若一直出現，重新整理頁面即可接續同一條任務線。";
  }
  if (/failed to fetch|network|load failed|timeout|timed out|abort/i.test(message)) {
    return "網路連線中斷，任務進度已保存在伺服器端。請確認網路後再試一次。";
  }
  return fallback;
}
