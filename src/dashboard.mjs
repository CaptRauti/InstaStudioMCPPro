import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { studioDir } from './studio-path.mjs';

export function dashboardInventory(root = studioDir()) {
  if (!root) throw Error('Studio installation not found');
  const script = fileURLToPath(new URL('./dashboard_inventory.py', import.meta.url));
  return JSON.parse(execFileSync('python', ['-I','-B',script,root], {windowsHide:true,timeout:10000,encoding:'utf8'}));
}
