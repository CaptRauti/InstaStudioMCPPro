import test from 'node:test';
import assert from 'node:assert/strict';
import { gracefulStop } from '../src/pipeline.mjs';

const home = 'Projektbibliothek Neues Projekt Erstelle ein Video';
for (const [label, text, pid, expected] of [
  ['confirmed library', home, 42, 2],
  ['save dialog', home + ' Speichern', 42, 1],
  ['active export', home + ' 45%', 42, 1],
  ['editor', 'Projektbibliothek Abgespieltes Projekt', 42, 1],
  ['new instance after OCR', home, 43, 1],
]) {
  test(`second close: ${label}`, async () => {
    let probes = 0, closes = 0;
    const r = await gracefulStop(20000, cmd => {
      if (cmd.includes('CloseMainWindow')) { closes++; return 'True'; }
      return ++probes <= 3 ? '[42]' : probes === 4 ? `[${pid}]` : '[]';
    }, async () => {}, () => text);
    assert.equal(closes, expected);
    assert.equal(r.ok, pid === 42);
  });
}

for (const [name, replies, ok] of [
  ['already closed', ['[]'], true],
  ['confirmed exit', ['[42]', 'True', '[]'], true],
  ['timeout', ['[42]', 'True', '[42]'], false],
  ['refused', ['[42]', 'False', '[42]'], false],
  ['process replaced', ['[42]', 'True', '[43]'], false],
  ['ambiguous', ['[42,43]'], false],
  ['bad probe', ['null'], false],
  ['probe failed after close', ['[42]', 'True', ''], false],
]) {
  test(`Studio shutdown: ${name}`, async () => {
    const commands = [];
    const result = await gracefulStop(0, cmd => {
      commands.push(cmd);
      return replies[commands.length - 1];
    }, async () => {});
    assert.equal(result.ok, ok);
    assert.equal(commands.length, replies.length);
    assert.doesNotMatch(commands.join(' '), /Stop-Process|taskkill|\.Kill\(/i);
    assert.equal(commands.filter(cmd => cmd.includes('CloseMainWindow')).length, replies.length === 3 ? 1 : 0);
  });
}
