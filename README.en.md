# Desktop Vault · Native Windows edition

The Dock, top bar, desktop panel, folder stacks and minimize/restore animation now run in C++17 with Win32, Direct2D and DirectComposition. Electron and Chromium are not runtime dependencies. The existing portable settings, pins, favorites, groups and recent items remain compatible.

Download the per-user Windows installer, portable ZIP and SHA256 checksums from [GitHub Releases](https://github.com/ysppwn721/FreeDock-Desktop_Warehouse/releases/latest). The installer adds Start menu entries and an optional desktop shortcut. Upgrades and uninstall preserve personal settings and custom icons. See the [installation guide](docs/install.md) for migration and reproducible installer builds.

Double-click `启动.vbs` or run `app/bin/DesktopVault.exe`. Press Ctrl+Alt+Space to open the panel. Build with `native/build.cmd` using Visual Studio 2022 C++ Desktop Tools and the Windows SDK. The existing tray/system bridge uses the Windows-provided .NET Framework.

Version 2.1.0 adds independent Dock/top bar windows for each display, per-display running apps, portable custom application icons, bidirectional tray pagination, and Windows taskbar progress indicators. Processes, graphics devices and bounded caches are shared across displays. Custom images are normalized to 256×256 PNGs; copy the entire `data` directory when migrating.

Task progress comes from applications that report through Windows ITaskbarList3. Blue indicates normal progress, yellow paused, red error, and an animated segment represents unknown duration. It requires tray-host/taskbar replacement mode and can be disabled in settings. Applications that cached Explorer's endpoint before the Dock started may bypass the bridge until reopened; this app never restarts them. Multi-window progress is aggregated within the application's display group.

Version 2.2.0 adds draggable warehouse and launchpad windows, weather and CPU information in the top bar, and refinements to the control center, tray handling, display recovery, and window animations.

The native UI includes opening/minimize/restore genie animations, smooth warehouse icon magnification, a glass calendar, a tray panel with real application icons and click callbacks, and a control center for Wi-Fi, brightness, volume and media. Opening animations track launches from this app; protected windows may open normally. Unsaved Wi-Fi networks use Windows settings for password entry, and brightness requires a supported display interface.

Genie frames use Windows Graphics Capture for the target HWND, preserving alpha and excluding overlapping windows, and a continuous Direct3D shader with pixel coverage antialiasing. The real opening window is temporarily masked before capture, with cleanup on failure, cancellation and watchdog recovery. Store shortcut identities also merge pinned GPT icons with their running windows.

Persistent notification cards now also receive shell attention events, alternating tray icons, unread tooltips and accessible app notification popups. A generic new-message card is used when message text is unavailable. The passive monitor runs independently of the tray panel mode and preserves taskbar visibility and focus. Use `tools/native-notification-regression.ps1 -HelperExe app/bin/DesktopIcons.exe` to test these sources with disposable local fixtures.

Use `tools/native-regression.ps1` for native tests, `tools/native-animation-regression.ps1` for window capture and GPU edge checks, `tools/native-tray-regression.ps1` for isolated tray callback tests, and `node tools/package-portable.mjs` to package the native executables and assets. Node is a development tool only. See [README](README.md) and [migration notes](docs/native-migration.md) for scope, measurements and validation.

Use `tools/native-task-progress-regression.ps1` for isolated progress/pagination checks and `tools/native-task-progress-live.ps1` for an actual COM client against the running native app. See the [release review](docs/release-review.md) for the security review, regression results and hardware limitations. Runtime data, logs and credentials are excluded from the source repository and portable package. The MIT license applies to this project's original implementation; it does not include MyDockFinder code or assets.
