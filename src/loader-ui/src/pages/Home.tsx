import { hasSvgAvatar } from 'aa-avatar-editor/svg';
import { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { getMyProfile, type MemberProfileV1Response } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { restoreDesktop } from "@/lib/restoreDesktop";
import { AgentModelSetup } from "@/pages/AgentModelSetup";
import { OnboardingPanel } from "@/pages/OnboardingPanel";

type StartupState = "booting" | "ready" | "failed";

interface ResourceStatus {
  key: string;
  version: string;
  size: number;
  state: string;
}

interface ResourcesCheckResult {
  manifest_version: string;
  statuses: ResourceStatus[];
  all_ok: boolean;
}

interface ResourceDownloadOutcome {
  key: string;
  ok: boolean;
  error?: string | null;
}

interface ResourcesOverallProgress {
  tasks_total: number;
  tasks_done: number;
  total_bytes: number;
  done_bytes: number;
  speed_bps: number;
}

export function HomePage() {
  const { t } = useI18n();
  const [downloadStatus, setDownloadStatus] = useState(t("initBooting"));
  const [downloadProgress, setDownloadProgress] = useState<number>(0);
  const [startupState, setStartupState] = useState<StartupState>("booting");
  const [modelReady, setModelReady] = useState(false);
  const markModelReady = useCallback(() => setModelReady(true), []);
  const initialized = startupState === "ready" && modelReady;
  const initFailed = startupState === "failed";

  // 服务端资料是头像门禁的唯一真相；本地旧头像缓存不参与判定。
  const [profile, setProfile] = useState<MemberProfileV1Response>();
  const [profileLoaded, setProfileLoaded] = useState(false);
  const [profileError, setProfileError] = useState('');
  const profileControllerRef = useRef<AbortController | undefined>(undefined);

  const loadProfile = useCallback(async () => {
    profileControllerRef.current?.abort();
    const controller = new AbortController();
    profileControllerRef.current = controller;
    setProfileLoaded(false);
    setProfile(undefined);
    setProfileError('');
    try {
      const next = await getMyProfile(controller.signal);
      if (controller.signal.aborted) return;
      setProfile({...next, avatarSetupRequired: next.avatarSetupRequired || !hasSvgAvatar(next.avatarData) || !next.avatarSnapshot});
      setProfileLoaded(true);
    } catch (reason) {
      if (controller.signal.aborted) return;
      setProfileLoaded(false);
      setProfileError(reason instanceof Error ? reason.message : String(reason));
    }
  }, []);

  useEffect(() => () => profileControllerRef.current?.abort(), []);

  // 429 限流：60 秒后自动重试，避免用户卡在门禁页。
  useEffect(() => {
    if (!profileError || !/rate limit/i.test(profileError)) return;
    const timer = window.setTimeout(() => {
      void loadProfile();
    }, 60_000);
    return () => window.clearTimeout(timer);
  }, [profileError, loadProfile]);

  // 进入主应用：用户点击"进入"后触发
  const [entering, setEntering] = useState(false);
  const enteringRef = useRef(false);
  const overlayOpenedRef = useRef(false);

  // 只有服务端确认 avatarSetupRequired=false 才允许进入工作台。
  const editMode = profileLoaded && profile?.avatarSetupRequired === false;

  // 进度信息（传给 OnboardingPanel 显示在形象预览下方）
  const progressInfo = useMemo(
    () => ({
      status: initialized ? t("homeInitComplete") : downloadStatus,
      progress: initialized ? 100 : downloadProgress,
      initialized,
      failed: initFailed,
    }),
    [downloadStatus, downloadProgress, initialized, initFailed, t],
  );

  // 用户点击"进入"按钮
  const handleEnter = useCallback(() => {
    if (!editMode || !initialized || initFailed || enteringRef.current || overlayOpenedRef.current) return;
    enteringRef.current = true;
    setEntering(true);
  }, [editMode, initialized, initFailed]);

  // 自动进入：用户已有形象(editMode) + 初始化完成 + 未失败 + 未在进入中 → 自动触发进入
  // 避免用户每次都要手动点"进入"按钮
  useEffect(() => {
    if (!editMode || !initialized || initFailed) return;
    if (enteringRef.current || overlayOpenedRef.current) return;
    handleEnter();
  }, [editMode, initialized, initFailed, handleEnter]);

  // 监听 entering + initialized：用户已点击进入 且 系统初始化完成 → 打开主窗口
  useEffect(() => {
    if (!entering || !editMode) return;
    if (!initialized) return;
    if (overlayOpenedRef.current) return;
    overlayOpenedRef.current = true;

    let cancelled = false;

    // 智能桌面未启用或创建失败时，等 overlay 就绪后再开工作台。
    const openWorkbench = () => {
      invoke("open_app_window", { id: "workbench" }).catch((e) => {
        console.warn("[HomePage] open workbench failed:", e);
      });
    };

    let stop: (() => void) | undefined;
    const openMainAndListen = async () => {
      try {
        const desktopOpen = await restoreDesktop();
        if (cancelled) return;
        stop = await listen('close-loader', async () => {
          if (cancelled) return;
          stop?.();
          if (!desktopOpen) openWorkbench();
          await invoke("start_desktop_services", {
            dev: import.meta.env.DEV,
            skipModels: localStorage.getItem('ai00x.skipModelCheck') === '1',
          }).catch(error => console.warn("Desktop startup:", error));
          await getCurrentWindow().close();
        });
        if (cancelled) return stop();
        await invoke("open_overlay_force");
      } catch (e) {
        if (cancelled) return;
        stop?.();
        setStartupState("failed");
        setDownloadStatus(String(e));
      }
    };
    void openMainAndListen();
    return () => { cancelled = true; stop?.(); };
  }, [entering, initialized, editMode]);

  useEffect(() => {
    if (profileError || profile?.avatarSetupRequired || initFailed) {
      void getCurrentWindow().show();
    }
  }, [profileError, profile, initFailed]);

  useEffect(() => {
    let disposed = false;
    const cancelled = () => disposed;
    const runInit = async () => {
      try {
        if (disposed) return;
        void loadProfile();
        if (!import.meta.env.DEV) await invoke("prepare_desktop_engine");
        if (import.meta.env.DEV || await invoke<boolean>("desktop_resources_ready")) {
          if (!disposed) setStartupState("ready");
          return;
        }
        if (disposed) return;
        await getCurrentWindow().show();
        const setStatus = (status: string) => {
          if (!cancelled()) setDownloadStatus(status);
        };

        const warnInit = (stageLabel: string, _error: unknown) => {
          if (!cancelled()) {
            console.warn(`[HomePage] ${stageLabel}: ${_error instanceof Error ? _error.message : String(_error)}`);
          }
        };

        setStatus(t("homeResCheck"));
        try {
          const res = await invoke<ResourcesCheckResult>("resources_check");
          const pending = res.statuses.filter((s) => s.state !== "ok");
          if (pending.length > 0 && !cancelled()) {
            setDownloadProgress(0);

            // Aggregate progress poller while resources_download_all runs.
            let polling = true;
            const poll = (async () => {
              while (polling && !cancelled()) {
                try {
                  const p = await invoke<ResourcesOverallProgress | null>(
                    "resources_overall_progress",
                  );
                  if (p && p.total_bytes > 0) {
                    setDownloadProgress(
                      Math.round((p.done_bytes / p.total_bytes) * 100),
                    );
                    setStatus(
                      t("homeResOverall", {
                        done: p.tasks_done,
                        total: p.tasks_total,
                        doneMB: Math.floor(p.done_bytes / 1048576),
                        totalMB: Math.ceil(p.total_bytes / 1048576),
                        speed: (p.speed_bps / 1048576).toFixed(1),
                      }),
                    );
                  }
                } catch {
                  // progress command failed transiently — keep polling
                }
                await new Promise((r) => setTimeout(r, 500));
              }
            })();

            try {
              const outcomes = await invoke<ResourceDownloadOutcome[]>(
                "resources_download_all",
              );
              for (const o of outcomes) {
                if (!o.ok) {
                  warnInit(`${t("homeDownloadFailed")}: ${o.key}`, o.error ?? "download failed");
                }
              }
            } catch (e) {
              warnInit(`${t("homeResDownload")}: ${pending.map((s) => s.key).join(", ")}`, e);
            } finally {
              polling = false;
              await poll;
            }
          }
          if (!cancelled() && pending.length > 0) {
            setDownloadProgress(0);
          }
        } catch (e) {
          warnInit(t("homeResCheck"), e);
        }

        if (disposed) return;
        if (!await invoke<boolean>("desktop_resources_ready")) {
          throw new Error(t("homeResDownload"));
        }
        if (!disposed) setStartupState("ready");
      } catch (error) {
        if (!disposed) {
          setStartupState("failed");
          setDownloadStatus(String(error));
        }
      }
    };
    // StrictMode 会立即清理第一次 effect，延后至微任务避免重复初始化。
    void Promise.resolve().then(runInit);
    return () => { disposed = true; };
  }, [t, loadProfile]);

  return (
    <div className="h-full min-h-0 w-full p-6">
      {editMode && startupState === "ready" && !modelReady ? (
        <AgentModelSetup onReady={markModelReady} />
      ) : (
        <OnboardingPanel
          profile={profile}
          profileLoaded={profileLoaded}
          profileError={profileError}
          onRetryProfile={() => void loadProfile()}
          onUpdated={() => loadProfile()}
          editMode={editMode}
          progressInfo={progressInfo}
          canEnter={editMode && initialized && !initFailed}
          entering={entering}
          onEnter={handleEnter}
        />
      )}
    </div>
  );
}
