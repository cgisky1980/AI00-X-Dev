const root = document.documentElement;
const mode = localStorage.getItem('ai00-x:skin-mode') ||
  (localStorage.getItem('ai00-x:theme-selection') === 'ai00-x-light' ? 'light' : 'dark');
root.dataset.skin = localStorage.getItem('ai00-x:skin') ||
  (mode === 'light' ? 'alabaster-studio' : 'obsidian-atelier');
root.dataset.theme = 'ai00-x-' + mode;
root.dataset.themeType = mode;
