import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, truncate } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { inspect, summarize } from './inspect.mjs';

async function fixture(t, text) {
  const dir = await mkdtemp(join(tmpdir(), 'studio-blueprint-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'private name.insproj');
  await writeFile(file, text);
  return file;
}
async function connect(t, ...files) {
  const client = new Client({ name: 'test', version: '1' });
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({ command: process.execPath,
    args: [fileURLToPath(new URL('./server.mjs', import.meta.url)), ...files] }));
  return client;
}
test('no snapshot: only status available', async t => {
  const client = await connect(t);
  assert.deepEqual((await client.listTools()).tools.map(x => x.name), ['blueprint_status']);
  const info = JSON.parse((await client.callTool({ name: 'blueprint_status' })).content[0].text);
  assert.equal(info.platform, process.platform);
  assert.equal(info.studioAutomation, false);
});
test('stdio counts view nodes, not interpolation nodes; no paths or edits', async t => {
  const text = JSON.stringify({ tracks: [{ clips: [{ url: 'secret.mov', key_frame_track: {
    node_list: [{ node_type: 0 }, { node_type: 1 }, { node_type: 0 }] } }, {}], transitions: [{}] }] });
  const file = await fixture(t, text);
  const client = await connect(t, file);
  const reply = await client.callTool({ name: 'blueprint_timeline_summary' });
  assert.deepEqual(JSON.parse(reply.content[0].text), { tracks: 1, clips: 2, transitions: 1, viewKeyframes: 2 });
  assert.equal(await readFile(file, 'utf8'), text);
});
test('invalid JSON never leaks input', async t => {
  const client = await connect(t, await fixture(t, 'secret.mov'));
  const reply = await client.callTool({ name: 'blueprint_timeline_summary' });
  assert.equal(reply.isError, true);
  assert.doesNotMatch(JSON.stringify(reply), /private name|secret/);
});
test('reject unexpected structures and oversize inputs', async t => {
  assert.throws(() => summarize({}));
  assert.throws(() => summarize({ tracks: [{ clips: [null] }] }));
  const file = await fixture(t, '{}');
  await truncate(file, 16 * 1024 * 1024 + 1);
  await assert.rejects(inspect(file), /Invalid size/);
});
