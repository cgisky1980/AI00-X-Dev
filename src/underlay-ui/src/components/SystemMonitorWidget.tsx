import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { Activity, ArrowDown, ArrowUp } from "lucide-react";
import { useGardenWidgetLanguage } from "./useGardenWidgetLanguage";
import "./GardenWidgets.css";

interface SystemStats {
  cpuUsage: number;
  memUsage: number;
  memTotal: number;
  gpuUsage: number | null;
  gpuMemUsage: number | null;
  gpuMemTotal: number | null;
  netUp: number;
  netDown: number;
}

interface NetSample {
  up: number;
  down: number;
}

const NET_SAMPLE_LIMIT = 40;
const NET_CHART_WIDTH = 100;
const NET_CHART_HEIGHT = 12;

function formatBytes(bytes: number, decimals = 2) {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB', 'ZB', 'YB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + ' ' + sizes[i];
}

function netPolyline(samples: NetSample[], key: keyof NetSample, max: number) {
  const count = samples.length;
  if (count < 2) return "";
  const step = NET_CHART_WIDTH / (NET_SAMPLE_LIMIT - 1);
  const x0 = NET_CHART_WIDTH - (count - 1) * step;
  return samples
    .map((sample, index) => {
      const x = x0 + index * step;
      const y = NET_CHART_HEIGHT - 1 - (sample[key] / max) * (NET_CHART_HEIGHT - 2);
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(" ");
}

export function SystemMonitorWidget() {
  const [stats, setStats] = useState<SystemStats | null>(null);
  const [netHistory, setNetHistory] = useState<NetSample[]>([]);
  const zh = useGardenWidgetLanguage();

  useEffect(() => {
    const unlisten = listen<SystemStats>("system-stats", ({ payload }) => {
      setStats(payload);
      setNetHistory((prev) => [...prev.slice(-(NET_SAMPLE_LIMIT - 1)), { up: payload.netUp, down: payload.netDown }]);
    });
    return () => { void unlisten.then(stop => stop()).catch(() => {}); };
  }, []);

  const metrics = [
    { label: "CPU", value: stats?.cpuUsage, max: 100 },
    { label: "GPU", value: stats?.gpuUsage, max: 100 },
    { label: "RAM", value: stats?.memUsage, max: stats?.memTotal, capacity: true },
    { label: "VRAM", value: stats?.gpuMemUsage, max: stats?.gpuMemTotal, capacity: true },
  ];

  const netMax = Math.max(1, ...netHistory.map((sample) => Math.max(sample.up, sample.down)));
  const upPoints = netPolyline(netHistory, "up", netMax);
  const downPoints = netPolyline(netHistory, "down", netMax);
  const upLabel = zh ? "上传" : "Upload";
  const downLabel = zh ? "下载" : "Download";
  const upValue = stats ? `${formatBytes(stats.netUp, 1)}/s` : "—";
  const downValue = stats ? `${formatBytes(stats.netDown, 1)}/s` : "—";

  return (
    <section className="garden-widget garden-widget--monitor">
      <header><Activity aria-hidden="true" />{zh ? "系统监控" : "System monitor"}</header>
      <div className="garden-widget-metrics">
        {metrics.map(({ label, value, max, capacity }) => {
          const display = value == null ? "—" : capacity ? formatBytes(value, 1) : `${value.toFixed(1)}%`;
          return (
            <div className="garden-widget-metric" key={label}>
              <div><span>{label}</span><strong>{display}</strong></div>
              {value != null
                ? <meter aria-label={label} min={0} max={100} value={max ? Math.min(100, 100 * value / max) : 0} />
                : <div className="garden-widget-empty-meter" aria-hidden="true" />}
              {capacity && max ? <small>{zh ? "总计" : "Total"} {formatBytes(max, 1)}</small> : null}
            </div>
          );
        })}
      </div>
      <footer className="garden-widget-network">
        <span className="garden-widget-net-row" title={`${upLabel} ${upValue}`}>
          <ArrowUp aria-hidden="true" />
          <svg
            className="garden-widget-net-chart"
            viewBox={`0 0 ${NET_CHART_WIDTH} ${NET_CHART_HEIGHT}`}
            preserveAspectRatio="none"
            role="img"
            aria-label={`${upLabel} ${upValue}`}
          >
            {upPoints ? <polyline className="garden-widget-net-line garden-widget-net-line--up" points={upPoints} /> : null}
          </svg>
        </span>
        <span className="garden-widget-net-row" title={`${downLabel} ${downValue}`}>
          <ArrowDown aria-hidden="true" />
          <svg
            className="garden-widget-net-chart"
            viewBox={`0 0 ${NET_CHART_WIDTH} ${NET_CHART_HEIGHT}`}
            preserveAspectRatio="none"
            role="img"
            aria-label={`${downLabel} ${downValue}`}
          >
            {downPoints ? <polyline className="garden-widget-net-line garden-widget-net-line--down" points={downPoints} /> : null}
          </svg>
        </span>
      </footer>
    </section>
  );
}
