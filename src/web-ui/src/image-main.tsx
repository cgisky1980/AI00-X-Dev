import { bootstrapWindowPage } from './infrastructure/windows/bootstrapWindowPage';

// 「图片」独立看图窗口入口（内置看图系统 image-studio）。
// 启动样板统一走 bootstrapWindowPage —— 主题注入 / 原生弹窗接管 / 跨窗口设置同步 /
// themeStore 引导都在那里，本入口只声明「我是谁、我渲染什么」。
void bootstrapWindowPage({
  name: 'ImageWindow',
  load: () => import('./app/ImageWindowApp'),
  titleBar: { titleKey: 'window.titles.image' },
});
