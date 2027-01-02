import { useEffect, useMemo, useState } from 'react';
import {
  Columns2,
  Download,
  FileText,
  Folder,
  HardDrive,
  Home,
  Image,
  Monitor,
  Music,
  PanelLeftClose,
  PanelLeftOpen,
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

const PLACE_ICONS: Record<PlaceInfo['id'], typeof Home> = {
  home: Home,
  desktop: Monitor,
  downloads: Download,
  documents: FileText,
  pictures: Image,
  music: Music,
  videos: Video,
};

export function Sidebar() {
  const { t } = useI18n('files-window');
  const tabs = useFilesWindowStore((state) => state.tabs);
  const leftId = useFilesWindowStore((state) => state.leftId);
  const rightId = useFilesWindowStore((state) => state.rightId);
  const activeSide = useFilesWindowStore((state) => state.activeSide);
  const favorites = useFilesWindowStore((state) => state.favorites);
  const collapsed = useFilesWindowStore((state) => state.settings.sidebarCollapsed);
  const [places, setPlaces] = useState<PlaceInfo[]>([]);
  const [drives, setDrives] = useState<Awaited<ReturnType<typeof fbApi.drives>>>([]);
  const [drivesError, setDrivesError] = useState(false);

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

  if (collapsed) {
    return (
      <nav className="fb-sidebar fb-sidebar--rail" aria-label={t('title')}>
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
          onClick={() => actions.openRecycleBin()}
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
    <nav className="fb-sidebar" aria-label={t('title')}>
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
            return (
              <div
                key={tab.id}
                className={`fb-tab${isActive ? ' is-active' : ''}`}
                {...dropHandlers(tab.path)}
              >
                <button
                  type="button"
                  className="fb-tab__main"
                  title={tab.path || t('pathBar.empty')}
                  onClick={() => useFilesWindowStore.getState().activateTab(tab.id)}
                >
                  <Folder size={14} className="fb-entry-icon fb-entry-icon--folder" />
                  <span className="fb-tab__label">{tab.title || basename(tab.path) || t('pathBar.empty')}</span>
                </button>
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
            favorites.map((favorite) => (
              <div
                key={favorite.path}
                className={`fb-sidebar__row${pathKey(favorite.path) === activeKey ? ' is-current' : ''}`}
                {...dropHandlers(favorite.path)}
              >
                <button
                  type="button"
                  className="fb-sidebar__row-main"
                  title={favorite.path}
                  onClick={() => actions.navigateActive(favorite.path)}
                >
                  <Star size={14} className="fb-sidebar__icon" />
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
              </div>
            ))
          )}
        </div>

        <h3>{t('sidebar.places')}</h3>
        <div className="fb-sidebar__list">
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
          onClick={() => actions.openRecycleBin()}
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
            <Star size={14} />
            <span>{t('sidebar.addFavorite')}</span>
          </button>
        )}
      </div>
    </nav>
  );
}
