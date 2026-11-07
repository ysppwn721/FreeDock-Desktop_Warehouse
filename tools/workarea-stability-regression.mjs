import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const settings = JSON.parse(fs.readFileSync(path.join(root, 'data/settings.json')));
if (!settings.dockReplaceTaskbar) throw new Error('Requires the running app in taskbar replacement mode');
const output = path.join(root, 'data/tmp/WorkAreaStabilityProbe.exe');
fs.mkdirSync(path.dirname(output), { recursive: true });
execFileSync(path.join(process.env.WINDIR, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),
  ['/nologo', '/target:exe', `/out:${output}`, '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll',
    `/win32manifest:${path.join(root, 'app/tools/app.manifest')}`, path.join(root, 'tools/workarea-stability-probe.cs')],
  { windowsHide: true, stdio: 'pipe' });
try {
  const args = ['--rehide', '--enter'].filter(arg => process.argv.includes(arg));
  if (args.length > 1) throw new Error('Choose --rehide or --enter');
  const area = JSON.parse(execFileSync(path.join(root, 'app/bin/DesktopIcons.exe'), ['workarea-query'], { encoding: 'utf8', windowsHide: true }));
  if (settings.topbarEnabled && !area.topbarInset) throw new Error('Topbar is enabled but its reservation is missing');
  args.push(`--expected-top=${area.topbarInset || 0}`);
  process.stdout.write(execFileSync(output, args, { encoding: 'utf8', windowsHide: true, timeout: 60000 }));
} catch (error) {
  if (error.stdout) process.stdout.write(error.stdout);
  if (error.stderr) process.stderr.write(error.stderr);
  process.exitCode = 1;
}
