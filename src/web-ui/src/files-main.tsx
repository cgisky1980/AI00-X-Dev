import { bootstrapWindowPage } from './infrastructure/windows/bootstrapWindowPage'

void bootstrapWindowPage({
  name: 'FilesWindow',
  load: () => import('./app/FilesWindowApp'),
  titleBar: { titleKey: 'window.titles.files' },
})
