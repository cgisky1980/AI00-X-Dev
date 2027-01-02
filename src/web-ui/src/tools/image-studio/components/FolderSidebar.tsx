/**
 * FolderSidebar — 左侧目录栏：默认相册 / 收藏 / 最近 / 当前目录子文件夹。
 */
import React from 'react';
import { Folder, FolderOpen, History, Library, Star, X } from 'lucide-react';
import { useI18n } from '@/infrastructure/i18n';
import { useViewerStore } from '../store/viewerStore';
import './FolderSidebar.scss';

export const FolderSidebar: React.FC = () => {
  const { t } = useI18n('image-studio');
  const folder = useViewerStore((s) => s.folder);
  const albumDir = useViewerStore((s) => s.albumDir);
  const viewMode = useViewerStore((s) => s.viewMode);
  const folders = useViewerStore((s) => s.folders);
  const favorites = useViewerStore((s) => s.favorites);
  const recent = useViewerStore((s) => s.recent);
  const openAlbum = useViewerStore((s) => s.openAlbum);
  const openFolder = useViewerStore((s) => s.openFolder);
  const setViewMode = useViewerStore((s) => s.setViewMode);
  const removeFavorite = useViewerStore((s) => s.removeFavorite);

  return (
    <aside className="ai00-image-studio__sidebar">
      <section className="ai00-image-studio__side-section">
        <button
          type="button"
          className={`ai00-image-studio__side-item${
            viewMode === 'library' ? ' is-active' : ''
          }`}
          onClick={() => setViewMode('library')}
        >
          <Library size={14} />
          <span>{t('sidebar.library')}</span>
        </button>
        <button
          type="button"
          className={`ai00-image-studio__side-item${
            viewMode !== 'library' && albumDir && folder === albumDir ? ' is-active' : ''
          }`}
          onClick={() => {
            setViewMode('single');
            void openAlbum();
          }}
        >
          <FolderOpen size={14} />
          <span>{t('sidebar.album')}</span>
        </button>
      </section>

      <section className="ai00-image-studio__side-section">
        <h3 className="ai00-image-studio__side-title">
          <Star size={12} />
          {t('sidebar.favorites')}
        </h3>
        {favorites.length === 0 ? (
          <p className="ai00-image-studio__side-empty">{t('sidebar.noFavorites')}</p>
        ) : (
          <ul className="ai00-image-studio__side-list">
            {favorites.map((item) => (
              <li key={item.path} className="ai00-image-studio__side-row">
                <button
                  type="button"
                  className={`ai00-image-studio__side-item${
                    folder === item.path ? ' is-active' : ''
                  }`}
                  title={item.path}
                  onClick={() => {
                    setViewMode('single');
                    void openFolder(item.path);
                  }}
                >
                  <Folder size={14} />
                  <span>{item.name}</span>
                </button>
                <button
                  type="button"
                  className="ai00-image-studio__side-remove"
                  title={t('sidebar.removeFavorite')}
                  onClick={() => removeFavorite(item.path)}
                >
                  <X size={12} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="ai00-image-studio__side-section">
        <h3 className="ai00-image-studio__side-title">
          <History size={12} />
          {t('sidebar.recent')}
        </h3>
        {recent.length === 0 ? (
          <p className="ai00-image-studio__side-empty">{t('sidebar.noRecent')}</p>
        ) : (
          <ul className="ai00-image-studio__side-list">
            {recent.map((item) => (
              <li key={item.path} className="ai00-image-studio__side-row">
                <button
                  type="button"
                  className={`ai00-image-studio__side-item${
                    folder === item.path ? ' is-active' : ''
                  }`}
                  title={item.path}
                  onClick={() => {
                    setViewMode('single');
                    void openFolder(item.path);
                  }}
                >
                  <History size={14} />
                  <span>{item.name}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="ai00-image-studio__side-section">
        <h3 className="ai00-image-studio__side-title">
          <Folder size={12} />
          {t('sidebar.subfolders')}
        </h3>
        {folders.length === 0 ? (
          <p className="ai00-image-studio__side-empty">{t('sidebar.noSubfolders')}</p>
        ) : (
          <ul className="ai00-image-studio__side-list">
            {folders.map((item) => (
              <li key={item.path} className="ai00-image-studio__side-row">
                <button
                  type="button"
                  className="ai00-image-studio__side-item"
                  title={item.path}
                  onClick={() => {
                    setViewMode('single');
                    void openFolder(item.path);
                  }}
                >
                  <Folder size={14} />
                  <span>{item.name}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </aside>
  );
};
