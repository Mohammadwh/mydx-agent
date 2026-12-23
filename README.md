# MyDX Remote Agent

Terminal-only fork of Desktop Commander MCP 0.3.9 (upstream revision f293ae3). Requires Node.js 22.12 or newer with npm. Run in Terminal or Windows CMD:

```sh
npx --yes --allow-remote=root --package=https://mcp.skyfalcon.ir/download/mydx-remote-agent-0.8.1.tgz mydx
```

Sign in to MyDX in the browser, compare the code with the terminal, then approve. Verify the displayed account. Desktop Commander file settings apply by default, including any existing allowedDirectories. With the default empty list, file access follows OS permissions. Append --allow-dir PATH for an optional file scope. Authorized clients can invoke tools without a prompt per call. Commands run with your OS permissions and can access paths outside the file-tool folder. Verify only your own device and trusted account. Close the terminal or press Ctrl+C when finished. Run the same command again to reconnect without the browser. Remembered grants rotate on reconnect and have no fixed expiry. Clear the Remember checkbox or append --no-persist-session for temporary use. Append --logout to forget this device or revoke it in Devices. The rotating credential lives in ~/.mydx/mydx-direct-session.json. Keep it private. No Python client, saved vendor sessions or background installation required.

## Build from source
```sh
cd upstream
npm ci
npm pack --ignore-scripts
node dist/remote-device/mydx.js
```

The MyDX bin uses the existing DeviceAuthenticator (S256 browser flow) and DesktopCommanderIntegration (local engine and tool calls). The new MyDX transport is in src/remote-device/mydx.ts. The origin is pinned to https://mcp.skyfalcon.ir. The original hosted-service trust list and credentials are separate. The backend receives device and tool metadata and relays approved requests and responses. No vendor Supabase project or MQTT service is needed. See upstream/LICENSE for the original MIT license.
