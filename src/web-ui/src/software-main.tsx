import { bootstrapWindowPage } from './infrastructure/windows/bootstrapWindowPage';

// 「软件管理」独立窗口入口（窗口 label 为 software）。
void bootstrapWindowPage({
  name: 'SoftwareWindow',
  load: () => import('./app/SoftwareWindowApp'),
  titleBar: { titleKey: 'window.titles.software' },
});
