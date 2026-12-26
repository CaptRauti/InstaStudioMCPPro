import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'public-tools-'));
  const profile = join(dir, 'rules.json');
  const client = new Client({ name: 'public-test', version: '1' });
  t.after(async () => { await client.close(); await rm(dir, { recursive: true, force: true }); });
  await client.connect(new StdioClientTransport({ command: process.execPath,
    args: [fileURLToPath(new URL('../src/server.mjs', import.meta.url))],
    env: { INSTA360_LOCAL_ROOT: dir, INSTA360_CAMERA_PROFILE: profile } }));
  return { dir, profile, call: (name, args) => client.callTool({ name, arguments: args }) };
}
function json(reply) {
  assert.ok(!reply.isError, reply.content[0].text);
  return JSON.parse(reply.content[0].text);
}
test('public log inventory excludes paths and PID; missing is not empty', async t => {
  const { dir, call } = await setup(t);
  await mkdir(join(dir, 'Insta360 Studio', 'log', 'studio', '2026_01_01_14_22_00_99999'), { recursive: true });
  const list = json(await call('studio_logs', {}));
  assert.equal(list.areas.find(a => a.area === 'detector').status, 'missing');
  const report = json(await call('studio_logs', { action: 'sessions' }));
  assert.deepEqual(report.areas[0].starts, ['2026_01_01_14_22_00']);
  assert.doesNotMatch(JSON.stringify(report), /99999|public-tools/);
});
test('public log classifier excludes samples and does not accept file reads', async t => {
  const { call } = await setup(t);
  const data = json(await call('studio_logs', { action: 'explain', text: '[bad_frame] PRIVATE_EXAMPLE' }));
  assert.ok(data.actionable > 0);
  assert.doesNotMatch(JSON.stringify(data), /PRIVATE_EXAMPLE/);
  assert.ok((await call('studio_logs', { action: 'read' })).isError);
});
test('camera checks require an unambiguous validated rule', async t => {
  const { call, profile } = await setup(t);
  const rule = { camera: 'Test', mode: 'Flat', videoPhoto: 'Video', fov: 'Example', aspect: '16:9', min: 20, max: 90 };
  const check = async args => json(await call('studio_camera_caps', { camera: 'test', angle: 90, ...args })).validation.valid;
  await writeFile(profile, JSON.stringify([rule, { ...rule, aspect: '1:1' }]));
  assert.equal(await check({}), null);
  assert.equal(await check({ aspect: '16:9' }), true);
  assert.equal(await check({ aspect: '16:9', angle: 91 }), false);
  assert.equal(await check({ camera: 'Unknown' }), null);
  await writeFile(profile, JSON.stringify([{ ...rule, min: 100 }]));
  assert.ok((await call('studio_camera_caps', {})).isError);
});
