import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { status, inspect } from './inspect.mjs';

const server = new McpServer({ name: 'insta-studio-macos-blueprint', version: '0.1.0-alpha.0' });
const result = data => ({ content: [{ type: 'text', text: JSON.stringify(data) }] });
const snapshot = process.argv[2];
server.registerTool('blueprint_status', { description: 'Report host and bundle marker only.', annotations: { readOnlyHint: true } },
  async () => result(await status()));
if (snapshot) {
  let counts;
  try { counts = await inspect(snapshot); } catch { /* Never return paths or JSON fragments. */ }
  server.registerTool('blueprint_timeline_summary', { description: 'Counts from the startup snapshot only.', annotations: { readOnlyHint: true } },
    async () => counts ? result(counts) : { ...result({ error: 'Cannot inspect snapshot. Use a readable timeline .insproj up to 16 MiB.' }), isError: true });
}
await server.connect(new StdioServerTransport());
