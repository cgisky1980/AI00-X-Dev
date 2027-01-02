import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
} from '@ai00-x/design-system/react';
import { useI18n } from '@/infrastructure/i18n';
import * as actions from '../actions';
import { isArchiveName } from '../api';
import { useFilesWindowStore } from '../store';
import type { FbEntry } from '../types';

interface PaneContextMenuProps {
  target: FbEntry | null;
  selection: FbEntry[];
  panePath: string;
}

export function PaneContextMenu({ target, selection, panePath }: PaneContextMenuProps) {
  const { t } = useI18n('files-window');
  const multi = selection.length > 1;
  const single = selection.length === 1 ? selection[0] : null;
  const archiveTarget = selection.find((entry) => !entry.isDirectory && isArchiveName(entry.name)) ?? null;
  const customCommands = useFilesWindowStore((state) => state.settings.customCommands);
  const rightId = useFilesWindowStore((state) => state.rightId);
  const availableCommands = target
    ? customCommands.filter(
        (command) =>
          command.scope === 'always' ||
          (command.scope === 'selection' && selection.length > 0) ||
          (command.scope === 'folder' && target.isDirectory),
      )
    : customCommands.filter((command) => command.scope !== 'selection');

  if (!target) {
    return (
      <ContextMenuContent>
        <ContextMenuItem onSelect={() => actions.beginNewFolder(panePath)}>
          {t('toolbar.newFolder')}
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => actions.beginNewFile(panePath)}>
          {t('toolbar.newFile')}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => void actions.paste(panePath)}>
          {t('toolbar.paste')}
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => void actions.pasteClipboardAsText()}>
          {t('toolbar.pasteTextFile')}
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => void actions.pasteClipboardAsImage()}>
          {t('toolbar.pasteImageFile')}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => actions.refreshActive()}>{t('commands.refresh')}</ContextMenuItem>
        <ContextMenuItem onSelect={() => void actions.copyPaths('plain')}>
          {t('toolbar.copyPath')}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => actions.addFavoriteCurrent()}>
          {t('sidebar.addFavorite')}
        </ContextMenuItem>
        {availableCommands.length > 0 && (
          <>
            <ContextMenuSeparator />
            <ContextMenuLabel>{t('toolbar.customCommands')}</ContextMenuLabel>
            {availableCommands.map((command) => (
              <ContextMenuItem
                key={command.id}
                onSelect={() => void actions.runCustomCommand(command)}
              >
                {command.name}
              </ContextMenuItem>
            ))}
          </>
        )}
      </ContextMenuContent>
    );
  }

  return (
    <ContextMenuContent>
      <ContextMenuLabel>{multi ? t('status.selected', { count: selection.length }) : target.name}</ContextMenuLabel>
      <ContextMenuItem onSelect={() => void actions.openEntry(target)}>
        {t('commands.openDefault')}
      </ContextMenuItem>
      {!target.isDirectory && (
        <>
          <ContextMenuItem onSelect={() => void actions.openWithDefault(target.path)}>
            {t('toolbar.openDefault')}
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => void actions.openWithDialog(target.path)}>
            {t('toolbar.openWithDialog')}
          </ContextMenuItem>
        </>
      )}
      {target.isDirectory && (
        <>
          <ContextMenuItem onSelect={() => void actions.openEntry(target, { newTab: true })}>
            {t('toolbar.openInNewTab')}
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => void actions.openEntry(target, { otherPane: true })}>
            {t('toolbar.openInOtherPane')}
          </ContextMenuItem>
        </>
      )}
      <ContextMenuSeparator />
      <ContextMenuItem onSelect={() => void actions.addSelectionToChat()}>
        {t('toolbar.addToChat')}
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => void actions.askAi()}>
        {t('toolbar.askAi')}
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem onSelect={() => actions.copySelection(true)}>{t('toolbar.cut')}</ContextMenuItem>
      <ContextMenuItem onSelect={() => actions.copySelection(false)}>{t('toolbar.copy')}</ContextMenuItem>
      <ContextMenuItem onSelect={() => void actions.paste(target.isDirectory ? target.path : panePath)}>
        {t('toolbar.paste')}
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem onSelect={() => actions.beginRename()}>{t('toolbar.rename')}</ContextMenuItem>
      <ContextMenuItem onSelect={() => void actions.deleteSelection(false)}>{t('toolbar.delete')}</ContextMenuItem>
      <ContextMenuItem onSelect={() => void actions.deleteSelection(true)}>
        {t('toolbar.deletePermanent')}
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem onSelect={() => void actions.copyPaths('plain')}>{t('toolbar.copyPath')}</ContextMenuItem>
      <ContextMenuItem onSelect={() => void actions.copyPaths('quoted')}>
        {t('toolbar.copyPathQuoted')}
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => void actions.copyPaths('slash')}>
        {t('toolbar.copyPathSlash')}
      </ContextMenuItem>
      <ContextMenuSeparator />
      {archiveTarget && (
        <>
          <ContextMenuItem onSelect={() => actions.openArchiveAsFolder(archiveTarget.path)}>
            {t('toolbar.browseArchive')}
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => actions.extractSelectionHere()}>
            {t('toolbar.extractHere')}
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => actions.extractSelectionToFolder()}>
            {t('toolbar.extractToFolder')}
          </ContextMenuItem>
          {rightId && (
            <ContextMenuItem onSelect={() => actions.extractArchiveToOtherPane(archiveTarget.path)}>
              {t('toolbar.extractToOtherPane')}
            </ContextMenuItem>
          )}
        </>
      )}
      <ContextMenuItem onSelect={() => actions.compressSelection()}>{t('toolbar.compress')}</ContextMenuItem>
      <ContextMenuItem onSelect={() => actions.quickLookSelection()}>{t('toolbar.quickLook')}</ContextMenuItem>
      {availableCommands.length > 0 && (
        <>
          <ContextMenuSeparator />
          <ContextMenuLabel>{t('toolbar.customCommands')}</ContextMenuLabel>
          {availableCommands.map((command) => (
            <ContextMenuItem
              key={command.id}
              onSelect={() => void actions.runCustomCommand(command)}
            >
              {command.name}
            </ContextMenuItem>
          ))}
        </>
      )}
      <ContextMenuSeparator />
      <ContextMenuItem onSelect={() => actions.openProperties(single?.path ?? target.path)}>
        {t('toolbar.properties')}
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => void actions.revealInExplorer(single?.path ?? target.path)}>
        {t('toolbar.reveal')}
      </ContextMenuItem>
      {single && (
        <ContextMenuItem onSelect={() => void actions.openSystemMenu(single.path)}>
          {t('toolbar.moreSystem')}
        </ContextMenuItem>
      )}
    </ContextMenuContent>
  );
}
