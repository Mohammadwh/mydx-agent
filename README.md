# MyDX Remote Agent

Terminal-only fork of Desktop Commander MCP 0.3.9 (upstream revision f293ae3). Requires Node.js 22.12 or newer with npm. Run in Terminal or Windows CMD:

```sh
npx --yes --allow-remote=root --package=https://mcp.skyfalcon.ir/download/mydx-remote-agent-0.7.0.tgz mydx
```

Sign in to MyDX in the browser, compare the code with the terminal, then approve. Check the displayed account, select your folder and type CONNECT. The terminal asks before each tool call. Commands run with your OS permissions and can access paths outside the file-tool folder. Do not approve untrusted commands. Close the terminal or press Ctrl+C when finished. Run the same command for a new session. No Python client, saved vendor sessions or background installation required.

## Build from source
```sh
cd upstream
npm ci
npm pack --ignore-scripts
node dist/remote-device/mydx.js
```

The MyDX bin uses the existing DeviceAuthenticator (S256 browser flow) and DesktopCommanderIntegration (local engine and tool calls). The new MyDX transport is in src/remote-device/mydx.ts. The origin is pinned to https://mcp.skyfalcon.ir. The original hosted-service trust list and credentials are separate. The backend receives device and tool metadata and relays approved requests and responses. No vendor Supabase project or MQTT service is needed. See upstream/LICENSE for the original MIT license.
