const platforms = [
  {"os":"ubuntu-latest","name":"linux-x64","target":"x86_64-unknown-linux-gnu","build_command":"pnpm run desktop:build:linux -- --target x86_64-unknown-linux-gnu --bundles deb,rpm,appimage"},
  {"os":"ubuntu-24.04-arm","name":"linux-arm64","target":"aarch64-unknown-linux-gnu","build_command":"pnpm run desktop:build:linux -- --target aarch64-unknown-linux-gnu --bundles deb,rpm,appimage"},
  {"os":"macos-15","name":"macos-arm64","target":"aarch64-apple-darwin","build_command":"pnpm run desktop:build:arm64"},
  {"os":"macos-15-intel","name":"macos-x64","target":"x86_64-apple-darwin","build_command":"pnpm run desktop:build:x86_64"},
  {"os":"windows-latest","name":"windows-x64","target":"x86_64-pc-windows-msvc","build_command":"pnpm run desktop:build:nsis"},
];
console.log(JSON.stringify(process.argv[2] === 'beta'
  ? platforms.filter(p => p.name === 'windows-x64') : platforms));
