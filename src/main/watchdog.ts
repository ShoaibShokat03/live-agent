/**
 * Keeps JARVIS running: started by JARVIS as a tiny separate process (Node, no window). If JARVIS
 * closes without the user choosing Quit, it is started again. At most 3 restarts in 5 minutes,
 * so a JARVIS that keeps failing does not loop forever.
 *
 * Arguments: <pid of JARVIS> <quit flag file> <exe> [app folder]
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const [pid, flag, exe, appDir] = process.argv.slice(2);
const history = `${flag}.restarts`;

const alive = (p: number) => {
  try {
    process.kill(p, 0);
    return true;
  } catch {
    return false;
  }
};

const timer = setInterval(() => {
  if (alive(Number(pid))) return;
  clearInterval(timer);
  // A moment's wait: a stop that takes down every JARVIS process ends this one too.
  setTimeout(() => {
    if (fs.existsSync(flag)) return process.exit(0); // the user chose Quit
    const now = Date.now();
    const recent = (fs.existsSync(history) ? fs.readFileSync(history, 'utf8').split(',').map(Number) : []).filter((t) => now - t < 5 * 60_000);
    if (recent.length >= 3) return process.exit(0);
    fs.writeFileSync(history, [...recent, now].join(','));
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    spawn(exe, appDir ? [appDir, '--restarted'] : ['--restarted'], { detached: true, stdio: 'ignore', env, windowsHide: false }).unref();
    process.exit(0);
  }, 4000);
}, 3000);
