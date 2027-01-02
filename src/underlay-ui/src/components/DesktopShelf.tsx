import { useEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { FileImage, FileText, Files, Film, FolderOpen } from "lucide-react";
import { useUnderlayDesktop } from "@underlay/desktop/UnderlayDesktopContext";
import type { DesktopItem } from "@underlay/desktop/types";
import { storage } from "@underlay/lib/storage";
import { desktopSelection, toggleQuickLook } from "@underlay/lib/quicklookBridge";
import { useGardenWidgetLanguage } from "./useGardenWidgetLanguage";
import "./DesktopShelf.css";

const VISIBLE_KEY = "desktop.shelf.visible";
const ORDER_KEY = "desktop.shelf.order";

type FilterKey = "all" | "image" | "video" | "doc" | "other";

const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "gif", "bmp", "webp", "svg", "ico", "tif", "tiff", "avif", "heic"]);
const VIDEO_EXT = new Set(["mp4", "mkv", "mov", "avi", "webm", "m4v", "wmv", "flv"]);
const DOC_EXT = new Set(["pdf", "txt", "md", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "csv", "rtf", "json", "log", "rs", "ts", "tsx", "js", "py"]);

function extOf(path: string): string {
  const name = path.split(/[/\\]/).pop() || "";
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
}

function categoryOf(path: string): Exclude<FilterKey, "all"> {
  const ext = extOf(path);
  if (IMAGE_EXT.has(ext)) return "image";
  if (VIDEO_EXT.has(ext)) return "video";
  if (DOC_EXT.has(ext)) return "doc";
  return "other";
}

function displayName(item: DesktopItem): string {
  return (item.name || item.path.split(/[/\\]/).pop() || "").replace(/\.(lnk|url)$/i, "");
}

// 图片缩略图缓存（Rust image crate 处理 png/jpeg，其余回退原图/图标）
const thumbCache = new Map<string, string | null>();
const thumbPending = new Map<string, Promise<string | null>>();

function loadThumb(path: string): Promise<string | null> {
  if (thumbCache.has(path)) return Promise.resolve(thumbCache.get(path) ?? null);
  const pending = thumbPending.get(path);
  if (pending) return pending;
  const task = invoke<string | null>("quicklook_thumbnail", { path, maxSize: 240 })
    .then((value) => {
      thumbCache.set(path, value ?? null);
      return value ?? null;
    })
    .catch(() => null)
    .finally(() => {
      thumbPending.delete(path);
    });
  thumbPending.set(path, task);
  return task;
}

function ShelfCard({
  item,
  selected,
  onSelect,
  onOpen,
  onQuickLook,
  onDragStart,
  onDrop,
}: {
  item: DesktopItem;
  selected: boolean;
  onSelect: (item: DesktopItem) => void;
  onOpen: (item: DesktopItem) => void;
  onQuickLook: (item: DesktopItem) => void;
  onDragStart: (path: string) => void;
  onDrop: (path: string) => void;
}) {
  const category = categoryOf(item.path);
  const [thumb, setThumb] = useState<string | null>(() => thumbCache.get(item.path) ?? null);
  const [thumbFailed, setThumbFailed] = useState(false);

  useEffect(() => {
    if (category !== "image") return;
    let active = true;
    void loadThumb(item.path).then((value) => {
      if (active) setThumb(value);
    });
    return () => {
      active = false;
    };
  }, [category, item.path]);

  const src = thumb ?? (category === "image" ? convertFileSrc(item.path) : null);
  return (
    <div
      className={`desktop-shelf__card${selected ? " is-selected" : ""} desktop-shelf__card--${category}`}
      role="button"
      tabIndex={0}
      title={displayName(item)}
      data-shelf-path={item.path}
      draggable
      onClick={(event) => {
        event.stopPropagation();
        onSelect(item);
      }}
      onDoubleClick={(event) => {
        event.stopPropagation();
        onOpen(item);
      }}
      onAuxClick={(event) => {
        if (event.button !== 1) return;
        event.preventDefault();
        event.stopPropagation();
        onQuickLook(item);
      }}
      onDragStart={(event) => {
        onDragStart(item.path);
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", item.path);
      }}
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onDrop(item.path);
      }}
    >
      {src && !thumbFailed ? (
        <img
          className="desktop-shelf__thumb"
          src={src}
          alt=""
          draggable={false}
          onError={() => setThumbFailed(true)}
        />
      ) : item.icon_base64 ? (
        <img className="desktop-shelf__icon" src={`data:image/png;base64,${item.icon_base64}`} alt="" draggable={false} />
      ) : (
        <span className="desktop-shelf__placeholder" aria-hidden="true">
          {category === "image" ? <FileImage /> : category === "video" ? <Film /> : <FileText />}
        </span>
      )}
      <span className="desktop-shelf__name">{displayName(item)}</span>
    </div>
  );
}

/**
 * 桌面文件专区（可开关的画廊面板）：
 * 读取 underlay 现有桌面文件列表，图片/视频卡片化展示，分类筛选，点击选中、
 * 双击打开、中键 QuickLook、拖拽卡片重排（顺序存 `desktop.shelf.order`）。
 */
