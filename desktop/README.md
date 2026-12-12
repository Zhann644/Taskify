# Taskify Desktop

Windows desktop client for Taskify, built with Tauri 2 + React + xterm.js.

## What it does

- Monochrome task list: name, status, time, terminal/stop/ack
- Settings as a centred modal, never a second full page
- Create tasks or run server-side units
- Attach to a running PTY in an xterm.js terminal
- Tray icon: open list/settings, optional autostart, quit
- Close window to tray instead of quitting
- Silent Windows toast notifications for task status changes
- Notification control: all tasks vs subscribed only, status checkboxes, per-task bell
- Custom confirm dialog for ack/clear (no browser `confirm`)
- Server URL + admin token stored in Windows Credential Manager

The Rust side owns the HTTP, SSE and WebSocket connections. The webview never receives the token.

## UI

- The main window is only the task list. Settings is a centred overlay opened from the header gear or the tray menu.
- Settings is about 560px wide, capped at 80vh, with an internally scrolling body. Escape, the close button, or clicking the backdrop closes it; focus is trapped inside and restored to the opener.
- Controls are compact: 32px buttons/inputs, 16px custom radio/checkbox, 52px task rows, 1px borders, 6-9px radii.
- Every icon comes from the shared inline-SVG `Icon` component (24x24 viewBox, stroke drawing, 16/18px sizes). No emoji or character glyphs.
- App icon: black rounded tile with a white rounded-square check mark.
- Tray icon: transparent background with the same mark in black. Left click opens the list; right click opens 任务列表 / 设置 / 开机自启 / 退出.
- Regenerate all icon assets with `npm run icons` (writes `32x32.png`, `128x128.png`, a 7-size `icon.ico`, and `tray-icon.png` under `src-tauri/icons/`).

## Requirements

End user:

- Windows 10/11
- WebView2 Runtime (Windows 11 built-in; the installer can bootstrap it)
- The generated MSI or NSIS installer

Development/build on Windows:

- Node.js 22+
- Rust stable (MSVC)
- Visual Studio 2022 Build Tools with "Desktop development with C++" and Windows SDK
- WebView2 Runtime

Tauri does not cross-compile from Linux to Windows. The GitHub Actions workflow builds the installers on `windows-latest`.

## Development

```bash
cd desktop
npm install
npm run icons   # only needed after changing scripts/make-icons.mjs
npm run tauri dev
```

## Build locally (Windows)

```bash
cd desktop
npm install
npm run tauri build
```

Installers appear under `src-tauri/target/release/bundle/`.

## Build with GitHub Actions

Workflow: `.github/workflows/windows-client.yml`

- Runs on `windows-latest`
- Builds MSI + NSIS
- Uploads the `taskify-windows` artifact
- Surfaces compile errors as run annotations and uploads the build log on failure

Push a change under `desktop/` or run the workflow manually.

## Tray and startup

- Normal launch shows the window.
- Closing the window hides it to the tray; use tray → 退出 to quit.
- Tray left click: task list.
- Tray right click: 任务列表 / 设置 / 开机自启 / 退出.
- Autostart is **off by default**; only the tray menu toggle changes it.
- Autostart launches with `--hidden`, so the window starts in the tray.

## Notifications

- Task status events only; no sound, no in-app alerts.
- Settings:
  - enable/disable
  - scope: all tasks or subscribed only
  - statuses: running / exited / failed / killed / lost
- Each task row has a bell to subscribe/unsubscribe.
- Notifications are sent through the Windows toast API with `Sound::None`.
- If notifications are enabled after the app has been running, old replayed events are ignored.

## First run

1. Start the daemon on the Linux host and bind it to Tailscale:
   ```bash
   taskify serve --host "$(tailscale ip -4)" --port 7420
   ```
2. Open Settings from the header gear (or tray → 设置).
3. Enter `http://<magicdns-or-tailscale-ip>:7420` and the admin token.
4. Save and connect; the modal closes once the client is connected.

No TLS is used; Tailscale/WireGuard provides the encrypted link. The token prevents cross-site tools from calling the daemon.

## Current scope

Implemented:

- task list / create / attach / stop / ack
- server-side units in the create dialog
- settings modal with focus management and compact controls
- inline-SVG icon set and regenerated app/tray icons
- tray, close-to-tray, optional autostart
- silent status notifications with subscription controls
- token in Windows Credential Manager
- SSE reconnect with `Last-Event-ID`

Not yet:

- log viewer / task detail page
- auto-update
- unit editing UI
- installer code signing
