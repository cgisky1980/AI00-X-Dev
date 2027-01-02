import { bootstrapWindowPage } from './infrastructure/windows/bootstrapWindowPage'

void bootstrapWindowPage({
  name: 'ArchiveWindow',
  load: () => import('./app/ArchiveManagerWindowApp'),
  titleBar: { titleKey: 'window.titles.archive' },
})
