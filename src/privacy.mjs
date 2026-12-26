import { execFile } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { z } from 'zod';

const worker = fileURLToPath(new URL('../scripts/privacy.py', import.meta.url));
const local = z.string().refine(p => isAbsolute(p) && !/^[/\\]{2}/.test(p) &&
  !/[:\0]/.test(p.replace(/^[a-z]:[/\\]/i, '')), 'Expected an absolute local path');
export const privacySchema = {
  file: local.describe('Local flat MP4, MOV, M4V, AVI or MKV video'),
  action: z.enum(['detect', 'pixelate']).default('detect'),
  target: z.enum(['faces', 'people', 'both']).default('both'),
  output: local.optional().describe('Required only for pixelate: new silent MP4; review before sharing'),
};

export async function privacy(input) {
  const { file, action, target, output } = z.object(privacySchema).strict().parse(input);
  if ((action === 'pixelate') !== Boolean(output) || (output && !/\.mp4$/i.test(output))) {
    throw Error('Only pixelate requires a new .mp4 output; omit output for detect');
  }
  const args = [worker, file, '--target', target];
  if (output) args.push('--output', output);
  const { stdout } = await promisify(execFile)(process.env.INSTA360_PYTHON || 'python', args, {
    windowsHide: true, encoding: 'utf8',
  });
  return JSON.parse(stdout);
}
