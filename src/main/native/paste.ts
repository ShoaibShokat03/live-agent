import { clipboard } from 'electron';
import { chord } from './win32';

let users: string | null = null; // what the user had copied, until it is put back
let timer: ReturnType<typeof setTimeout> | undefined;

/**
 * Paste text into the focused field: instant and Unicode-safe. The user's clipboard comes back later,
 * because a busy PC needs a moment before the program really takes the text.
 */
export async function paste(text: string, selectAll = false) {
  clearTimeout(timer);
  users ??= await Promise.resolve(clipboard.readText()).catch(() => '');
  await clipboard.writeText(text);
  if (selectAll) await chord('ctrl+a'); // ⌘A on macOS (chord translates)
  await chord('ctrl+v');
  timer = setTimeout(async () => {
    const back = users ?? '';
    users = null;
    // Something new was copied meanwhile: leave it.
    if ((await Promise.resolve(clipboard.readText()).catch(() => text)) === text) await Promise.resolve(clipboard.writeText(back)).catch(() => {});
  }, 1500);
}
