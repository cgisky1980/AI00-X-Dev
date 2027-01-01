import { useCallback, useEffect, useRef, useState } from "react";
import { CloudSun, Droplets, Wind } from "lucide-react";
import { getAi00sInternalToken } from "@ai00-x/shared";
import { storage } from "@underlay/lib/storage";
import { useGardenWidgetLanguage } from "../useGardenWidgetLanguage";
import { WidgetFrame, type DesktopWidgetProps } from "./WidgetFrame";

const CITY_KEY = "desktop.widgets.weatherCity";
const DEFAULT_CITY = "北京";
const REFRESH_MS = 10 * 60_000;

interface WeatherDaily {
  date?: string;
  description?: string;
  min?: number | null;
  max?: number | null;
}

interface WeatherPayload {
  place?: string;
  current?: {
    temperature?: number | null;
    apparent?: number | null;
    humidity?: number | null;
    wind?: number | null;
    description?: string | null;
  };
  daily?: WeatherDaily[];
}

async function fetchWeather(city: string): Promise<WeatherPayload | null> {
  const base = import.meta.env.DEV ? "http://127.0.0.1:2100" : window.location.origin;
  try {
    const token = await getAi00sInternalToken();
    const response = await fetch(`${base}/ai00-internal/weather`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Ai00-Internal-Token": token },
      body: JSON.stringify({ city }),
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) return null;
    return (await response.json()) as WeatherPayload;
  } catch {
    return null;
  }
}

function formatTemp(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value) ? `${Math.round(value)}°` : "--°";
}

export function WidgetWeather({ w, h, onResize }: DesktopWidgetProps) {
  const zh = useGardenWidgetLanguage();
  const [city, setCity] = useState(DEFAULT_CITY);
  const [draft, setDraft] = useState(DEFAULT_CITY);
  const [weather, setWeather] = useState<WeatherPayload | null>(null);
  const [failed, setFailed] = useState(false);
  const cityRef = useRef(city);
  cityRef.current = city;

  useEffect(() => {
    let active = true;
    storage.get(CITY_KEY).then((raw) => {
      const value = (raw ?? "").trim();
      if (!active || !value) return;
      setCity(value);
      setDraft(value);
    }).catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const load = useCallback((target: string) => {
    const value = target.trim();
    if (!value) return;
    void fetchWeather(value).then((data) => {
      if (cityRef.current !== value) return;
      setWeather(data);
      setFailed(!data);
    });
  }, []);

  useEffect(() => {
    setWeather(null);
    setFailed(false);
    load(city);
    const timer = setInterval(() => load(city), REFRESH_MS);
    return () => clearInterval(timer);
  }, [city, load]);

  const saveCity = () => {
    const value = draft.trim() || DEFAULT_CITY;
    setDraft(value);
    setCity(value);
    storage.set(CITY_KEY, value).catch(() => {});
  };

  const current = weather?.current;
  const daily = (weather?.daily ?? []).slice(0, 3);

  const controls = (
    <span className="dw-weather__city-form">
      <input
        type="text"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            saveCity();
          }
        }}
        placeholder={zh ? "城市" : "City"}
        aria-label={zh ? "天气城市" : "Weather city"}
      />
      <button type="button" onClick={saveCity}>{zh ? "保存" : "Save"}</button>
    </span>
  );

  return (
    <WidgetFrame
      title={zh ? "天气" : "Weather"}
      subtitle={weather?.place}
      icon={CloudSun}
      controls={controls}
      w={w}
      h={h}
      onResize={onResize}
    >
      <div className="dw-weather">
        {weather && current ? (
          <>
            <div className="dw-weather__now">
              <strong>{formatTemp(current.temperature)}</strong>
              <div className="dw-weather__now-meta">
                <span>{current.description ?? "--"}</span>
                <small>{zh ? "体感" : "Feels"} {formatTemp(current.apparent)}</small>
              </div>
            </div>
            <div className="dw-weather__details">
              {typeof current.humidity === "number" ? (
                <span><Droplets aria-hidden="true" />{Math.round(current.humidity)}%</span>
              ) : null}
              {typeof current.wind === "number" ? (
                <span><Wind aria-hidden="true" />{Math.round(current.wind)} km/h</span>
              ) : null}
            </div>
            {daily.length > 0 ? (
              <ul className="dw-weather__daily">
                {daily.map((day, index) => (
                  <li key={day.date ?? index}>
                    <span>{index === 0 ? (zh ? "今天" : "Today") : index === 1 ? (zh ? "明天" : "Tomorrow") : (zh ? "后天" : "Day 3")}</span>
                    <small>{day.description ?? ""}</small>
                    <b>{formatTemp(day.min)} / {formatTemp(day.max)}</b>
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        ) : (
          <div className="dw-widget-empty">
            {failed ? (zh ? "无法获取天气（双击输入城市）" : "Weather unavailable (double-click to set city)") : (zh ? "加载中…" : "Loading…")}
          </div>
        )}
      </div>
    </WidgetFrame>
  );
}
