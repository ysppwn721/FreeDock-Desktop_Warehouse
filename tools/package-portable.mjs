// 打包 Windows 便携版：把 app + runtime + 启动器复制到 dist/ 并压成 zip。
// 用法：node tools/package-portable.mjs [--no-zip]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'app', 'package.json'), 'utf8'));
const version = pkg.version || '0.0.0';
const outRoot = path.join(root, 'dist');
const name = `FreeDock-Desktop_Warehouse-v${version}-win-x64`;
const target = path.join(outRoot, name);
const zipFile = path.join(outRoot, `${name}.zip`);

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist']);

function copyTree(src, dest) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
      if (SKIP_DIRS.has(entry.name)) continue;
      copyTree(path.join(src, entry.name), path.join(dest, entry.name));
    }
    return;
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}

console.log(`[portable] ${name}`);
fs.rmSync(target, { recursive: true, force: true });
fs.mkdirSync(target, { recursive: true });

const loose = ['启动.vbs', '使用说明.md', 'README.md', 'README.en.md', 'LICENSE'];
for (const file of loose) {
  const src = path.join(root, file);
  if (fs.existsSync(src)) fs.copyFileSync(src, path.join(target, file));
}

for (const dir of ['app', 'runtime', 'assets']) {
  const src = path.join(root, dir);
  if (!fs.existsSync(src)) continue;
  console.log(`[portable] copying ${dir} …`);
  copyTree(src, path.join(target, dir));
}

const note = [
  'FreeDock & Desktop Warehouse 便携版',
  '',
  '1. 双击 启动.vbs（不要直接双击 electron.exe）。',
  '2. 第一次运行会被 SmartScreen 拦一下：更多信息 → 仍要运行。',
  '3. 默认不隐藏桌面图标；想要“ Dock + 隐藏任务栏”的完整体验，',
  '   在 Dock 里点鲸鱼图标打开面板 → 设置 → 打开“隐藏桌面图标 / 替代 Windows 任务栏”。',
  '4. 程序用 WMI 启动，不挂在任何父进程里；强制结束时会由看门狗',
  '   自动恢复任务栏和桌面图标。',
  '5. 整个文件夹可以随便搬位置，搬完后重新双击 启动.vbs 即可；',
  '   如果开了“开机自启”，移动后请重新在设置里关掉再打开一次。',
  '',
  `版本 ${version}`,
].join('\r\n');
fs.writeFileSync(path.join(target, '便携版说明.txt'), note, 'utf8');

console.log(`[portable] folder ready: ${target}`);
if (process.argv.includes('--no-zip')) process.exit(0);

fs.mkdirSync(outRoot, { recursive: true });
fs.rmSync(zipFile, { force: true });
console.log('[portable] zipping (this can take a minute) …');
execFileSync('tar.exe', ['-a', '-c', '-f', zipFile, '-C', outRoot, name], { stdio: 'inherit' });
const sizeMb = (fs.statSync(zipFile).size / 1048576).toFixed(1);
console.log(`[portable] ${zipFile} (${sizeMb} MB)`);
