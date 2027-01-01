import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Music2, Pause, Play, SkipBack, SkipForward } from "lucide-react";
import { useGardenWidgetLanguage } from "../useGardenWidgetLanguage";
import { WidgetFrame, type DesktopWidgetProps } from "./WidgetFrame";

interface SystemMediaState {
  available: boolean;
  sourceApp?: string | null;
  title?: string | null;
  artist?: string | null;
  album?: string | null;
  status?: string | null;
  positionSecs?: number | null;
  durationSecs?: number | null;
  cover?: string | null;
}

interface SpectrumFrame {
  bands: number[];
  level: number;
}

const EVENT_MEDIA_STATE = "desktop://media-state";
const EVENT_SPECTRUM = "desktop://media-spectrum";
const SPECTRUM_BARS = 16;

export function WidgetMusic({ w, h, onResize }: DesktopWidgetProps) {
  const zh = useGardenWidgetLanguage();
  const [media, setMedia] = useState<SystemMediaState | null>(null);
  const [bands, setBands] = useState<number[]>(() => new Array(SPECTRUM_BARS).fill(0));
  const [level, setLevel] = useState(0);

  useEffect(() => {
    let disposed = false
    const unlisteners: Array<() => void> = []
    const register = (promise: Promise<() => void>) => {
      promise
        .then((fn) => {
          if (disposed) fn()
          else unlisteners.push(fn)
        })
        .catch(() => {})
    }
    register(
      listen<SystemMediaState>(EVENT_MEDIA_STATE, (event) => {
        setMedia(event.payload)
      })
    )
    register(
      listen<SpectrumFrame>(EVENT_SPECTRUM, (event) => {
        const source = event.payload?.bands ?? []
        if (!source.length) return
        const sampled: number[] = []
        for (let index = 0; index < SPECTRUM_BARS; index += 1) {
          const start = Math.floor((index / SPECTRUM_BARS) * source.length)
          const end = Math.max(start + 1, Math.floor(((index + 1) / SPECTRUM_BARS) * source.length))
          let peak = 0
          for (let cursor = start; cursor < end && cursor < source.length; cursor += 1) {
            if (source[cursor] > peak) peak = source[cursor]
          }
          sampled.push(peak)
        }
        setBands(sampled)
        setLevel(event.payload?.level ?? 0)
      })
    )
    void invoke<SystemMediaState>("media_bridge_snapshot")
      .then((value) => {
        if (!disposed) setMedia(value)
      })
      .catch(() => {})
    return () => {
      disposed = true
      for (const unlisten of unlisteners) unlisten()
    }
  }, [])

  const control = useCallback((action: "play" | "pause" | "toggle" | "next" | "prev") => {
    void invoke("media_bridge_control", { action }).catch(() => {})
  }, [])

  const playing = media?.status === "playing"
  const active = Boolean(media?.available && (media.title || media.artist))
  const position = media?.positionSecs ?? 0
  const duration = media?.durationSecs ?? 0
  const progress = duration > 0 ? Math.min(100, Math.max(0, (position / duration) * 100)) : 0

  const controls = active ? (
    <span className="dw-music__controls">
      <button type="button" aria-label={zh ? "上一曲" : "Previous"} onClick={() => control("prev")}>
        <SkipBack aria-hidden="true" />
      </button>
      <button
        type="button"
        aria-label={playing ? (zh ? "暂停" : "Pause") : (zh ? "播放" : "Play")}
        onClick={() => control("toggle")}
      >
        {playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
      </button>
      <button type="button" aria-label={zh ? "下一曲" : "Next"} onClick={() => control("next")}>
        <SkipForward aria-hidden="true" />
      </button>
    </span>
  ) : undefined

  return (
    <WidgetFrame
      title={zh ? "正在播放" : "Now playing"}
      subtitle={media?.sourceApp?.split("!").pop()}
      icon={Music2}
      controls={controls}
      w={w}
      h={h}
      onResize={onResize}
    >
      <div className="dw-music">
        {active ? (
          <>
            <div className="dw-music__main">
              <div className="dw-music__art">
                {media?.cover ? <img src={media.cover} alt="" draggable={false} /> : <Music2 aria-hidden="true" />}
              </div>
              <div className="dw-music__meta">
                <strong title={media?.title ?? ""}>{media?.title || "—"}</strong>
                <small title={media?.artist ?? media?.album ?? ""}>{media?.artist || media?.album || ""}</small>
              </div>
            </div>
            <div className="dw-music__progress" aria-hidden="true">
              <i style={{ width: `${progress}%` }} />
            </div>
            <div className="dw-music__spectrum" aria-hidden="true" data-level={level.toFixed(2)}>
              {bands.map((value, index) => (
                <span key={index} style={{ transform: `scaleY(${(0.08 + value * 0.92).toFixed(3)})` }} />
              ))}
            </div>
            <div className="dw-music__actions no-drag">
              <button type="button" aria-label={zh ? "上一曲" : "Previous"} onClick={(event) => { event.stopPropagation(); control("prev") }}>
                <SkipBack aria-hidden="true" />
              </button>
              <button
                type="button"
                className="is-primary"
                aria-label={playing ? (zh ? "暂停" : "Pause") : (zh ? "播放" : "Play")}
                onClick={(event) => { event.stopPropagation(); control("toggle") }}
              >
                {playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
              </button>
              <button type="button" aria-label={zh ? "下一曲" : "Next"} onClick={(event) => { event.stopPropagation(); control("next") }}>
                <SkipForward aria-hidden="true" />
              </button>
            </div>
          </>
        ) : (
          <div className="dw-widget-empty">
            {zh ? "系统媒体未在播放（支持 Spotify / 网易云等 SMTC 应用）" : "No system media playing (SMTC apps)"}
          </div>
        )}
      </div>
    </WidgetFrame>
  );
}
