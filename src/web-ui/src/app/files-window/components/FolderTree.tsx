import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Folder, HardDrive } from 'lucide-react';
import { useI18n } from '@/infrastructure/i18n';
import { basename, fbApi, isRootPath, pathKey } from '../api';
import type { FbEntry } from '../types';

interface FolderTreeProps {
  activePath: string;
  onNavigate: (path: string) => void;
}

function rootOf(path: string): string {
  if (!path) return '';
  const driveMatch = /^([a-zA-Z]:)[\\/]?/.exec(path);
  if (driveMatch) return `${driveMatch[1]}\\`;
  if (path.startsWith('/')) return '/';
  return '';
}

function ancestorsOf(path: string, root: string): string[] {
  if (!path || !root) return [];
  const result: string[] = [root];
  if (pathKey(path) === pathKey(root)) return result;
  const rootLen = root.endsWith('\\') || root === '/' ? root.length : root.length + 1;
  const rest = path.slice(rootLen);
  const parts = rest.split(/[\\/]+/).filter(Boolean);
  let current = root;
  for (let i = 0; i < parts.length - 1; i += 1) {
    current = current.endsWith('\\') || current.endsWith('/') ? `${current}${parts[i]}` : `${current}\\${parts[i]}`;
    result.push(current);
  }
  return result;
}

export function FolderTree({ activePath, onNavigate }: FolderTreeProps) {
  const { t } = useI18n('files-window');
  const [children, setChildren] = useState<Record<string, FbEntry[]>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState<Set<string>>(new Set());
  const root = useMemo(() => rootOf(activePath), [activePath]);
  const activeKey = pathKey(activePath);

  const loadChildren = useCallback(async (dir: string) => {
    const key = pathKey(dir);
    setLoading((previous) => new Set(previous).add(key));
    try {
      const response = await fbApi.listDir({
        path: dir,
        includeHidden: false,
        sortBy: 'name',
        sortOrder: 'asc',
        limit: 2000,
      });
      const dirs = response.entries.filter((entry) => entry.isDirectory);
      setChildren((previous) => ({ ...previous, [key]: dirs }));
    } catch {
      setChildren((previous) => ({ ...previous, [key]: [] }));
    } finally {
      setLoading((previous) => {
        const next = new Set(previous);
        next.delete(key);
        return next;
      });
    }
  }, []);

  useEffect(() => {
    if (!root) return;
    const ancestors = ancestorsOf(activePath, root);
    setExpanded((previous) => {
      const next = new Set(previous);
      next.add(pathKey(root));
      ancestors.forEach((item) => next.add(pathKey(item)));
      return next;
    });
    for (const dir of [root, ...ancestors]) {
      const key = pathKey(dir);
      if (!(key in children) && !loading.has(key)) {
        void loadChildren(dir);
      }
    }
    // 仅依赖路径变化触发按需加载
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePath, root, loadChildren]);

  const toggle = (dir: string) => {
    const key = pathKey(dir);
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
    if (!(key in children) && !loading.has(key)) {
      void loadChildren(dir);
    }
  };

  if (!root) {
    return <div className="fb-tree__empty">{t('sidebar.tree')}</div>;
  }

  const renderNode = (dir: string, depth: number) => {
    const key = pathKey(dir);
    const isOpen = expanded.has(key);
    const isActive = key === activeKey;
    const isRoot = isRootPath(dir);
    const list = children[key] ?? [];
    return (
      <div key={key} className="fb-tree__node">
        <div
          className={`fb-tree__row${isActive ? ' is-current' : ''}`}
          style={{ paddingLeft: `calc(var(--size-gap-1) + ${depth} * var(--size-gap-3))` }}
        >
          <button
            type="button"
            className="fb-tree__chevron"
            aria-label={isOpen ? 'collapse' : 'expand'}
            onClick={(event) => {
              event.stopPropagation();
              toggle(dir);
            }}
          >
            {isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          </button>
          <button
            type="button"
            className="fb-tree__label"
            title={dir}
            onClick={() => onNavigate(dir)}
          >
            {isRoot ? <HardDrive size={13} className="fb-sidebar__icon" /> : <Folder size={13} className="fb-sidebar__icon" />}
            <span>{isRoot ? dir.replace(/[\\/]/g, '') || '/' : basename(dir)}</span>
          </button>
        </div>
        {isOpen && (
          <div className="fb-tree__children">
            {list.map((child) => renderNode(child.path, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  return <div className="fb-tree">{renderNode(root, 0)}</div>;
}
