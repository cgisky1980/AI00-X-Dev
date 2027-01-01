import { useEffect, useRef, useState } from "react";
import { StickyNote } from "lucide-react";
import { storage } from "@underlay/lib/storage";
import { useGardenWidgetLanguage } from "../useGardenWidgetLanguage";
import { WidgetFrame, type DesktopWidgetProps } from "./WidgetFrame";

const NOTE_KEY = "desktop.widgets.fridgeNote";
const SAVE_DEBOUNCE_MS = 400;

/** 冰箱贴便签：随写随存的轻量桌面便签（持久化到 kv pref）。 */
export function WidgetNotes({ w, h, onResize }: DesktopWidgetProps) {
  const zh = useGardenWidgetLanguage();
  const [text, setText] = useState("");
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let active = true;
    storage.get(NOTE_KEY).then((value) => {
      if (active && value) setText(value);
    }).catch(() => {});
    return () => {
      active = false;
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const update = (value: string) => {
    setText(value);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      storage.set(NOTE_KEY, value).catch(() => {});
    }, SAVE_DEBOUNCE_MS);
  };

  return (
    <WidgetFrame
      title={zh ? "冰箱贴" : "Note"}
      icon={StickyNote}
      w={w}
      h={h}
      onResize={onResize}
    >
      <textarea
        className="dw-notes__input no-drag"
        value={text}
        onChange={(event) => update(event.target.value)}
        placeholder={zh ? "记一条便签…" : "Write a note…"}
        aria-label={zh ? "冰箱贴便签" : "Fridge note"}
        spellCheck={false}
      />
    </WidgetFrame>
  );
}
