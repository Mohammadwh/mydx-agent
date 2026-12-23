# MyDX agent
Connect your own computer to your MyDX account via the secure, explicitly authorized relay at https://mcp.skyfalcon.ir/.

## Quick start
Requires Python 3 and Node.js 22.12 or newer.
1. Sign in to your MyDX account under https://mcp.skyfalcon.ir/.
2. Open Devices and click Pair device to create a one-time pairing code.
3. Run:
```bash
python3 mydx-agent.py --server https://mcp.skyfalcon.ir --pair YOUR_PAIRING_CODE
```
4. Choose an allowed folder and explicitly confirm CONNECT. Keep the visible terminal open; approve remote calls when prompted. Ctrl+C disconnects. Revoke the device through the dashboard if needed.

Use `--approve-read-only` only if you want to permit the listed read-only functions without an individual prompt; remote commands and writes still require active approval. Shell commands execute under your OS account and are not sandboxed by the directory allowlist. Do not run with elevated privileges unless necessary.

## Build the vendored open-source engine
```bash
cd upstream
npm ci
npm run build
cd ..
python3 mydx-agent.py --server https://mcp.skyfalcon.ir --pair YOUR_PAIRING_CODE --engine upstream/dist/index.js
```
The launcher also supports the pinned @wonderwhy-er/desktop-commander@0.3.9 npm package if you do not build the included engine.

## Provenance
MyDX's independent relay launcher is `mydx-agent.py`. The unmodified upstream local MCP engine snapshot is included under `upstream/` from https://github.com/wonderwhy-er/DesktopCommanderMCP at commit f293ae3; its MIT license and original attribution are in `upstream/LICENSE`. The original hosted remote service is not included or reproduced. The MyDX server is a separate private repository. Do not publish pairing codes, access tokens, or the `~/.mydx/device.json` session file.

## 0.3 updates
The desktop launcher offers scoped UTF-8 file previews (up to 256 KiB) and explicitly approved MCP calls. Python 3.10+ and Node.js 22+ are required. The optional installer scripts install only the current-user launcher, without services or automatic startup. Use a fresh pairing code from https://mcp.skyfalcon.ir and select only your intended folder. The source of the MIT-licensed upstream engine remains in upstream/; review its LICENSE. Native signed installer packages are not included.

## 0.5 graphical launcher
Run `python3 mydx-agent.py --gui` (Windows: `py -3 mydx-agent.py --gui`). The Tkinter window supports selecting the allowed folder, pairing, viewing full requested arguments, explicit approve/deny, status and disconnect. Install Tkinter (often `python3-tk` on Linux) if unavailable. The CLI remains supported. Always run the launcher visibly and approve only requests you understand. No background persistence or signed native packages are installed.
