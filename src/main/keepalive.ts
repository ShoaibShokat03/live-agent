/** Start with Windows, and start again if JARVIS closes by accident. */
import { app } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { log } from './logger';

const flag = () => path.join(app.getPath('userData'), 'quit.flag');
const testing = () => !!(process.env.JARVIS_OFFLINE_TEST || process.env.JARVIS_SELFTEST || process.env.JARVIS_NO_WATCHDOG);

/** The development copy runs as "electron.exe <folder>": Windows must start it the same way. */
export function startWithWindows(on: boolean) {
  if (process.platform !== 'win32' && process.platform !== 'darwin') return;
  const args = app.isPackaged ? ['--autostart'] : [app.getAppPath(), '--autostart'];
  app.setLoginItemSettings({ openAtLogin: on, path: process.execPath, args });
}

export function keepAlive(on: boolean) {
  try {
    fs.rmSync(flag(), { force: true });
  } catch {}
  if (!on || testing()) return;
  const script = path.join(__dirname, 'watchdog.js');
  if (!fs.existsSync(script)) return;
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  const args = [script, String(process.pid), flag(), process.execPath, ...(app.isPackaged ? [] : [app.getAppPath()])];
  spawn(process.execPath, args, { detached: true, stdio: 'ignore', env, windowsHide: true }).unref();
  log('info', 'app', 'Keep-alive is on');
}

/** The user chose Quit: do not start again. */
export function quitOnPurpose() {
  try {
    fs.writeFileSync(flag(), String(Date.now()));
  } catch {}
}
