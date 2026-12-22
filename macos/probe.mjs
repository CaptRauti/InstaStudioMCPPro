import { status, inspect } from './inspect.mjs';
const report = await status();
if (process.argv[2]) {
  try { report.timeline = await inspect(process.argv[2]); }
  catch { report.error = 'Unsupported or unreadable timeline snapshot'; process.exitCode = 1; }
}
console.log(JSON.stringify(report, null, 2));
