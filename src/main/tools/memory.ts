import { forget, forgetEverything, learnFile, learnText, recall, remember } from '../memory-store';
import { resolvePath } from './files';
import { obj, type ToolDef } from './registry';

/** Long-term memory and knowledge: kept on this PC, searched by meaning, see memory-store.ts. */
export const memoryTools: ToolDef[] = [
  {
    name: 'remember',
    description:
      'Save something for the future: a fact about the user or their world, or (kind "rule") how they want you to behave from now on. ' +
      'Write one clear English sentence in the third person, e.g. "The user\'s wife is called Sara." Changed facts replace old ones automatically. Never save passwords or card numbers.',
    parameters: obj({ fact: { type: 'string' }, kind: { type: 'string', enum: ['fact', 'rule'], default: 'fact' } }, ['fact']),
    run: ({ fact, kind }) => remember(fact, kind),
  },
  {
    name: 'recall',
    description:
      'Search everything you know, by meaning: facts about the user, learned documents and past conversations. Use it BEFORE saying you do not know something about the user. Empty query lists the saved facts.',
    parameters: obj({ query: { type: 'string', default: '' } }),
    async run({ query }) {
      const found = await recall(query);
      return found.length ? { found } : { found: [], note: 'Nothing saved about this.' };
    },
  },
  {
    name: 'forget',
    description: 'Delete ONE saved memory or learned document, by its text or title. "everything" erases all of it (the user is asked first).',
    parameters: obj({ what: { type: 'string' } }, ['what']),
    timeoutMs: 75000,
    async run({ what }, ctx) {
      if (/^(everything|all|sab|sab kuch|all memor(y|ies))$/i.test(what.trim())) {
        if (!(await ctx.ask('Erase all memory', 'Every saved fact, learned document and past conversation will be deleted. This cannot be undone.'))) throw new Error('The user kept the memories.');
        forgetEverything();
        return { forgot: 'everything' };
      }
      return forget(what);
    },
  },
  {
    name: 'learn',
    description: 'Add knowledge you can use later: give the path of a PDF, Word or text file, or a title and the text itself. Afterwards answer questions about it with recall.',
    parameters: obj({ file: { type: 'string', description: 'Path of the file' }, title: { type: 'string' }, text: { type: 'string' } }),
    timeoutMs: 120000,
    async run({ file, title, text }) {
      if (file) return learnFile(resolvePath(file));
      if (text) return learnText(title || text.slice(0, 40), text);
      throw new Error('Give a file or some text');
    },
  },
];
