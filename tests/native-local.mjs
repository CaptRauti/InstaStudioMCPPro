// Diagnostic for the private offline kit, not a sandbox or Studio launcher.
import { registerHooks, isBuiltin } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
const base = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export function localFile(file) {
  const rel = path.relative(base, file);
  if (!rel || path.isAbsolute(rel) || rel.split(path.sep)[0] === '..') throw Error('Outside kit');
  const s = fs.lstatSync(file);
  if (!s.isFile() || s.nlink !== 1 || path.relative(file, fs.realpathSync.native(file))) throw Error('Unsafe kit file');
  return file;
}
registerHooks({resolve(specifier, context, next) {
  const result = next(specifier, context);
  if (!isBuiltin(result.url)) localFile(fileURLToPath(result.url));
  return result;
}});
