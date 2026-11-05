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
- **Tray panel without the system flyout** — reads the real tray icons (offscreen, cloaked
  taskbar), caches them for 60 s, clicks by name; apps hidden in the tray are restored through
  their own notification icon instead of a fake `ShowWindow` state.
- **Multi-monitor** — the Dock follows the cursor across displays, or stays on the one you pick.
- **Keyboard mode** — `Ctrl+Alt+C` focuses the Dock: `←/→` select, `Enter` open,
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

## Why the Dock stays smooth

The Dock is a large **transparent, always-on-top** window sitting at the bottom of the screen.
The bigger it is and the more it repaints, the more work the desktop compositor has to do, so
v1.3 removed that waste one item at a time:

| Area | Before | Now |
| --- | --- | --- |
| Dock window height | fixed 460 px (3/4 of it fully transparent) | ~200 px collapsed (derived from the real bar height), grows to 720 px only while a panel is open |
| Icon magnification | `getBoundingClientRect()` per icon per frame — 14 forced layouts per mousemove | cached geometry, arithmetic only: 0.70 ms → **0.009 ms** per pass |
| Dock content refresh | `JSON.stringify` of 17 items including base64 icons every 1.2 s (200–500 KB) | path/flag/icon-length key; no IPC when nothing changed |
| Topmost raise | `SetWindowPos(HWND_TOPMOST)` every 150 ms while hovering | throttled to once per 1.2 s |
| Window-list polling | new .NET process every 1.2 s | one long-lived helper; 2.6 s when idle, 1 s while a panel is open |
| Hit-region reporting | IPC on every event, hundreds per sweep | coalesced per frame + deduped, **0** while sweeping |

Measured on a real machine (2560×1600 @150 %, Dock visible):

- idle frame interval p50 4.2 ms / p95 4.3 ms; cursor sweeping across the Dock p50 4.2 / p95 4.3 /
  max 29 ms; frames over 50 ms: **0**; long tasks: **0**
- 14 icons × 1000 magnification passes: 8.8 ms total (0.009 ms per pass)
- tray panel: 882 ms cold first paint / 1.1 s stable (bounded by the system flyout, not the
  renderer); 1 ms from cache afterwards

## The tray button opens the real thing

`"trayPanel"` in `data/settings.json` has three values:

- `native` (default): clicking the Dock's tray button **opens the actual Windows flyout**. Right-click
  menus, jump-to-settings, everything is there — not because we imitated it, but because we call the
  system's own UI.
- `custom`: our own painted panel (described below). It is the fallback for `native` — if the system
  ever changes enough that the native flyout cannot be summoned, the Dock drops back to this instead
  of showing nothing.
- `host` (experimental): **the Dock itself becomes the tray host**. At startup it registers the
  `Shell_TrayWnd` window class and broadcasts `TaskbarCreated`, so applications hand their icons (real
  `HICON`s included) to us; every registration message is forwarded verbatim to explorer, so the real
  taskbar keeps behaving exactly as before. This path sees **all** icons — including the ones displayed
  directly on the taskbar and system items such as volume/Bluetooth — reads them in 6 ms, and never has
  to bring the taskbar back. Clicks post the same SHELL messages explorer would, so right-click opens
  the application's own menu.

There is one trade-off that cannot be engineered away: **Windows only composites that flyout while the
real taskbar is on screen**. So for the few seconds the flyout is open, the real taskbar comes back to
the bottom of the screen, and it is put away again when the flyout closes (or after two minutes,
whichever comes first). If a shell surface such as Search or the Start menu is open at that moment, it
is dismissed first, because the taskbar exposes no buttons to automation while they are up. The `host`
mode above is the way to avoid bringing the taskbar back at all.

The `host` architecture is borrowed from open-source implementations such as Seelen-UI and ManagedShell
(dev-mode forwarding); the details and the traps are in [docs/tray-api-v2.md](docs/tray-api-v2.md)
section 7. Two known boundaries: applications that ignore the `TaskbarCreated` broadcast will not
re-register with us until they restart, and because taking over the window class is a system-level
action, a failed `start` tears itself down immediately and a 100 ms self-check keeps verifying the
window is still ours.

## How the painted tray panel works (`trayPanel: "custom"`)

Windows 11 has no public "enumerate tray icons" API — those icons only exist inside the taskbar's
hidden-icons flyout, which is not rendered until it is opened. So the app:

1. temporarily shows the taskbar and cloaks it with `DwmSetWindowAttribute(DWMWA_CLOAK)` (no
   visible flicker),
2. finds the "show hidden icons" button (`AutomationId = SystemTrayIcon`) and invokes it,
3. waits until the flyout has actually painted (two identical screenshot hashes), reads the
   `NotifyItemIcon` buttons, crops each cell and keys out the background,
4. falls back for icons it cannot crop: the `IconSnapshot` explorer stores in
   `HKCU\Control Panel\NotifyIconSettings` → the executable's own icon → the last good icon
   cached in the helper process,
5. closes the flyout, hides the taskbar again and caches the list.

The cache is stale-while-revalidate, so the panel always opens instantly:

