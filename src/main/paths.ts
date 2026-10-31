import { app } from 'electron';
import path from 'node:path';

/**
 * Writable folder for large downloads and caches (voice/wake models, JARVIS's browser profile).
 * Dev: <project>/.cache. Installed: the app folder is a read-only archive, so use the per-user
 * data folder. Override with JARVIS_DATA_DIR (e.g. to put models on another drive).
 */
export const dataDir = () =>
  process.env.JARVIS_DATA_DIR || (app.isPackaged ? path.join(app.getPath('userData'), 'cache') : path.join(app.getAppPath(), '.cache'));
