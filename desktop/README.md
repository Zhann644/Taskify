# Taskify Desktop

Windows desktop client for Taskify, built with Tauri 2 + React + xterm.js.

## What it does

- Task list with status, state, cwd, command and logs
- Create tasks on the remote daemon (server Linux path)
- Attach to a running PTY in an xterm.js terminal
- Server-side units: list, inspect and run
- Stop / kill / ack / remove
- SSE event updates with a polling fallback
- Server URL + admin token stored in Windows Credential Manager

The Rust side owns the HTTP, SSE and WebSocket connections. The webview never receives the token.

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
- First build passed on GitHub Actions (artifact available from the workflow run)

Push a change under `desktop/` or run the workflow manually.

## First run

1. Start the daemon on the Linux host and bind it to Tailscale:
   ```bash
   taskify serve --host "$(tailscale ip -4)" --port 7420
   ```
2. Open Settings in the client.
3. Enter `http://<magicdns-or-tailscale-ip>:7420` and the admin token.
4. Save and connect.

No TLS is used; Tailscale/WireGuard provides the encrypted link. The token prevents cross-site tools from calling the daemon.

## Current scope

Implemented:

- tasks/logs/attach/units/settings
- token in Windows Credential Manager
- SSE reconnect with `Last-Event-ID`

Not yet:

- tray icon / Windows toast notifications
- autostart
- auto-update
- unit editing UI

Those are the next client milestones.
