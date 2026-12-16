/** Turns what the user says about themselves into facts worth keeping. Pure text rules, no model. */

const JUST_NOW = /\b(slow|frozen|stuck|broken|not working|hot|open|closed|loading|down|busy|here|tired|hungry|right now|today)\b/i;
const THINGS =
  'name|wife|husband|son|daughter|mother|father|mom|dad|brother|sister|friend|birthday|anniversary|address|email|company|business|job|boss|manager|team|client|project|dog|cat|car|bike|school|university|doctor|hobby|city|country|language|timezone|(?:favou?rite|preferred) [\\w ]{2,30}';

const third = (v: string) => (v === 'study' ? 'studies' : /(ch|sh|s|x|o)$/.test(v) ? `${v}es` : `${v}s`);

/** "my car is red" -> "The user's car is red." Stored in the third person so it stays clear later. */
export function toFact(said: string): string {
  const s = said
    .trim()
    .replace(/[.!\s]+$/, '')
    .replace(/^(that|ke) /i, '')
    .replace(/\bI am\b|\bI'm\b/gi, 'the user is')
    .replace(/\bI have\b|\bI've\b/gi, 'the user has')
    .replace(/\bI was\b/gi, 'the user was')
    .replace(/\bI (like|love|hate|prefer|live|work|want|need|use|drive|own|play|study|speak|drink|eat|wake|go|run|teach)\b/gi, (_, v: string) => `the user ${third(v.toLowerCase())}`)
    .replace(/\bI\b/g, 'the user')
    .replace(/\b(my|mine)\b/gi, "the user's")
    .replace(/\bme\b/gi, 'the user');
  return `${s.charAt(0).toUpperCase()}${s.slice(1)}.`;
}

export interface Learned { text: string; kind: 'fact' | 'rule' }

/** Facts the user states in passing ("my wife's name is Sara", "from now on reply in Urdu"). */
export function factsIn(said: string): Learned[] {
  const s = said.trim();
  if (s.includes('?') || s.length > 160 || s.split(/\s+/).length < 3) return [];
  let m = s.match(/^(?:hi|hello|hey|salam)?[, ]*(?:my name is|mera naam) ([\p{L} .'-]{2,40}?)(?: hai| he)?[.!]?$/iu);
  if (m) return [{ text: `The user's name is ${m[1].trim()}.`, kind: 'fact' }];
  // "Never send that email" is about one email; a lasting rule names no particular thing.
  if (/^from now on\b/i.test(s) || (/^(always|never|hamesha) (?:please )?(reply|answer|respond|speak|talk|say|call|use|give|ask|tell|keep|finish|start|end|open|explain|be)\b/i.test(s) && !/\b(that|this|these|those|it)\b/i.test(s))) return [{ text: `${s.replace(/[.!\s]+$/, '')}.`, kind: 'rule' }];
  m = s.match(new RegExp(`^(?:by the way,? |and |also )?(my (?:${THINGS})(?:'s [\\w ]{2,20})? (?:is|are|was) .{2,90})$`, 'i'));
  if (m && !JUST_NOW.test(m[1])) return [{ text: toFact(m[1]), kind: 'fact' }];
  m = s.match(/^(?:by the way,? |and |also )?(i (?:live in|work (?:at|for|as|in)|was born|study at|prefer|am allergic to) .{2,90})$/i);
  if (m && !JUST_NOW.test(m[1])) return [{ text: toFact(m[1]), kind: 'fact' }];
  return [];
}

/** Things that must never sit in a plain memory file. */
export function isSecret(text: string): boolean {
  if (/\b(password|passcode|passphrase|pin ?(?:code|number)|atm pin|otp|cvv|cvc|api ?key|secret key|private key|seed phrase)\b/i.test(text) && /\b(is|hai|are)\b|[:=]/i.test(text)) return true;
  return (text.match(/\b\d(?:[ -]?\d){12,18}\b/g) ?? []).some((n) => {
    let sum = 0;
    [...n.replace(/\D/g, '')].reverse().forEach((d, i) => (sum += i % 2 ? ((+d * 2) % 10) + (+d > 4 ? 1 : 0) : +d));
    return sum % 10 === 0; // card number checksum
  });
}
