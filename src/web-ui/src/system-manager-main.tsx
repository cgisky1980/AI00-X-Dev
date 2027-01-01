import { bootstrapWindowPage } from './infrastructure/windows/bootstrapWindowPage';

// 「系统管理器」独立窗口入口（窗口 label 为 system-manager）。
// 参考 Argus 的功能与信息架构：进程 / 性能 / 连接 / 服务与启动，独立实现。
void bootstrapWindowPage({
  name: 'SystemManagerWindow',
  load: () => import('./app/SystemManagerWindowApp'),
  titleBar: { titleKey: 'window.titles.system-manager' },
});
