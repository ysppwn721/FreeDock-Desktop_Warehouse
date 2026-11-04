# FreeDock & Desktop Warehouse

A Windows desktop "warehouse" plus a taskbar-replacement Dock, built on Electron with zero npm
dependencies. It hides the desktop icons and the Windows taskbar, then gives you a translucent
Dock at the bottom of the screen.

## Features

- **Dock instead of the taskbar** — hidden Windows taskbar, multi-window list per icon,
  click an icon to switch to an existing window instead of opening a new one, click again to
  minimize, shift-click for a new instance.
- **Desktop warehouse panel** — every desktop icon (shortcut / folder / file) grouped by
  category, with search, custom groups, favorites and recent items.
- **Snapshots / rollback** — settings, desktop layout (registry) and item lists can be
  snapshotted and restored; snapshots are pruned automatically.
- **System controls in the Dock** — start menu, file manager, clock, volume (Core Audio),
  battery, custom system-tray panel, Windows settings shortcuts.
- **Multi-monitor** — the Dock follows the cursor across displays, or stays on the one you pick.
- **Keyboard mode** — `Ctrl+Alt+D` focuses the Dock: `←/→` select, `Enter` open,
  `↑` window list, `1-9` switch window, `Esc` exit.
- **Theme editor and log viewer** — accent color, glass opacity, presets; tail the runtime log
  from the settings page.
- **Portable package** — `tools/package-portable.mjs` produces a self-contained ZIP (app +
  Electron runtime + launcher).

## Quick start

1. Download the portable ZIP from Releases (or build it yourself).
2. Unzip anywhere and double-click `启动.vbs` (not `electron.exe`).
3. Open the panel (whale icon in the Dock, or `Ctrl+Alt+Space`) → Settings to hide the desktop
   icons and replace the Windows taskbar.

The app is launched through WMI (`Win32_Process.Create`), so it is not attached to the caller's
process tree / job object: closing the program that started it will not kill the Dock. A small
watchdog restores the taskbar and desktop icons if the app is force-killed.

## Build

```bat
:: DesktopIcons.exe (C# helpers: windows, taskbar, tray, volume, dock anchoring)
app\tools\build-desktop-icons.cmd

:: Run from source (Electron runtime is bundled in runtime\)
启动.vbs

:: Tests
node test\index.js

:: Portable ZIP
node tools\package-portable.mjs
```

## Layout

| Path | Purpose |
| --- | --- |
| `app/main.js` | Main process: windows, Dock, IPC, hotkeys, tray, taskbar |
| `app/renderer/` | Panel UI (`app.js`), Dock UI (`dock.js` / `dock.html` / `dock.css`) |
| `app/lib/` | Pure logic: scan, settings, snapshots, dock layout, theme |
| `app/tools/DesktopIcons.cs` | Win32/UIA helpers compiled to `app/bin/DesktopIcons.exe` |
| `test/` | Unit tests (node:test) |
| `tools/` | Regression / probe scripts, portable packaging |

## Known limitations

- Windows 10/11 x64 only; the taskbar hiding relies on undocumented window behaviour and may
  break after a feature update.
- Tray icons are invoked through the native flyout, so a click briefly flashes the system panel.
- Some apps restore themselves from the tray via their own notification icon; the Dock imitates
  that click instead of forcing a hidden window visible (which leaves apps in a "click-through"
  state).

## License

MIT — see [LICENSE](LICENSE).
