# MyDX Remote Agent 0.9.1

This terminal client uses the Desktop Commander MCP 0.3.9 engine (upstream revision f293ae3). It requires Node.js 22.12 or newer with npm. Use the versioned command in Devices once the gateway operator has installed the matching bundle.

```sh
npx --yes --allow-remote=root --package=https://mcp.skyfalcon.ir/download/mydx-remote-agent-0.9.1.tgz mydx
```

Open the full verification link in a trusted browser, sign in, match the code and verify the computer. Check the account printed in the terminal. Only approve your own devices. While this terminal is connected, authorized clients can run commands and modify files with your OS permissions without a prompt for each operation. File-tool settings do not isolate shell commands.

## Connection and access

- Press Ctrl+C, close the terminal or use `shutdown` with the selected device and confirmation in MyDX to disconnect. The computer stays on. Re-run the command to reconnect a remembered device. The rotating grant is stored in `~/.mydx/mydx-direct-session.json` and has no fixed expiry. Keep this file private.
- Clear **Remember** in the browser or append `--no-persist-session` for temporary use. Append `--logout` to remove remembered access or revoke the device in MyDX.
- During a temporary outage the client retries heartbeat, poll, acknowledgment and result delivery with backoff. The agent waits for the gateway to acknowledge a job before running it. It keeps the result in memory until the gateway accepts it or the request expires. Lost responses do not cause the agent to execute the tool again. Recovery depends on the client remaining open and the grant, session and request being valid. If a request times out, check the device and call history before repeating it.
- On macOS the agent uses `caffeinate` to prevent idle system sleep while connected. Append `--allow-sleep` to keep normal idle sleep behavior.

## Files and settings

By default, file tools use your existing Desktop Commander settings. An empty directory list permits paths accessible to your OS account. Append `--allow-dir PATH` to use an isolated engine configuration for a particular folder. A remote setting cannot change this folder. Settings made in this isolated configuration last for that session.

`preview_file` accepts an absolute path. Text and Markdown use UTF-8 and are capped at 256 KiB. PNG, JPEG, GIF and WebP previews accept files up to 2 MiB. Symlink targets must be in scope. For a larger result, request a smaller range with a file tool.

Before changing settings, use `get_config` to check the selected device. A `set_config_value` request requires separate approval in the MyDX workspace. Verify the proposed value and device before approving it, then check the original request with `get_tool_result`. Configurable fields are the read and write line limits (1–100000), a supported default shell and 1–32 absolute paths to existing directories below the filesystem root. Blocked commands and telemetry cannot be changed through this tool.

## PDF rendering on Linux

Markdown to PDF uses cached or system Chrome/Chromium first. On Linux, if neither is available and Firefox is installed at `/usr/bin/firefox`, the agent runs headless Firefox with a new temporary profile for each render. It uses Firefox’s native print styling. Page breaks, fonts and other print details may differ from Chrome, and media emulation requests do not apply. If neither browser is available, the existing Chrome installation path applies.

## Diagnostics

Append `--report` to run a standalone health check. It sends the OS family, Node major, MyDX version, stage and HTTP status (0 if unavailable) to the MyDX gateway and prints a report ID. It does not open a session or send logs, credentials, command arguments, filenames or the computer name. A working connection is required to receive the ID.

## Build and test

The fork's source is in `upstream/src/remote-device/mydx.ts`. Build from the project root using the included package script.

```sh
cd upstream
npm ci
cd ..
node pack.mjs
node test-transport.mjs
node test-firefox-pdf.mjs
```

The transport test uses temporary files, a mock engine and a simulated gateway. The PDF test uses the real local Firefox when it is the applicable fallback, and checks extracted text with pdftotext when available. To test the built client interactively, run `node upstream/dist/remote-device/mydx.js` in your own terminal. The client uses DeviceAuthenticator for the S256 browser flow and DesktopCommanderIntegration for tool calls. The service origin is pinned to https://mcp.skyfalcon.ir and is separate from the vendor's credentials. See upstream/LICENSE for the original MIT license.
