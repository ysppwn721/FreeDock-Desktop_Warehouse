// Native portable package. Node is a build tool, never a runtime dependency.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'app/package.json'), 'utf8'));
if (!/^\d+\.\d+\.\d+$/.test(pkg.version)) throw new Error('Invalid package version');
const name = `DesktopVault-v${pkg.version}-native-win-x64`;
const target = path.join(root, 'dist', name);
const zipFile = `${target}.zip`;
for (const exe of ['DesktopVault.exe', 'DesktopIcons.exe']) {
  if (!fs.existsSync(path.join(root, 'app/bin', exe))) throw new Error(`Build ${exe} first`);
}
fs.rmSync(target, { recursive: true, force: true });
fs.mkdirSync(path.join(target, 'app/bin'), { recursive: true });
for (const exe of ['DesktopVault.exe', 'DesktopIcons.exe']) fs.copyFileSync(path.join(root, 'app/bin', exe), path.join(target, 'app/bin', exe));
fs.writeFileSync(path.join(target, 'app/version.txt'), `${pkg.version}\n`, 'utf8');
for (const file of ['启动.vbs', '紧急恢复桌面图标.cmd', '使用说明.md', 'README.md', 'README.en.md', 'LICENSE']) {
  if (fs.existsSync(path.join(root, file))) fs.copyFileSync(path.join(root, file), path.join(target, file));
}
for (const dir of ['assets']) fs.cpSync(path.join(root, dir), path.join(target, dir), { recursive: true });
fs.mkdirSync(path.join(target, 'tools'), { recursive: true });
for (const file of ['restart-app.ps1', 'new-plugin.ps1']) {
  fs.copyFileSync(path.join(root, 'tools', file), path.join(target, 'tools', file));
}
fs.mkdirSync(path.join(target, 'docs'), { recursive: true });
for (const file of ['native-migration.md', 'release-review.md', 'electron-implementation-history.md', 'mydockfinder-feature-scope.md', 'install.md', 'themes.md', 'plugins.md', 'organize.md', 'plugins-roadmap-2026-12-21.md']) {
  fs.copyFileSync(path.join(root, 'docs', file), path.join(target, 'docs', file));
}
fs.writeFileSync(path.join(target, '便携版说明.txt'), '桌面仓库原生版\r\n双击 启动.vbs。无需 Electron、Node 或 VC 运行库。\r\n设置保存到 data/settings.json，自定义图标保存在 data/custom-icons。退出菜单可恢复系统桌面。\r\n旧用户迁移时请先退出程序，再复制整个 data 目录到新目录，原文件路径需仍有效。\r\n', 'utf8');
console.log(`[portable] ${target}`);
if (!process.argv.includes('--no-zip')) {
  fs.rmSync(zipFile, { force: true });
  // Windows bsdtar can store Chinese names in the local ANSI codepage without
  // ZIP's UTF-8 flag. Use an explicit encoding so other unzip tools retain them.
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    'Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::CreateFromDirectory($env:VAULT_PORTABLE_SOURCE,$env:VAULT_PORTABLE_ZIP,[System.IO.Compression.CompressionLevel]::Optimal,$true,[System.Text.Encoding]::UTF8)'],
    { stdio: 'inherit', env: { ...process.env, VAULT_PORTABLE_SOURCE: target, VAULT_PORTABLE_ZIP: zipFile } });
  console.log(`[portable] ${zipFile} (${(fs.statSync(zipFile).size / 1048576).toFixed(2)} MB)`);
}
