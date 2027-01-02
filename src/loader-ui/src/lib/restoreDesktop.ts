import { invoke } from "@tauri-apps/api/core";

/** 登录后恢复智能桌面。关闭或不可用时沿用工作台启动流程。 */
export async function restoreDesktop(): Promise<boolean> {
  try {
    if (!(await invoke<boolean>("desktop_shell_mode"))) {
      const raw = await invoke<{ enabled?: boolean } | string | null>("get_config", {
        request: { path: "underlay" },
      });
      const config = typeof raw === "string" ? JSON.parse(raw) : raw;
      if (config?.enabled !== true) return false;
    }
    // 复用的桌面窗口可能位于屏幕外，强制打开会将它移回。
    await invoke("open_underlay_force");
    return await invoke<boolean>("is_underlay_open");
  } catch (error) {
    console.warn("[Loader] Could not restore desktop", error);
    return false;
  }
}
