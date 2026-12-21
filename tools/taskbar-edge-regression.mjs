// Requires the real application in replacement + auto-hide mode, with its
// panel closed. Moves the pointer for ~9s and restores it even on failure.
// This is deliberately separate from isolated/SAFE_MODE tests: those cannot
// reproduce Explorer edge activation and the attention/UIA wake-up race.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const settings = JSON.parse(fs.readFileSync(path.join(root, 'data/settings.json')));
const stateOnly = process.argv.includes('--state');
if (!stateOnly && (!settings.dockAutoHide || !settings.dockReplaceTaskbar)) throw new Error('Enable replacement taskbar and Dock auto-hide before this real-desktop test');
const output = path.join(root, 'data/tmp/TaskbarEdgeProbe.exe');
fs.mkdirSync(path.dirname(output), { recursive: true });
const csc = path.join(process.env.WINDIR, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
execFileSync(csc, ['/nologo', '/codepage:65001', '/target:exe', `/out:${output}`, `/win32manifest:${path.join(root, 'app/tools/app.manifest')}`,
  path.join(root, 'tools/taskbar-edge-probe.cs')], { windowsHide: true, stdio: 'pipe' });
try {
  const report = execFileSync(output, stateOnly ? ['--state'] : [], { windowsHide: true, timeout: 20000, encoding: 'utf8' });
  process.stdout.write(report);
} catch (error) {
  if (error.stdout) process.stdout.write(error.stdout);
  if (error.stderr) process.stderr.write(error.stderr);
  process.exitCode = 1;
}
