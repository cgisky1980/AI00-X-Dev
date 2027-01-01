import { useState } from "react";
import { Plus, Puzzle } from "lucide-react";
import { useUnderlayDesktop } from "@underlay/desktop/UnderlayDesktopContext";
import { DESKTOP_WIDGETS } from "@underlay/components/widgets";
import { useGardenWidgetLanguage } from "./useGardenWidgetLanguage";
import "./WidgetGallery.css";

/**
 * 桌面小组件画廊（右上角「小组件」按钮展开）。
 *
 * 注意：underlay 的 GridDesktop 外壳是 `pointer-events: none`（让桌面空白区域
 * 透传），所以不能只靠「右键桌面空白」触发组件画廊；这里提供常驻可见的按钮入口。
 */
export function WidgetGallery() {
  const { gridItems, addToGrid } = useUnderlayDesktop();
  const zh = useGardenWidgetLanguage();
  const [open, setOpen] = useState(false);

  const existing = new Set(gridItems.map((item) => item.path));

  return (
    <>
      <button
        type="button"
        className={`desktop-widgets__toggle no-drag${open ? " is-active" : ""}`}
        aria-pressed={open}
        title={zh ? "桌面小组件" : "Desktop widgets"}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((value) => !value);
        }}
      >
        <Puzzle aria-hidden="true" />
        <span>{zh ? "小组件" : "Widgets"}</span>
      </button>
      {open && (
        <aside
          className="desktop-widgets no-drag"
          aria-label={zh ? "添加小组件" : "Add widget"}
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
        >
          <header className="desktop-widgets__head">
            <strong>{zh ? "添加小组件" : "Add widget"}</strong>
          </header>
          <ul className="desktop-widgets__list">
            {DESKTOP_WIDGETS.map((def) => {
              const Icon = def.icon;
              const added = existing.has(def.path);
              return (
                <li key={def.path}>
                  <button
                    type="button"
                    className="desktop-widgets__item"
                    disabled={added}
                    onClick={() => {
                      addToGrid(def.path, undefined, { kind: "widget", w: def.defaultW, h: def.defaultH });
                    }}
                  >
                    <span className="desktop-widgets__icon">
                      <Icon aria-hidden="true" />
                    </span>
                    <span className="desktop-widgets__label">
                      <b>{zh ? def.label : def.labelEn}</b>
                      <small>{added ? (zh ? "已在桌面" : "On desktop") : `${def.defaultW}×${def.defaultH}`}</small>
                    </span>
                    {!added && <Plus className="desktop-widgets__plus" aria-hidden="true" />}
                  </button>
                </li>
              );
            })}
          </ul>
        </aside>
      )}
    </>
  );
}
