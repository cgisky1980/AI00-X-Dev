import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Button } from "@ai00-x/design-system";
import { useI18n } from "@/lib/i18n";
import { gib, hasSpace, recommend, type Hardware, type Model } from "./modelRecommendation";

type Setup = { hardware: Hardware; models: Model[] };
const size = (bytes?: number | null) => bytes == null ? "—" : (bytes / gib).toFixed(1) + " GiB";

export function AgentModelSetup({ onReady }: { onReady: () => void }) {
  const { t } = useI18n();
  const [setup, setSetup] = useState<Setup>();
  const [choice, select] = useState("");
  const [attempt, retry] = useState(0);
  const [progress, setProgress] = useState<number>();
  const [stage, setStage] = useState<"download" | "compile">("download");
  const [error, setError] = useState("");
  const busy = progress != null;

  useEffect(() => {
    let cancelled = false;
    setError("");
    setStage("download");
    setSetup(undefined);
    select("");
    invoke<Setup | null>("agent_model_setup", { choice: null }).then(result => {
      if (cancelled) return;
      if (result === null) onReady();
      else setSetup(result);
    }).catch(reason => {
      if (!cancelled) setError(String(reason));
    });
    return () => { cancelled = true; };
  }, [attempt, onReady]);

  useEffect(() => {
    if (setup || error) void getCurrentWindow().show();
  }, [setup, error]);

  async function confirm() {
    setProgress(0);
    setStage("download");
    setError("");
    let stop: (() => void) | undefined;
    try {
      stop = await listen<[string, number]>("loader-transfer", ({ payload: [kind, value] }) => {
        if (kind === "local-model") setProgress(value);
        else if (kind === "local-model-engine") {
          setStage("compile");
          setProgress(100);
        }
      });
      await invoke("agent_model_setup", { choice });
      onReady();
    } catch (reason) {
      setError(String(reason));
    } finally {
      stop?.();
      setProgress(undefined);
    }
  }

  const h = setup?.hardware;
  const selected = setup?.models.find(m => m.id === choice);
  const suggested = setup && recommend(setup.models, setup.hardware);
  return <section className="flex h-full flex-col gap-4 overflow-auto p-8">
    <h1 className="text-xl font-semibold">{t(setup ? "agentChoose" : "agentDetect")}</h1>
    {setup && h && <>
      <p className="text-sm">{t("agentHint")}</p>
      <p className="font-mono text-sm tabular-nums">
        {t("agentFree")} · RAM {size(h.freeRam)} · VRAM {size(h.freeVram)} · {t("agentDisk")} {size(h.disk)}
      </p>
      {!h.engine ? <p role="alert">{t("agentEngine")}</p> :
        !suggested && <p role="status">{t("agentLow")}</p>}
      <fieldset disabled={busy || !h.engine} className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
        {[...setup.models].sort((a, b) => Number(b === suggested) - Number(a === suggested)).map(model => {
          const fits = hasSpace(model, h);
          return <label key={model.id} className="flex items-center gap-3 rounded-md border px-3 py-2 text-sm">
            <input type="radio" name="localModel" disabled={!fits} checked={choice === model.id}
              className="accent-[var(--color-accent-500)]" onChange={() => select(model.id)} />
            <span className="flex-1 break-all font-medium">{model.name}</span>
            {model === suggested && <strong className="rounded-md bg-[var(--color-accent-500)] px-2 py-1 font-medium text-[var(--color-accent-foreground)]">{t("agentRecommended")}</strong>}
            <span className="font-mono tabular-nums">
              {model.installed ? t("agentInstalled") : `${fits ? "" : t("agentSpace") + " · "}${size(model.bytes)}`}
            </span>
          </label>;
        })}
      </fieldset>
    </>}
    {error && <p role="alert" className="break-all text-sm">{t("agentFailed")} {error}</p>}
    {busy ? <div role="status">
      <p>{stage === "compile" ? t("agentCompiling") : `${t("agentUpdating")} · ${progress}%`}</p>
      {stage === "compile"
        ? <progress className="w-full" />
        : <progress className="w-full" value={progress} max={100} />}
    </div> : <div className="mt-auto flex justify-end gap-2">
      {(setup || error) && <Button variant="ghost" onClick={() => retry(n => n + 1)}>{t("agentRefresh")}</Button>}
      {h && <Button variant="primary" disabled={!selected || !h.engine || !hasSpace(selected, h)}
        onClick={() => void confirm()}>{t(selected?.installed ? "agentUse" : "agentDownload")}</Button>}
    </div>}
  </section>;
}
