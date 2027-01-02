import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@ai00-x/design-system/react';
import {
  Bookmark,
  Check,
  Code2,
  Columns2,
  Download,
  FileText,
  Folder,
  HardDrive,
  Home,
  Image,
  Layers,
  Monitor,
  Music,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Pin,
  Plus,
  Settings,
  Star,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import { useI18n } from '@/infrastructure/i18n';
import * as actions from '../actions';
import { basename, fbApi, formatBytes, pathKey, resolvePlaces, type PlaceInfo } from '../api';
import { getInternalDrag, setInternalDrag } from '../dragState';
import { useFilesWindowStore } from '../store';
import type { Favorite } from '../types';
import { FolderTree } from './FolderTree';

const FAVORITE_ICONS: Record<string, typeof Star> = {
  folder: Folder,
  star: Star,
  home: Home,
  code: Code2,
  image: Image,
  bookmark: Bookmark,
};
const FAVORITE_ICON_KEYS = ['folder', 'star', 'home', 'code', 'image', 'bookmark'] as const;

const PLACE_ICONS: Record<PlaceInfo['id'], typeof Home> = {
  home: Home,
  desktop: Monitor,
  downloads: Download,
  documents: FileText,
  pictures: Image,
  music: Music,
  videos: Video,
};

let favoriteDragPath: string | null = null;
let tabDragId: string | null = null;

interface FavoriteEditing {
  path: string;
  field: 'name' | 'group';
  value: string;
}

export function Sidebar() {
  const { t } = useI18n('files-window');
  const tabs = useFilesWindowStore((state) => state.tabs);
  const leftId = useFilesWindowStore((state) => state.leftId);
  const rightId = useFilesWindowStore((state) => state.rightId);
  const activeSide = useFilesWindowStore((state) => state.activeSide);
  const favorites = useFilesWindowStore((state) => state.favorites);
  const workspaces = useFilesWindowStore((state) => state.workspaces);
  const startupWorkspaceId = useFilesWindowStore((state) => state.startupWorkspaceId);
  const settings = useFilesWindowStore((state) => state.settings);
  const collapsed = settings.sidebarCollapsed;
  const [peek, setPeek] = useState(false);
  const suppressPeekRef = useRef(false);
  const [places, setPlaces] = useState<PlaceInfo[]>([]);
  const [drives, setDrives] = useState<Awaited<ReturnType<typeof fbApi.drives>>>([]);
  const [drivesError, setDrivesError] = useState(false);
  const [editing, setEditing] = useState<FavoriteEditing | null>(null);
  const [tabEditingId, setTabEditingId] = useState<string | null>(null);
  const [tabEditingValue, setTabEditingValue] = useState('');
  const [wsEditingId, setWsEditingId] = useState<string | null>(null);
  const [wsEditingValue, setWsEditingValue] = useState('');
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!collapsed) setPeek(false);
  }, [collapsed]);

  useEffect(() => {
    let live = true;
    resolvePlaces()
      .then((result) => {
        if (live) setPlaces(result);
      })
      .catch(() => {});
    fbApi
      .drives()
      .then((result) => {
        if (live) setDrives(result);
      })
      .catch(() => {
        if (live) setDrivesError(true);
      });
    return () => {
      live = false;
    };
  }, []);

  const activeTabId = activeSide === 'right' && rightId ? rightId : leftId;
  const activeTab = tabs.find((tab) => tab.id === activeTabId);
  const activePath = activeTab?.path ?? '';
  const activeKey = pathKey(activePath);

  const favoriteKeys = useMemo(() => new Set(favorites.map((item) => pathKey(item.path))), [favorites]);
  const groups = useMemo(() => {
    const names: string[] = [];
    for (const favorite of favorites) {
      const group = favorite.group?.trim();
      if (group && !names.includes(group)) names.push(group);
    }
    return names;
  }, [favorites]);

  const ungrouped = useMemo(() => favorites.filter((item) => !item.group?.trim()), [favorites]);

  const dropHandlers = (targetDir: string) => ({
    'data-fb-drop-target': targetDir,
    onDragOver: (event: React.DragEvent) => {
      const drag = getInternalDrag();
      if (!drag || drag.sourceDir === targetDir) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = event.ctrlKey ? 'copy' : 'move';
    },
    onDrop: (event: React.DragEvent) => {
      const drag = getInternalDrag();
      if (!drag || drag.sourceDir === targetDir) return;
      event.preventDefault();
      event.stopPropagation();
      setInternalDrag(null);
      void actions.startTransfer(event.ctrlKey ? 'copy' : 'move', drag.paths, targetDir);
    },
  });

  const commitEditing = () => {
    if (!editing) return;
    const store = useFilesWindowStore.getState();
    const value = editing.value.trim();
    if (editing.field === 'name') {
      if (value) store.updateFavorite(editing.path, { name: value });
    } else {
      store.updateFavorite(editing.path, { group: value || undefined });
    }
    setEditing(null);
  };

  const startTabRename = (id: string, currentTitle: string) => {
    setTabEditingId(id);
    setTabEditingValue(currentTitle);
  };

  const commitTabRename = (id: string) => {
    const value = tabEditingValue.trim();
    useFilesWindowStore.getState().setTabTitle(id, value || undefined);
    setTabEditingId(null);
  };

  const collectCurrentPaths = (): string[] => {
    const state = useFilesWindowStore.getState();
    const ordered = [state.leftId, state.rightId, ...state.tabs.map((tab) => tab.id)].filter(
      (id): id is string => Boolean(id)
    );
    const seen = new Set<string>();
    const paths: string[] = [];
    for (const id of ordered) {
      const tab = state.tabs.find((item) => item.id === id);
      if (!tab || !tab.path || seen.has(tab.path)) continue;
      seen.add(tab.path);
      paths.push(tab.path);
    }
    return paths;
  };

  const commitWsRename = (id: string) => {
    const value = wsEditingValue.trim();
    if (value) useFilesWindowStore.getState().updateWorkspace(id, { name: value });
    setWsEditingId(null);
  };

  const saveWorkspace = () => {
    const name = t('sidebar.defaultWorkspaceName', { n: workspaces.length + 1 });
    const id = useFilesWindowStore.getState().saveWorkspaceFromTabs(name);
    if (id) {
      setWsEditingId(id);
      setWsEditingValue(name);
    }
  };

  const renderFavoriteRow = (favorite: Favorite) => {
    const isEditingName = editing?.path === favorite.path && editing.field === 'name';
    const isEditingGroup = editing?.path === favorite.path && editing.field === 'group';
    const FavoriteIcon = (favorite.icon && FAVORITE_ICONS[favorite.icon]) || Star;
    return (
      <ContextMenu key={favorite.path}>
        <ContextMenuTrigger asChild>
          <div
            className={`fb-sidebar__row fb-fav-row${pathKey(favorite.path) === activeKey ? ' is-current' : ''}`}
            draggable={!isEditingName && !isEditingGroup}
            onDragStart={(event) => {
              favoriteDragPath = favorite.path;
              event.dataTransfer.effectAllowed = 'move';
              event.dataTransfer.setData('application/x-ai00x-fav', favorite.path);
            }}
            onDragEnd={() => {
              favoriteDragPath = null;
            }}
            onDragOver={(event) => {
              const drag = getInternalDrag();
              if (drag && drag.sourceDir !== favorite.path) {
                event.preventDefault();
                event.dataTransfer.dropEffect = event.ctrlKey ? 'copy' : 'move';
                return;
              }
              if (favoriteDragPath && favoriteDragPath !== favorite.path) {
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
              }
            }}
            onDrop={(event) => {
              const drag = getInternalDrag();
              if (drag && drag.sourceDir !== favorite.path) {
                event.preventDefault();
                event.stopPropagation();
                setInternalDrag(null);
                void actions.startTransfer(event.ctrlKey ? 'copy' : 'move', drag.paths, favorite.path);
                return;
              }
              if (favoriteDragPath && favoriteDragPath !== favorite.path) {
                event.preventDefault();
                event.stopPropagation();
                useFilesWindowStore.getState().reorderFavorites(favoriteDragPath, favorite.path);
                favoriteDragPath = null;
              }
            }}
            data-fb-drop-target={favorite.path}
          >
            {isEditingName || isEditingGroup ? (
              <input
                className="fb-input fb-sidebar__edit"
                autoFocus
                value={editing?.value ?? ''}
                placeholder={isEditingGroup ? t('sidebar.newGroup') : t('sidebar.renameFavorite')}
                onChange={(event) =>
                  setEditing((previous) => (previous ? { ...previous, value: event.target.value } : previous))
                }
                onBlur={commitEditing}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    commitEditing();
                  } else if (event.key === 'Escape') {
                    event.preventDefault();
                    setEditing(null);
                  }
                }}
              />
            ) : (
              <>
                <button
                  type="button"
                  className="fb-sidebar__row-main"
                  title={favorite.group ? `${favorite.path} · ${favorite.group}` : favorite.path}
                  onClick={() => actions.navigateActive(favorite.path)}
                  onDoubleClick={() => setEditing({ path: favorite.path, field: 'name', value: favorite.name })}
                >
                  <FavoriteIcon size={14} className="fb-sidebar__icon" />
                  <span>{favorite.name}</span>
                </button>
                <button
                  type="button"
                  className="fb-iconbtn fb-sidebar__h-btn"
                  title={t('sidebar.removeFavorite')}
                  aria-label={t('sidebar.removeFavorite')}
                  onClick={() => useFilesWindowStore.getState().removeFavorite(favorite.path)}
                >
                  <X size={12} />
                </button>
              </>
            )}
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem
            onSelect={() => setEditing({ path: favorite.path, field: 'name', value: favorite.name })}
          >
            {t('sidebar.renameFavorite')}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuLabel>{t('sidebar.favoriteIcon')}</ContextMenuLabel>
          {FAVORITE_ICON_KEYS.map((key) => {
            const Icon = FAVORITE_ICONS[key];
            return (
              <ContextMenuItem
                key={key}
                onSelect={() =>
                  useFilesWindowStore.getState().updateFavorite(favorite.path, { icon: key })
                }
              >
                <span className="fb-menu__check">
                  {favorite.icon === key && <Check size={13} />}
                </span>
                <Icon size={14} />
                <span>{t(`sidebar.icons.${key}`)}</span>
              </ContextMenuItem>
            );
          })}
          <ContextMenuSeparator />
          <ContextMenuItem
            onSelect={() => useFilesWindowStore.getState().updateFavorite(favorite.path, { group: undefined })}
          >
            {t('sidebar.ungrouped')}
          </ContextMenuItem>
          {groups.map((group) => (
            <ContextMenuItem
              key={group}
              onSelect={() => useFilesWindowStore.getState().updateFavorite(favorite.path, { group })}
            >
              {group}
            </ContextMenuItem>
          ))}
          <ContextMenuItem
            onSelect={() => setEditing({ path: favorite.path, field: 'group', value: favorite.group ?? '' })}
          >
            {t('sidebar.newGroup')}…
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={() => useFilesWindowStore.getState().removeFavorite(favorite.path)}>
            {t('sidebar.removeFavorite')}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    );
  };

  if (collapsed && !peek) {
    return (
      <nav
        className="fb-sidebar fb-sidebar--rail"
        aria-label={t('title')}
        data-fb-region="sidebar"
        onMouseEnter={() => {
          if (suppressPeekRef.current) {
            suppressPeekRef.current = false;
            return;
          }
          setPeek(true);
        }}
      >
        <button
          type="button"
          className="fb-iconbtn"
          title={t('sidebar.expand')}
          aria-label={t('sidebar.expand')}
          onClick={() => actions.toggleSidebar()}
        >
          <PanelLeftOpen size={16} />
        </button>
        <button
          type="button"
          className="fb-iconbtn"
          title={t('sidebar.newTab')}
          aria-label={t('sidebar.newTab')}
          onClick={() => actions.newTabHere()}
        >
          <Plus size={16} />
        </button>
        <span className="fb-sidebar__rail-sep" />
        <button
          type="button"
          className="fb-iconbtn"
          title={t('sidebar.home')}
          aria-label={t('sidebar.home')}
          onClick={() => actions.navigateHome()}
        >
          <Home size={16} />
        </button>
        {places.map((place) => {
          const Icon = PLACE_ICONS[place.id];
          return (
            <button
              key={place.id}
              type="button"
              className="fb-iconbtn"
              title={t(`places.${place.id}`)}
              aria-label={t(`places.${place.id}`)}
              onClick={() => actions.navigateActive(place.path)}
            >
              <Icon size={16} />
            </button>
          );
        })}
        {drives.map((drive) => (
          <button
            key={drive.path}
            type="button"
            className="fb-iconbtn"
            title={`${drive.label || t(`driveKind.${drive.kind}`)} (${drive.path})`}
            aria-label={drive.path}
            onClick={() => actions.navigateActive(drive.path)}
          >
            <HardDrive size={16} />
          </button>
        ))}
        <span className="fb-sidebar__rail-sep" />
        <button
          type="button"
          className="fb-iconbtn"
          title={t('sidebar.recycleBin')}
          aria-label={t('sidebar.recycleBin')}
          onClick={() => actions.openRecycleBinPage()}
        >
          <Trash2 size={16} />
        </button>
        <button
          type="button"
          className="fb-iconbtn"
          title={t('sidebar.settings')}
          aria-label={t('sidebar.settings')}
          onClick={() => actions.openSettings()}
        >
          <Settings size={16} />
        </button>
      </nav>
    );
  }

  return (
    <nav
      className={`fb-sidebar${collapsed ? ' fb-sidebar--peek' : ''}`}
      style={{ width: settings.sidebarWidth }}
      aria-label={t('title')}
      data-fb-region="sidebar"
      onMouseLeave={() => {
        if (!collapsed) return;
        suppressPeekRef.current = true;
        setPeek(false);
      }}
      onClickCapture={() => {
        if (!collapsed) return;
        suppressPeekRef.current = true;
        setPeek(false);
      }}
    >
      <div className="fb-sidebar__top">
        <div className="fb-sidebar__actions">
          <button
            type="button"
            className="fb-iconbtn"
            title={t('sidebar.newTab')}
            aria-label={t('sidebar.newTab')}
            onClick={() => actions.newTabHere()}
          >
            <Plus size={16} />
          </button>
          <button
            type="button"
            className="fb-iconbtn"
            aria-pressed={rightId != null}
            title={t('sidebar.split')}
            aria-label={t('sidebar.split')}
            onClick={() => actions.toggleSplit()}
          >
            <Columns2 size={16} />
          </button>
          <button
            type="button"
            className="fb-iconbtn"
            title={t('sidebar.settings')}
            aria-label={t('sidebar.settings')}
            onClick={() => actions.openSettings()}
          >
            <Settings size={16} />
          </button>
          <button
            type="button"
            className="fb-iconbtn fb-sidebar__collapse"
            title={t('sidebar.collapse')}
            aria-label={t('sidebar.collapse')}
            onClick={() => actions.toggleSidebar()}
          >
            <PanelLeftClose size={16} />
          </button>
        </div>

        <h3>{t('sidebar.tabs')}</h3>
        <div className="fb-sidebar__list">
          {tabs.map((tab) => {
            const isActive = tab.id === activeTabId;
            const isEditing = tabEditingId === tab.id;
            return (
              <div
                key={tab.id}
                className={`fb-tab${isActive ? ' is-active' : ''}`}
                draggable={!isEditing}
                onDragStart={(event) => {
                  tabDragId = tab.id;
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('application/x-ai00x-tab', tab.id);
                }}
                onDragEnd={() => {
                  tabDragId = null;
                }}
                onDragOver={(event) => {
                  const drag = getInternalDrag();
                  if (drag && drag.sourceDir !== tab.path) {
                    event.preventDefault();
                    event.dataTransfer.dropEffect = event.ctrlKey ? 'copy' : 'move';
                    return;
                  }
                  if (tabDragId && tabDragId !== tab.id) {
                    event.preventDefault();
                    event.dataTransfer.dropEffect = 'move';
                  }
                }}
                onDrop={(event) => {
                  const drag = getInternalDrag();
                  if (drag && drag.sourceDir !== tab.path) {
                    event.preventDefault();
                    event.stopPropagation();
                    setInternalDrag(null);
                    void actions.startTransfer(event.ctrlKey ? 'copy' : 'move', drag.paths, tab.path);
                    return;
                  }
                  if (tabDragId && tabDragId !== tab.id) {
                    event.preventDefault();
                    event.stopPropagation();
                    useFilesWindowStore.getState().reorderTabs(tabDragId, tab.id);
                    tabDragId = null;
                  }
                }}
                data-fb-drop-target={tab.path}
              >
                {isEditing ? (
                  <input
                    className="fb-input fb-sidebar__edit"
                    autoFocus
                    value={tabEditingValue}
                    onChange={(event) => setTabEditingValue(event.target.value)}
                    onBlur={() => commitTabRename(tab.id)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        commitTabRename(tab.id);
                      } else if (event.key === 'Escape') {
                        event.preventDefault();
                        setTabEditingId(null);
                      }
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    className="fb-tab__main"
                    title={tab.path || t('pathBar.empty')}
                    onClick={() => useFilesWindowStore.getState().activateTab(tab.id)}
                    onDoubleClick={() =>
                      startTabRename(tab.id, tab.title || basename(tab.path) || t('pathBar.empty'))
                    }
                    onAuxClick={(event) => {
                      if (event.button === 1) {
                        event.preventDefault();
                        useFilesWindowStore.getState().closeTab(tab.id);
                      }
                    }}
                  >
                    <Folder size={14} className="fb-entry-icon fb-entry-icon--folder" />
                    <span className="fb-tab__label">{tab.title || basename(tab.path) || t('pathBar.empty')}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="fb-iconbtn fb-tab__btn"
                  title={tab.pinned ? t('sidebar.unpinTab') : t('sidebar.pinTab')}
                  aria-label={tab.pinned ? t('sidebar.unpinTab') : t('sidebar.pinTab')}
                  onClick={() => useFilesWindowStore.getState().setTabPinned(tab.id, !tab.pinned)}
                >
                  <Pin size={12} className={tab.pinned ? 'fb-tab__pin--on' : undefined} />
                </button>
                {tabs.length > 1 && !tab.pinned && (
                  <button
                    type="button"
                    className="fb-iconbtn fb-tab__btn"
                    title={t('sidebar.closeTab')}
                    aria-label={t('sidebar.closeTab')}
                    onClick={() => useFilesWindowStore.getState().closeTab(tab.id)}
                  >
                    <X size={12} />
                  </button>
                )}
              </div>
            );
          })}
        </div>

        <h3>
          <span>{t('sidebar.workspaces')}</span>
          <button
            type="button"
            className="fb-iconbtn fb-sidebar__h-btn"
            title={t('sidebar.saveWorkspace')}
            aria-label={t('sidebar.saveWorkspace')}
            onClick={saveWorkspace}
          >
            <Plus size={13} />
          </button>
        </h3>
        <div className="fb-sidebar__list">
          {workspaces.length === 0 ? (
            <span className="fb-sidebar__hint">{t('sidebar.noWorkspaces')}</span>
          ) : (
            workspaces.map((workspace) => {
              const isEditing = wsEditingId === workspace.id;
              return (
                <ContextMenu key={workspace.id}>
                  <ContextMenuTrigger asChild>
                    <div className="fb-sidebar__row fb-ws-row">
                      {isEditing ? (
                        <input
                          className="fb-input fb-sidebar__edit"
                          autoFocus
                          value={wsEditingValue}
                          placeholder={t('sidebar.renameWorkspace')}
                          onChange={(event) => setWsEditingValue(event.target.value)}
                          onBlur={() => commitWsRename(workspace.id)}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') {
                              event.preventDefault();
                              commitWsRename(workspace.id);
                            } else if (event.key === 'Escape') {
                              event.preventDefault();
                              setWsEditingId(null);
                            }
                          }}
                        />
                      ) : (
                        <>
                          <button
                            type="button"
                            className="fb-sidebar__row-main"
                            title={workspace.paths.join('\n')}
                            onClick={() => useFilesWindowStore.getState().openWorkspace(workspace.id)}
                            onDoubleClick={() => {
                              setWsEditingId(workspace.id);
                              setWsEditingValue(workspace.name);
                            }}
                          >
                            <Layers size={14} className="fb-sidebar__icon" />
                            <span>{workspace.name}</span>
                            {startupWorkspaceId === workspace.id && (
                              <Pin
                                size={11}
                                className="fb-sidebar__ws-pin"
                                aria-label={t('sidebar.startupWorkspace')}
                              />
                            )}
                          </button>
                          <button
                            type="button"
                            className="fb-iconbtn fb-sidebar__h-btn"
                            title={t('sidebar.removeWorkspace')}
                            aria-label={t('sidebar.removeWorkspace')}
                            onClick={() => useFilesWindowStore.getState().removeWorkspace(workspace.id)}
                          >
                            <X size={12} />
                          </button>
                        </>
                      )}
                    </div>
                  </ContextMenuTrigger>
                  <ContextMenuContent>
                    <ContextMenuItem
                      onSelect={() => {
                        setWsEditingId(workspace.id);
                        setWsEditingValue(workspace.name);
                      }}
                    >
                      {t('sidebar.renameWorkspace')}
                    </ContextMenuItem>
                    <ContextMenuItem
                      onSelect={() => {
                        const paths = collectCurrentPaths();
                        if (paths.length > 0) {
                          useFilesWindowStore.getState().updateWorkspace(workspace.id, { paths });
                        }
                      }}
                    >
                      {t('sidebar.updateWorkspace')}
                    </ContextMenuItem>
                    <ContextMenuSeparator />
                    <ContextMenuItem
                      onSelect={() =>
                        useFilesWindowStore
                          .getState()
                          .setStartupWorkspace(startupWorkspaceId === workspace.id ? null : workspace.id)
                      }
                    >
                      {startupWorkspaceId === workspace.id
                        ? t('sidebar.cancelStartupWorkspace')
                        : t('sidebar.startupWorkspace')}
                    </ContextMenuItem>
                    <ContextMenuSeparator />
                    <ContextMenuItem
                      onSelect={() => useFilesWindowStore.getState().removeWorkspace(workspace.id)}
                    >
                      {t('sidebar.removeWorkspace')}
                    </ContextMenuItem>
                  </ContextMenuContent>
                </ContextMenu>
              );
            })
          )}
        </div>

        <h3>
          <span>{t('sidebar.favorites')}</span>
          <button
            type="button"
            className="fb-iconbtn fb-sidebar__h-btn"
            title={t('sidebar.addFavorite')}
            aria-label={t('sidebar.addFavorite')}
            onClick={() => actions.addFavoriteCurrent()}
          >
            <Star size={13} />
          </button>
        </h3>
        <div className="fb-sidebar__list">
          {favorites.length === 0 ? (
            <span className="fb-sidebar__hint">{t('sidebar.addFavorite')}</span>
          ) : (
            <>
              {ungrouped.map(renderFavoriteRow)}
              {groups.map((group) => {
                const isCollapsed = collapsedGroups.has(group);
                const items = favorites.filter((item) => item.group?.trim() === group);
                return (
                  <div key={`group-${group}`} className="fb-fav-group">
                    <button
                      type="button"
                      className="fb-fav-group__head"
                      onClick={() =>
                        setCollapsedGroups((previous) => {
                          const next = new Set(previous);
                          if (next.has(group)) next.delete(group);
                          else next.add(group);
                          return next;
                        })
                      }
                    >
                      <span>{group}</span>
                      <small>{items.length}</small>
                    </button>
                    {!isCollapsed && items.map(renderFavoriteRow)}
                  </div>
                );
              })}
            </>
          )}
        </div>

        <h3>{t('sidebar.places')}</h3>
        <div className="fb-sidebar__list">
          <button
            type="button"
            className={`fb-sidebar__row-main fb-sidebar__place${activePath === '' ? ' is-current' : ''}`}
            title={t('home.title')}
            onClick={() => actions.navigateHome()}
          >
            <Home size={14} className="fb-sidebar__icon" />
            <span>{t('sidebar.home')}</span>
          </button>
          {places.map((place) => {
            const Icon = PLACE_ICONS[place.id];
            return (
              <button
                key={place.id}
                type="button"
                className={`fb-sidebar__row-main fb-sidebar__place${pathKey(place.path) === activeKey ? ' is-current' : ''}`}
                title={place.path}
                onClick={() => actions.navigateActive(place.path)}
                {...dropHandlers(place.path)}
              >
                <Icon size={14} className="fb-sidebar__icon" />
                <span>{t(`places.${place.id}`)}</span>
              </button>
            );
          })}
        </div>

        {settings.showTree && (
          <>
            <h3>{t('sidebar.tree')}</h3>
            <FolderTree activePath={activePath} onNavigate={actions.navigateActive} />
          </>
        )}

        <h3>{t('sidebar.drives')}</h3>
        <div className="fb-sidebar__list">
          {drivesError && <span className="fb-sidebar__hint">{t('driveNotReady')}</span>}
          {drives.map((drive) => {
            const label = drive.label || t(`driveKind.${drive.kind}`);
            const used = drive.totalBytes > 0 ? drive.totalBytes - drive.freeBytes : 0;
            const percent = drive.totalBytes > 0 ? Math.min(100, Math.round((used / drive.totalBytes) * 100)) : 0;
            return (
              <button
                key={drive.path}
                type="button"
                className={`fb-drive${pathKey(drive.path) === activeKey ? ' is-current' : ''}`}
                title={drive.path}
                onClick={() => actions.navigateActive(drive.path)}
                {...dropHandlers(drive.path)}
              >
                <span className="fb-drive__row">
                  <HardDrive size={14} className="fb-sidebar__icon" />
                  <span className="fb-drive__label">{label}</span>
                  <span className="fb-drive__letter fb-data">{drive.path.replace(/[\\/]/g, '')}</span>
                </span>
                {drive.isReady && drive.totalBytes > 0 ? (
                  <>
                    <span className="fb-drive__bar">
                      <span className="fb-drive__fill" style={{ width: `${percent}%` }} />
                    </span>
                    <span className="fb-drive__meta fb-data">
                      {t('driveFree', { free: formatBytes(drive.freeBytes), total: formatBytes(drive.totalBytes) })}
                    </span>
                  </>
                ) : (
                  <span className="fb-drive__meta">{t('driveNotReady')}</span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      <div className="fb-sidebar__foot">
        <button
          type="button"
          className="fb-sidebar__foot-btn"
          onClick={() => actions.openRecycleBinPage()}
        >
          <Trash2 size={14} />
          <span>{t('sidebar.recycleBin')}</span>
        </button>
        {favoriteKeys.size === 0 && (
          <button
            type="button"
            className="fb-sidebar__foot-btn"
            onClick={() => actions.addFavoriteCurrent()}
          >
            <Pencil size={14} />
            <span>{t('sidebar.addFavorite')}</span>
          </button>
        )}
      </div>
      <div
        className="fb-sidebar__resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label={t('sidebar.resize')}
        onPointerDown={(event) => {
          event.preventDefault();
          const startX = event.clientX;
          const startWidth = settings.sidebarWidth;
          const onMove = (moveEvent: PointerEvent) => {
            const next = Math.min(420, Math.max(160, startWidth + (moveEvent.clientX - startX)));
            useFilesWindowStore.getState().updateSettings({ sidebarWidth: next });
          };
          const onUp = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
          };
          window.addEventListener('pointermove', onMove);
          window.addEventListener('pointerup', onUp);
        }}
      />
    </nav>
  );
}
