import { useEffect, useState } from "react";

/** 桌面小组件共用时钟：按固定间隔返回当前时间（默认 1 秒）。 */
export function useWidgetNow(intervalMs = 1000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}
