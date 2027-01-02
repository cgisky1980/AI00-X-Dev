/**
 * 工作台对话输入框预填通道（同窗口模块单例）：
 * 文件管理器「问 AI」等入口把提示词交给工作台窗口后，由对话面板消费并写入草稿。
 * 面板尚未挂载时先暂存，挂载后 `consumeChatPrefill()` 取走。
 */

const PREFILL_EVENT = 'ai00x:workbench-prefill';

let pending: string | null = null;

/** 投递一段待预填文本（工作台窗口内调用）。 */
export function requestChatPrefill(text: string): void {
  const trimmed = text.trim();
  if (!trimmed) return;
  pending = trimmed;
  window.dispatchEvent(new CustomEvent(PREFILL_EVENT, { detail: { text: trimmed } }));
}

/** 取走尚未被消费的预填文本（对话面板挂载时调用）。 */
export function consumeChatPrefill(): string | null {
  const value = pending;
  pending = null;
  return value;
}

/** 订阅预填事件，返回取消订阅函数。 */
export function onChatPrefill(handler: (text: string) => void): () => void {
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<{ text?: string }>).detail;
    const text = detail?.text?.trim();
    if (!text) return;
    pending = null;
    handler(text);
  };
  window.addEventListener(PREFILL_EVENT, listener);
  return () => window.removeEventListener(PREFILL_EVENT, listener);
}
