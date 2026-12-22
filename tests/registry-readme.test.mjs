import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

test('README names and count match the fresh stdio registry', { timeout: 30000 }, async t => {
  const doc = await readFile(new URL('../README.md', import.meta.url), 'utf8');
  const names = new Set([...doc.matchAll(/`(studio_[a-z0-9_]+)`/g)].map(m => m[1]));
  const client = new Client({ name: 'registry-check', version: '1' });
  const transport = new StdioClientTransport({ command: process.execPath,
    args: [fileURLToPath(new URL('../src/server.mjs', import.meta.url))] });
  t.after(() => client.close());
  await client.connect(transport);
  const tools = [];
  let cursor;
  do {
    const page = await client.listTools({ cursor });
    tools.push(...page.tools.map(tool => tool.name));
    cursor = page.nextCursor;
  } while (cursor);
  assert.deepEqual([...names].sort(), tools.sort());
  assert.equal(Number(doc.match(/(\d+) MCP tools\b/)?.[1]), tools.length);
  t.diagnostic(`${tools.length} unique tools documented`);
});
