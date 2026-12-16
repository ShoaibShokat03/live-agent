/**
 * Pause before clicks that are hard to undo. Sending, posting or deleting gets a short countdown
 * the user can cancel (move the mouse, Escape twice or STOP); spending money needs a clear yes.
 */
import { getConfig } from '../config';
import { guard } from '../guard';
import type { ToolContext } from './registry';

const MONEY = /\b(pay|pay now|buy|buy now|purchase|place (your )?order|order now|checkout|check out|transfer|withdraw|donate)\b/i;
const RISKY = /\b(send|submit|post|publish|delete|remove|erase|uninstall|discard|don.?t save|sign out|log ?out|shut ?down|restart|reset|empty recycle bin|replace|overwrite)\b/i;
const SECONDS = 3;

export const riskOf = (label: string): 'money' | 'risky' | null => (MONEY.test(label) ? 'money' : RISKY.test(label) ? 'risky' : null);

export async function beforeClick(ctx: ToolContext, label: string) {
  const risk = riskOf(label);
  if (!risk) return;
  if (risk === 'money') {
    const ok = await ctx.ask('Spending money', `JARVIS wants to click "${label}".`);
    if (!ok) throw new Error('The user did not approve this payment step. Do not retry.');
    return guard.check();
  }
  if (!getConfig().reviewPause) return;
  ctx.emit('fx', { type: 'review', label, seconds: SECONDS });
  await guard.sleep(SECONDS * 1000);
}