- the previous list is painted first — the user never waits for a flyout read,
- a cache older than 15 s is re-read in the background; if the result changed it is pushed to the
  renderer and patched in place (a panel that is already open grows new icons by itself),
- launching an app from the Dock schedules a refresh 2.5 s later (new apps register their tray icon
  a moment after start-up),
- closing a popover triggers one more refresh, when nothing else is queued behind it,
- the refresh button in the panel forces a synchronous re-read.

Clicking an entry uses the same path (invoke by name, `INVOKED`), with a coordinate click only as
a fallback while the flyout is genuinely visible. It never moves the flyout off-screen and then
clicks coordinates — that is exactly what used to open the wrong thing. A cold read costs ~0.8 s
(mostly system flyout animation); cached reads are instant. `app/bin/DesktopIcons.exe serve` is a
long-lived mode: the main process writes one command per line to stdin, saving the ~80 ms process
spawn per command.

## Red dot when a message arrives

When QQ or WeChat wants attention, its taskbar button starts flashing, and that state is an ordinary
string in UI Automation: the button's `HelpText` becomes `Requested attention`. **Only taskbar buttons
expose it — the app's own window does not.**

So the Dock shows the taskbar with `SW_SHOWNA` plus a DWM cloak, reads the taskbar buttons, and puts
it away again, which the user never sees. It polls every 4 s while the Dock is visible (and once right
as the Dock appears) and hangs a pulsing red dot on the matching icon.

One honest limitation: when a **full-screen window is in the foreground**, Windows refuses to composite
the taskbar at all and the read comes back empty. In that case the previous dots are kept and polling
backs off only after three consecutive failures — a single unreadable round never clears a dot.

## Build


```bat
:: DesktopIcons.exe (C# helpers: windows, taskbar, tray, volume, dock anchoring)
app\tools\build-desktop-icons.cmd

:: or build somewhere else, so a running exe is not overwritten
app\tools\build-desktop-icons.cmd app\bin\DesktopIcons-next.exe

:: Run from source (Electron runtime is bundled in runtime\)
启动.vbs

:: Tests
node test\index.js

:: Portable ZIP
node tools\package-portable.mjs
```

Restart after changing the helper or the main process:

```powershell
powershell -ExecutionPolicy Bypass -File tools\restart-app.ps1 -SwapExe
```

Tray CLI contract: [`docs/tray-api-v2.md`](docs/tray-api-v2.md).

## Layout

| Path | Purpose |
| --- | --- |
| `app/main.js` | Main process: windows, Dock, IPC, hotkeys, tray, taskbar |
| `app/renderer/` | Panel UI (`app.js`), Dock UI (`dock.js` / `dock.html` / `dock.css`) |
| `app/lib/` | Pure logic: scan, settings, snapshots, dock layout, theme |
| `app/tools/DesktopIcons.cs` | Win32/UIA helpers compiled to `app/bin/DesktopIcons.exe`, plus the `serve` long-lived mode |
| `docs/tray-api-v2.md` | Tray CLI contract (JSON fields, index semantics, fallback chain) |
| `test/` | Unit tests (node:test) |
| `tools/` | Regression / probe scripts, portable packaging |

Handy development scripts: `tools/restart-app.ps1` (restart, optionally swapping the running
helper), `tools/helper-probe.mjs` (timing per helper command), `tools/verify-dock-v2.mjs`
(isolated instance acceptance run), `tools/measure-live.mjs` (read-only CDP measurement against a
running instance) and `tools/dock-frames.mjs` (frame timings in an isolated instance). For state
inspection there is `tools/cdp-eval.mjs` (evaluate an expression in the running instance) and
`tools/tray-test-icon.js` (spawns a throwaway tray icon named `托盘刷新测试` so you can watch the
panel grow and shrink it in place).

## Known limitations

- Windows 10/11 x64 only; the taskbar hiding relies on undocumented window behaviour and may
  break after a feature update.
- The native tray flyout (default mode) only composites while the real taskbar is on screen, so the
  taskbar comes back to the bottom for the few seconds the flyout is open. That is a Windows
  composition rule; an app cannot opt out of it.
- The unread red dot reads `HelpText` ("Requested attention") from taskbar buttons. When a
  full-screen window has the foreground Windows does not composite the taskbar at all, so that round
  reads nothing; the previous dots are kept rather than cleared.
- The painted panel (`trayPanel: "custom"`) gets its icons from the system flyout. Some apps register
  an icon without tooltip text; those are shown as "icon N". When the same app runs twice (two QQ
  accounts, for instance) the second entry is usually one of these unnamed cells — it is labelled
  "QQ 2" by reusing the first entry's name, and clicking it still hits the right cell (by index).
- Some apps promote a tray icon into the visible taskbar area; that area is one opaque UIA block
  and cannot be clicked per icon (rows inside the flyout are fine; the native flyout handles them).
- The painted panel's list is cached and refreshed in the background: the panel always shows the
  previous list immediately, a cache older than 15 s is re-read behind the scenes and patched in
  place, and launching an app from the Dock schedules a refresh, so new tray apps show up without
  pressing refresh.
- Indexes are only valid right after a read; if icons moved while the cache was stale a click may
  land on a neighbour — press refresh in the panel to re-read.

## License

MIT — see [LICENSE](LICENSE).
