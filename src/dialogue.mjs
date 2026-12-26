// studio_dialogue: local first-audio-stream analysis and stereo WAV mixdown.
import { z } from 'zod';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createReadStream } from 'node:fs';
import { stat, writeFile, realpath } from 'node:fs/promises';
import { resolve, dirname, basename, join } from 'node:path';

const run = promisify(execFile);
const file = z.string().min(1).refine(s => !/^[\\/]{2}|:/.test(s.replace(/^[a-z]:[\\/]/i, '')), 'Local paths only');
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const dialogueSchema = {
  action: z.enum(['analyze', 'rights', 'mix']).default('analyze'),
  source: file.optional().describe('Dialogue or production audio/video, up to 10 minutes'),
  music: file.optional().describe('Separate music bed; loops if short'),
  evidence: file.optional().describe('Local license or permission document'),
  confirmation: z.object({ confirmed: z.literal(true), musicSha256: digest, evidenceSha256: digest }).optional()
    .describe('Only after the user confirms permission for this use and the exact rights hashes'),
  output: file.optional().describe('New stereo WAV for mix only'),
  musicDb: z.number().min(-60).max(0).default(-9),
  duckDb: z.number().min(-48).max(-1).default(-15),
};

async function local(path) {
  if (!path) throw Error('Missing required local file');
  const name = file.parse(await realpath(path));
  const info = await stat(name);
  if (!info.isFile() || !info.size) throw Error('Expected nonempty regular file');
  return name;
}

async function hash(path) {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(path)) h.update(chunk);
  return h.digest('hex');
}

async function bind({ music, evidence, confirmation }) {
  const [musicSha256, evidenceSha256] = await Promise.all([hash(music), hash(evidence)]);
  if (musicSha256 === evidenceSha256) throw Error('Separate rights evidence required');
  if (confirmation && (musicSha256 !== confirmation.musicSha256 || evidenceSha256 !== confirmation.evidenceSha256)) {
    throw Error('Rights hash mismatch; review both files again');
  }
  return { musicSha256, evidenceSha256, confirmed: !!confirmation, licenseVerified: false };
}

const rate = 48000;
const frame = rate / 50;
async function decode(path, seconds = 601) {
  const { stdout } = await run('ffmpeg', ['-nostdin', '-v', 'error', '-xerror', '-protocol_whitelist', 'file',
    '-format_whitelist', 'wav,mp3,flac,ogg,aac,mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,aiff',
    '-i', path, '-map', '0:a:0', '-t', String(seconds), '-ar', String(rate), '-ac', '2', '-f', 's16le', 'pipe:1'],
  { encoding: 'buffer', windowsHide: true, timeout: 120000, maxBuffer: rate * 4 * 602 });
  if (!stdout.length || stdout.length > rate * 4 * 600) throw Error('Expected audio up to 600 seconds');
  return new Int16Array(stdout.buffer, stdout.byteOffset, stdout.length / 2);
}

// Look for syllabic modulation, rejecting stationary tones and broadband hiss.
function detect(pcm) {
  const levels = [];
  const samples = pcm.length / 2;
  let previous = 0, high = 0;
  for (let i = 0; i < samples; i += frame) {
    let energy = 0, crossings = 0, peak = 0;
    for (let j = i; j < Math.min(samples, i + frame); j++) {
      const x = (pcm[j * 2] + pcm[j * 2 + 1]) / 65536;
      const y = x - previous + 0.985 * high;
      if (y * high < 0) crossings++;
      high = y;
      previous = x;
      energy += y * y;
      peak = Math.max(peak, Math.abs(y));
    }
    const rms = Math.sqrt(energy / frame);
    levels.push({ db: 20 * Math.log10(rms + 1e-8), voiced: crossings >= 3 && crossings < 115 && peak > 1.65 * rms });
  }
  const sorted = levels.map(x => x.db).sort((a,b) => a-b);
  const floor = Math.max(-55, Math.min(sorted[Math.floor(sorted.length * .15)] + 5, sorted[Math.floor(sorted.length * .95)] - 12));
  const spans = [];
  levels.forEach(({ db, voiced }, i) => {
    if (!voiced || db < floor) return;
    const window = levels.slice(Math.max(0, i - 6), i + 7).map(x => x.db);
    if (Math.max(...window) - Math.min(...window) < 3) return;
    const last = spans.at(-1);
    if (!last || i - last.end > 15) spans.push({ start: i, end: i + 1, hits: 1 });
    else { last.end = i + 1; last.hits++; }
  });
  return spans.filter(s => s.hits >= 4).map(s => ({ startSec: Math.max(0, s.start - 3) / 50,
    endSec: Math.min(samples / rate, (s.end + 6) / 50) }));
}

function render(audio, bed, intervals, musicDb, duckDb) {
  const wav = Buffer.alloc(44 + audio.byteLength);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 4, 28);
  wav.writeUInt16LE(4, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(audio.byteLength, 40);
  const base = 10 ** (musicDb / 20), reduction = 1 - 10 ** (duckDb / 20);
  let next = 0, peak = 32767;
  for (let i = 0; i < audio.length; i += 2) {
    const t = i / (2 * rate);
    while (next < intervals.length && t > intervals[next].endSec) next++;
    const attack = next < intervals.length ? 1 + (t - intervals[next].startSec) / .08 : 0;
    const release = next ? 1 - (t - intervals[next - 1].endSec) / .3 : 0;
    const gain = base * (1 - reduction * Math.min(1, Math.max(0, attack, release)));
    for (let j = i; j < i + 2; j++) peak = Math.max(peak, Math.abs(audio[j] + gain * bed[j % bed.length]));
    wav.writeFloatLE(gain, 44 + i * 2); // reuse output space for the envelope until peak is known
  }
  const scale = 32767 / peak;
  for (let i = 0; i < audio.length; i += 2) {
    const gain = wav.readFloatLE(44 + i * 2);
    for (let j = i; j < i + 2; j++) wav.writeInt16LE(Math.round(scale * (audio[j] + gain * bed[j % bed.length])), 44 + j * 2);
  }
  return { wav, scale };
}

export async function dialogue(input) {
  const opts = z.object(dialogueSchema).strict().parse(input);
  const { action, confirmation, musicDb, duckDb } = opts;
  if (action === 'mix' && (!confirmation || !opts.output?.match(/\.wav$/i))) throw Error('Mix requires confirmation and new WAV output');
  let rights;
  if (action !== 'analyze') {
    opts.music = await local(opts.music);
    opts.evidence = await local(opts.evidence);
    rights = await bind(opts);
    if (action === 'rights') return rights;
  }
  const audio = await decode(await local(opts.source));
  const durationSec = audio.length / (2 * rate);
  const intervals = detect(audio);
  const report = { durationSec, intervals, detector: 'Heuristic speech candidates; music and noise can cause errors.' };
  if (action === 'analyze') return report;
  const output = join(file.parse(await realpath(dirname(resolve(opts.output)))), basename(opts.output));
  const bed = await decode(opts.music, durationSec);
  await bind(opts); // reject changes during decode
  const { wav, scale } = render(audio, bed, intervals, musicDb, duckDb);
  await writeFile(output, wav, { flag: 'wx' });
  const outputSha256 = await hash(output);
  if (outputSha256 !== createHash('sha256').update(wav).digest('hex')) throw Error('Output verification failed');
  return { ...report, output, outputSha256, musicDb, duckDb, scale, rights };
}