export function DesktopShelf() {
  const { allItems, openPath, refresh } = useUnderlayDesktop();
  const zh = useGardenWidgetLanguage();
  const [visible, setVisible] = useState(false);
  const [filter, setFilter] = useState<FilterKey>("all");
  const [order, setOrder] = useState<string[]>([]);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const dragPathRef = useRef<string | null>(null);

  useEffect(() => {
    storage.get(VISIBLE_KEY).then((value) => setVisible(value === "1")).catch(() => {});
    storage.get(ORDER_KEY).then((value) => {
      if (!value) return;
      try {
        const parsed: unknown = JSON.parse(value);
        if (Array.isArray(parsed)) setOrder(parsed.filter((entry): entry is string => typeof entry === "string"));
      } catch {
        // 忽略损坏的顺序缓存
      }
    }).catch(() => {});
  }, []);

  const files = useMemo(() => {
    const orderIndex = new Map(order.map((path, index) => [path, index]));
    const list = allItems.filter((item) => !item.is_dir && !/\.(lnk|url)$/i.test(item.path));
    return [...list].sort((a, b) => {
      const ai = orderIndex.get(a.path);
      const bi = orderIndex.get(b.path);
      if (ai !== undefined && bi !== undefined) return ai - bi;
      if (ai !== undefined) return -1;
      if (bi !== undefined) return 1;
      return displayName(a).localeCompare(displayName(b), "zh-CN");
    });
  }, [allItems, order]);

  const visibleFiles = useMemo(
    () => (filter === "all" ? files : files.filter((item) => categoryOf(item.path) === filter)),
    [files, filter]
  );

  const toggleVisible = () => {
    const next = !visible;
    setVisible(next);
    storage.set(VISIBLE_KEY, next ? "1" : "0").catch(() => {});
  };

  const selectItem = (item: DesktopItem) => {
    desktopSelection.path = item.path;
    setSelectedPath(item.path);
  };

  const openItem = (item: DesktopItem) => {
    void openPath(item.path);
  };

  const quickLookItem = (item: DesktopItem) => {
    desktopSelection.path = item.path;
    setSelectedPath(item.path);
    toggleQuickLook(item.path);
  };

  const handleDropOn = (targetPath: string) => {
    const dragged = dragPathRef.current;
    dragPathRef.current = null;
    if (!dragged || dragged === targetPath) return;
    const base = files.map((item) => item.path);
    const from = base.indexOf(dragged);
    const to = base.indexOf(targetPath);
    if (from < 0 || to < 0) return;
    const next = [...base];
    next.splice(from, 1);
    next.splice(to, 0, dragged);
    setOrder(next);
    storage.set(ORDER_KEY, JSON.stringify(next)).catch(() => {});
  };

  const filters: Array<{ key: FilterKey; label: string }> = [
    { key: "all", label: zh ? "全部" : "All" },
    { key: "image", label: zh ? "图片" : "Images" },
    { key: "video", label: zh ? "视频" : "Videos" },
    { key: "doc", label: zh ? "文档" : "Docs" },
    { key: "other", label: zh ? "其他" : "Other" },
  ];

  return (
    <>
      <button
        type="button"
        className={`desktop-shelf__toggle no-drag${visible ? " is-active" : ""}`}
        aria-pressed={visible}
        title={zh ? "桌面文件专区" : "Desktop file shelf"}
        onClick={(event) => {
          event.stopPropagation();
          toggleVisible();
        }}
      >
        <Files aria-hidden="true" />
        <span>{zh ? "文件专区" : "Files"}</span>
      </button>
      {visible && (
        <aside
          className="desktop-shelf no-drag"
          aria-label={zh ? "桌面文件专区" : "Desktop file shelf"}
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
        >
          <header className="desktop-shelf__head">
            <strong>{zh ? "桌面文件" : "Desktop files"}</strong>
            <small>{visibleFiles.length}</small>
            <button
              type="button"
              className="desktop-shelf__refresh"
              title={zh ? "刷新" : "Refresh"}
              aria-label={zh ? "刷新" : "Refresh"}
              onClick={() => void refresh(true)}
            >
              <FolderOpen aria-hidden="true" />
            </button>
          </header>
          <div className="desktop-shelf__filters" role="tablist" aria-label={zh ? "分类筛选" : "Filter"}>
            {filters.map((entry) => (
              <button
                key={entry.key}
                type="button"
                role="tab"
                aria-selected={filter === entry.key}
                className={filter === entry.key ? "is-active" : undefined}
                onClick={() => setFilter(entry.key)}
              >
                {entry.label}
              </button>
            ))}
          </div>
          {visibleFiles.length === 0 ? (
            <div className="desktop-shelf__empty">{zh ? "暂无桌面文件" : "No desktop files"}</div>
          ) : (
            <div className="desktop-shelf__grid">
              {visibleFiles.map((item) => (
                <ShelfCard
                  key={item.path}
                  item={item}
                  selected={selectedPath === item.path || desktopSelection.path === item.path}
                  onSelect={selectItem}
                  onOpen={openItem}
                  onQuickLook={quickLookItem}
                  onDragStart={(path) => {
                    dragPathRef.current = path;
                  }}
                  onDrop={handleDropOn}
                />
              ))}
            </div>
          )}
        </aside>
      )}
    </>
  );
}
