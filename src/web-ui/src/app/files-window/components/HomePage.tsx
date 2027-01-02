import { useEffect, useState, type ReactNode } from 'react';
import {
  Download,
  EyeOff,
  FileText,
  Folder,
  HardDrive,
  Home,
  Image,
  Monitor,
  Music,
  Star,
  Video,
} from 'lucide-react';
import { useI18n } from '@/infrastructure/i18n';
import { fbApi, formatBytes, resolvePlaces, type PlaceInfo } from '../api';
import { useFilesWindowStore } from '../store';
import type { FbDrive } from '../types';

const PLACE_ICONS: Record<PlaceInfo['id'], typeof Home> = {
  home: Home,
  desktop: Monitor,
  downloads: Download,
  documents: FileText,
  pictures: Image,
  music: Music,
  videos: Video,
};

export function HomePage({ onNavigate }: { onNavigate: (path: string) => void }) {
  const { t } = useI18n('files-window');
  const favorites = useFilesWindowStore((state) => state.favorites);
  const recent = useFilesWindowStore((state) => state.recent);
  const hidden = useFilesWindowStore((state) => state.settings.homeHidden ?? []);
  const updateSettings = useFilesWindowStore((state) => state.updateSettings);
  const [places, setPlaces] = useState<PlaceInfo[]>([]);
  const [drives, setDrives] = useState<FbDrive[]>([]);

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
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  const section = (key: string, titleKey: string, body: ReactNode) => {
    if (hidden.includes(key)) return null;
    return (
      <section key={key} className="fb-home__section">
        <h3 className="fb-home__head">
          <span>{t(titleKey)}</span>
          <button
            type="button"
            className="fb-iconbtn fb-home__hide"
            title={t('home.hideSection')}
            aria-label={t('home.hideSection')}
            onClick={() => updateSettings({ homeHidden: [...hidden, key] })}
          >
            <EyeOff size={13} />
          </button>
        </h3>
        {body}
      </section>
    );
  };

  return (
    <div className="fb-home">
      {hidden.length > 0 && (
        <div className="fb-home__toolbar">
          <button
            type="button"
            className="fb-linkbtn"
            onClick={() => updateSettings({ homeHidden: [] })}
          >
            {t('home.showHidden')}
          </button>
        </div>
      )}
      {section(
        'favorites',
        'home.favorites',
        favorites.length === 0 ? (
          <p className="fb-home__empty">{t('home.empty')}</p>
        ) : (
          <div className="fb-home__grid">
            {favorites.map((favorite) => (
              <button
                key={favorite.path}
                type="button"
                className="fb-home__tile"
                title={favorite.path}
                onClick={() => onNavigate(favorite.path)}
              >
                <Star size={20} className="fb-home__icon" />
                <span className="fb-home__name">{favorite.name}</span>
                <small className="fb-home__path">{favorite.path}</small>
              </button>
            ))}
          </div>
        )
      )}

      {section(
        'places',
        'home.places',
        <div className="fb-home__grid">
          {places.map((place) => {
            const Icon = PLACE_ICONS[place.id];
            return (
              <button
                key={place.id}
                type="button"
                className="fb-home__tile"
                title={place.path}
                onClick={() => onNavigate(place.path)}
              >
                <Icon size={20} className="fb-home__icon" />
                <span className="fb-home__name">{t(`places.${place.id}`)}</span>
                <small className="fb-home__path">{place.path}</small>
              </button>
            );
          })}
        </div>
      )}

      {section(
        'drives',
        'home.drives',
        <div className="fb-home__grid">
          {drives.map((drive) => {
            const used = drive.totalBytes > 0 ? drive.totalBytes - drive.freeBytes : 0;
            const percent =
              drive.totalBytes > 0 ? Math.min(100, Math.round((used / drive.totalBytes) * 100)) : 0;
            return (
              <button
                key={drive.path}
                type="button"
                className="fb-home__tile"
                title={drive.path}
                onClick={() => onNavigate(drive.path)}
              >
                <HardDrive size={20} className="fb-home__icon" />
                <span className="fb-home__name">{drive.label || t(`driveKind.${drive.kind}`)}</span>
                <small className="fb-home__path">{drive.path}</small>
                {drive.isReady && drive.totalBytes > 0 && (
                  <>
                    <span className="fb-drive__bar fb-home__bar">
                      <span className="fb-drive__fill" style={{ width: `${percent}%` }} />
                    </span>
                    <small className="fb-home__path fb-data">
                      {t('driveFree', {
                        free: formatBytes(drive.freeBytes),
                        total: formatBytes(drive.totalBytes),
                      })}
                    </small>
                  </>
                )}
              </button>
            );
          })}
        </div>
      )}

      {section(
        'recent',
        'home.recent',
        recent.length === 0 ? (
          <p className="fb-home__empty">{t('home.recentEmpty')}</p>
        ) : (
          <div className="fb-home__recent">
            {recent.slice(0, 12).map((path) => (
              <button
                key={path}
                type="button"
                className="fb-home__recent-row"
                title={path}
                onClick={() => onNavigate(path)}
              >
                <Folder size={14} className="fb-sidebar__icon" />
                <span>{path}</span>
              </button>
            ))}
          </div>
        )
      )}
    </div>
  );
}
