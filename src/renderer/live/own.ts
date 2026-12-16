/**
 * Requests about JARVIS itself, understood instantly without a model: remember, forget, what do you
 * know, and changing its own settings. Works on the raw sentence because names need their capitals.
 */
import { factsIn, toFact } from '../../shared/facts';
import type { MemoryHit } from '../../shared/types';
import type { Quick } from './quick';

/** "The user's car is red" -> "your car is red", for saying it back. */
export function toYou(fact: string): string {
  return fact
    .replace(/\bthe user's\b/gi, 'your')
    .replace(/\bthe user is\b/gi, 'you are')
    .replace(/\bthe user has\b/gi, 'you have')
    .replace(/\bthe user was\b/gi, 'you were')
    .replace(/\bthe user (studies)\b/gi, 'you study')
    .replace(/\bthe user (watch|teach|go|wish|pass)es\b/gi, 'you $1')
    .replace(/\bthe user (\w+?)s\b/gi, 'you $1')
    .replace(/\bthe user\b/gi, 'you')
    .replace(/[.\s]+$/, '');
}

const set = (setting: string, value: string): Quick => ({ call: { name: 'my_settings', args: { setting, value } }, say: (r) => r?.say ?? 'Done.' });
const save = (fact: string, kind: 'fact' | 'rule', say?: string): Quick => ({
  call: { name: 'remember', args: { fact, kind } },
  say: (r) => (r?.already ? 'I already have that saved.' : r?.replaced ? "Updated. I've replaced what I had before." : say ?? "I'll remember that."),
});

const ON = '(?:on|enable|start|chalu)', OFF = '(?:off|disable|stop|band)';
const toggle = (what: string) => ({ on: new RegExp(`^(?:turn |switch )?${ON} (?:the |your )?(?:${what})$|^(?:turn |switch )?(?:the |your )?(?:${what}) ${ON}$`, 'i'), off: new RegExp(`^(?:turn |switch )?${OFF} (?:the |your )?(?:${what})$|^(?:turn |switch )?(?:the |your )?(?:${what}) ${OFF}$`, 'i') });
const THINK = toggle('thinking|thinking mode|deep thinking'), WAKE = toggle('wake ?word|wake on name'), PAUSE = toggle('review pause|safety pause');

const RULES: [RegExp, (m: RegExpMatchArray) => Quick][] = [
  // ---- which brain ----
  [/^(?:go|work|run|switch to|use|turn on|stay)(?: the| in)? (?:offline|local)(?: mode| model| ai)?(?: only)?$|^offline (?:mode|ho jao)(?: on| karo)?$/i, () => set('engine', 'offline')],
  [/^(?:go|switch to|use|turn on)(?: the)? (?:online|gemini|cloud|google)(?: mode| model| ai)?$|^online (?:mode|ho jao)(?: on| karo)?$/i, () => set('engine', 'gemini')],
  [/^(?:use|switch to|go)(?: the)? (?:automatic|auto)(?: mode| engine)?$/i, () => set('engine', 'auto')],
  [/^(?:use|switch to|change to|change (?:your |the )?model to)(?: the| a| your)? (fast(?:est|er)?|small(?:est|er)?|best|smart(?:est|er)?|automatic) ?(?:local )?(?:model)?$/i, (m) => set('local_model', m[1])],
  [/^(?:use|switch to|change (?:your |the )?model to|load)(?: the)? ((?:gemma|qwen|llama|mistral|phi|deepseek|granite|smollm)[\w.: -]*?)(?: model)?$/i, (m) => set('local_model', m[1])],
  // ---- how it talks ----
  [/^(?:talk|speak|bolo)(?: a (?:bit|little))? (faster|slower|quicker|normally|tez|ahista)$|^(tez|ahista) bolo$/i, (m) => set('speaking_speed', (m[1] ?? m[2]).replace(/quicker/i, 'faster'))],
  [/^(?:use|switch to|change (?:your voice )?to|i want)(?: a| the)? (female|woman'?s?|girl'?s?|lady'?s?|male|man'?s?|boy'?s?)(?: voice)?$/i, (m) => set('voice', m[1].replace(/'?s$/i, ''))],
  [/^(?:give(?: me)?|use|i want|keep)(?: your)? (short(?:er)?|brief|long(?:er)?|detailed|full|normal) (?:answers?|replies|responses)$/i, (m) => set('reply_length', m[1])],
  [/^(?:be|make it|talk) (?:more )?(brief|detailed)$/i, (m) => set('reply_length', m[1])],
  [/^be (?:more|less) creative$/i, (m) => set('creativity', /more/i.test(m[0]) ? 'more' : 'less')],
  [/^(?:be|become|switch to|change to|i want)(?: the)? (friday|jarvis)$/i, (m) => set('persona', m[1])],
  [/^(?:change your name to|your (?:new )?name is(?: now)?|i(?:'ll| will) call you|tumhara naam) ([\p{L}\p{N}][\p{L}\p{N} .-]{1,22}?)(?: hai| now)?$/iu, (m) => set('name', m[1])],
  [/^(?:call me|address me as|mujhe) (?!(?:an?|the|when|if|back|on|at|later|tomorrow) )([\p{L}][\p{L} .'-]{0,24}?)(?: kaho| bulao| from now on)?$/iu, (m) => (/^mujhe/i.test(m[0]) && !/(kaho|bulao)$/i.test(m[0]) ? (null as any) : set('call_me', m[1]))],
  // ---- how it works ----
  [/^(?:move|make) (?:the |your )?(?:cursor|mouse|pointer)(?: move)? (faster|slower|fast|slow|normal(?:ly)?|instant(?:ly)?)$/i, (m) => set('cursor_speed', m[1])],
  [/^think (?:harder|deeper|longer|more)$/i, () => set('thinking', 'on')],
  [THINK.on, () => set('thinking', 'on')], [THINK.off, () => set('thinking', 'off')],
  [WAKE.on, () => set('wake_word', 'on')], [WAKE.off, () => set('wake_word', 'off')],
  [PAUSE.on, () => set('review_pause', 'on')], [PAUSE.off, () => set('review_pause', 'off')],
  [/^(?:open|show)(?: me)? (?:your|jarvis|friday|agent|assistant|model|memory)(?:'s)? (?:settings|memory|memories)$|^apni settings (?:kholo|dikhao)$/i, (m) => ({ control: /memor/i.test(m[0]) ? 'memory' : 'settings' })],
  [/^(?:what|which) (?:ai )?model are you (?:using|running)(?: on)?$|^(?:what|which) model is (?:this|running)$/i, () => ({ call: { name: 'my_settings', args: {} }, say: (r) => (/offline/.test(r?.engine) || !r?.gemini_key_saved ? `I'm running on ${String(r?.local_model).replace(/^automatic \((.+)\)$/, '$1, chosen automatically')}.` : `Gemini model ${r.gemini_model}, with ${r.local_model} as the offline one.`) })],
  // ---- voices ----
  [/^(?:remember|learn|save|recogni[sz]e|store) my voice(?: as (.+?))?$|^meri (?:awaz|awaaz) yaad (?:karo|rakho|kar lo)$/i, (m) => ({ control: 'voice', name: m[1] })],
  [/^(?:i am|i'm|my name is|this is) ([\p{L} .'-]{2,30}?)[, ]+(?:and |please )*(?:remember|learn|save) my voice$/iu, (m) => ({ control: 'voice', name: m[1] })],
  [/^(?:who am i|who is (?:this|talking|speaking)|who's (?:this|talking|speaking)|do you (?:know|recogni[sz]e) (?:my voice|me)|am i (?:a )?(?:man|woman|male|female|boy|girl)(?: or .+)?|mai?n kaun (?:hoon|hun))$/i, () => ({
    call: { name: 'who_is_speaking', args: {} },
    say: (r) => (r?.name ? `You are ${r.name}.` : `I don't recognise the voice yet.${r?.sex ? ` It sounds like a ${r.sex === 'male' ? 'man' : 'woman'}.` : ''} Say: remember my voice, and I will know you next time.`),
  })],
  // ---- memory ----
  [/^(?:learn|teach yourself|study|read and remember) (?:from )?(?:a|the|this|my|some)? ?(?:new )?(?:document|file|pdf|knowledge)$/i, () => ({ control: 'learn' })],
  [/^(?:learn|teach yourself|study|read and remember) (?:from )?(?:the |this |my )?(?:document |file |pdf )?"?([a-z]:\\.+?|\S+\.(?:pdf|docx|txt|md|csv|html?))"?$/i, (m) => ({ call: { name: 'learn', args: { file: m[1] } }, say: (r) => `I've read it and learned ${r?.parts ?? 'all'} part${r?.parts === 1 ? '' : 's'}. Ask me about it any time.` })],
  [/^(?:tell me )?(?:what|everything) (?:do )?you (?:know|remember)(?: about me)?$|^(?:list|show|read)(?: me)? (?:my |your |all )?memories$|^(?:tum )?(?:mere|mujhe) (?:bare mein|baare mein) kya (?:jante|jaante|yaad).*$/i, () => ({
    call: { name: 'recall', args: { query: '' } },
    say: (r) => {
      const all: MemoryHit[] = r?.found ?? [];
      if (!all.length) return 'Nothing yet. Tell me something to remember.';
      return `${all.slice(0, 6).map((f) => toYou(f.text).replace(/^./, (c) => c.toUpperCase())).join('. ')}.${all.length > 6 ? ` And ${all.length - 6} more. You can see them all in my settings, under Memory.` : ''}`;
    },
  })],
  [/^(?:forget|delete|erase|clear)(?: about)? (?:everything|all(?: your| my)? memor(?:y|ies)|your(?: whole)? memory|all)(?: (?:you know|about me|you know about me))?$|^sab (?:kuch )?bhool jao$/i, () => ({ call: { name: 'forget', args: { what: 'everything' } }, say: 'Done. My memory is empty.' })],
  [/^(?:forget|never mind|nevermind)(?: about)?(?: it| that| this| what i(?: just)? said)?$/i, () => ({ control: 'stop' })],
  [/^forget (?:that |about |the fact that )?(.{3,})$/i, (m) => ({
    call: { name: 'forget', args: { what: toFact(m[1]).replace(/\.$/, '') } },
    say: (r) => (r?.forgot ? `Forgotten: ${toYou(r.forgot)}.` : r?.not_sure?.length ? `Which one? ${r.not_sure.map(toYou).join(', or ')}.` : "I don't have anything saved about that."),
  })],
];

const KEEP = /^(?:remember|note down|make a note|note|keep in mind|memori[sz]e|save (?:in|to) (?:your )?memory|yaad rakh(?:na|o|lo)?)\b[ ,:]*(?:that |ke |k |this ?[:,]? )?(.+)$/i;
/** It has to state something. "Remember my birthday" alone says nothing to save. */
const STATES = /\b(is|are|was|were|am|i'm|have|has|had|likes?|loves?|hates?|prefers?|lives?|works?|wants?|needs?|uses?|drives?|goes|go|will|hai|hain|always|never|every|on|at)\b|[:=\d]/i;

export function ownCommand(raw: string): Quick | null {
  const asked = /\?\s*$/.test(raw);
  const t = raw
    .trim()
    .replace(/^(?:hey |ok |okay )?(?:jarvis|friday)[ ,:]+(?=\S+ )/i, '')
    .replace(/^(?:please|kindly|can you|could you|would you)\s+/i, '')
    .replace(/[,\s]*(?:please|plz)?[.!?\s]*$/i, '');
  if (!t || t.length > 600) return null;
  if (t.length < 120) {
    for (const [re, make] of RULES) {
      const m = t.match(re);
      const q = m && make(m);
      if (q) return q;
    }
  }
  const keep = !asked && t.match(KEEP);
  if (keep && !/^(when|what|where|how|who|me|the time)\b/i.test(keep[1])) {
    const todo = keep[1].match(/^to (.+)$/i);
    const rule = keep[1].match(/^(?:to )?((?:from now on|always|never|you (?:should|must)).+)$/i);
    if (rule && !/^(?:from now on,? )?i\b/i.test(rule[1])) return save(`${rule[1][0].toUpperCase()}${rule[1].slice(1)}.`, 'rule', 'Understood. I will do that from now on.');
    if (todo) return save(`To do: ${todo[1]}.`, 'fact', "Noted. I'll keep it in mind.");
    if (keep[1].split(/\s+/).length >= 3 && STATES.test(keep[1])) return save(toFact(keep[1]), 'fact');
  }
  // Said in passing, with nothing else asked.
  const [passing] = asked ? [] : factsIn(t);
  if (passing) return save(passing.text, passing.kind, passing.kind === 'rule' ? 'Understood. I will do that from now on.' : /^The user's name is/.test(passing.text) ? `Nice to meet you, ${passing.text.slice(19, -1)}.` : "Good to know. I'll remember that.");
  return null;
}
