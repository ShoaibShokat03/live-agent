/** File management: copy/move/rename/delete (Recycle Bin), folders, zip, info, instant search, recent files. */
import { app, shell } from 'electron';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { resolvePath } from './files';
import { obj, type ToolDef } from './registry';

const ps = (script: string, timeout = 60000) =>
  new Promise<string>((resolve, reject) =>
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout, maxBuffer: 16 << 20 }, (e, out, err) =>
      e ? reject(new Error((err || e.message).toString().trim().split('\n')[0])) : resolve(out),
    ),
  );
const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
const isMac = process.platform === 'darwin';
const sh = (cmd: string, args: string[], cwd?: string, timeout = 600000) =>
  new Promise<string>((resolve, reject) =>
    execFile(cmd, args, { cwd, timeout, maxBuffer: 16 << 20 }, (e, out, err) => (e ? reject(new Error(String(err || e.message).trim().split('\n')[0])) : resolve(out))),
  );
const fmt = (n: number) => (n < 1024 ? `${n} B` : n < 1 << 20 ? `${(n / 1024).toFixed(1)} KB` : n < 1 << 30 ? `${(n / (1 << 20)).toFixed(1)} MB` : `${(n / (1 << 30)).toFixed(2)} GB`);

async function exists(p: string) {
  return fs.stat(p).then(() => true, () => false);
}

/** "report.docx" → "report (2).docx" if taken. */
async function freeName(p: string) {
  if (!(await exists(p))) return p;
  const { dir, name, ext } = path.parse(p);
  for (let i = 2; i < 1000; i++) {
    const c = path.join(dir, `${name} (${i})${ext}`);
    if (!(await exists(c))) return c;
  }
  throw new Error('Too many duplicates');
}

/** Destination: if it's an existing folder, keep the source's file name inside it. */
async function destFor(src: string, to: string) {
  const dest = resolvePath(to);
  const st = await fs.stat(dest).catch(() => null);
  return st?.isDirectory() ? path.join(dest, path.basename(src)) : dest;
}

/** macOS Spotlight search (the Mac's equivalent of the Windows Search index). */
async function spotlight(o: { name?: string; contains?: string; folder?: string; kind?: string; limit: number }) {
  const esc = (s: string) => s.replace(/["\\]/g, '');
  const parts: string[] = [];
  if (o.name) parts.push(`kMDItemDisplayName == "*${esc(o.name)}*"cd`);
  if (o.contains) parts.push(`kMDItemTextContent == "*${esc(o.contains)}*"cd`);
  const kinds: Record<string, string> = { document: 'public.content', picture: 'public.image', music: 'public.audio', video: 'public.movie', folder: 'public.folder' };
  if (o.kind && kinds[o.kind]) parts.push(`kMDItemContentTypeTree == "${kinds[o.kind]}"`);
  const t0 = Date.now();
  const args = [...(o.folder ? ['-onlyin', resolvePath(o.folder)] : []), parts.join(' && ')];
  const out = await sh('mdfind', args, undefined, 40000).catch(() => '');
  const paths = out.split('\n').filter(Boolean).slice(0, o.limit);
  const results = await Promise.all(
    paths.map(async (p) => {
      const st = await fs.stat(p).catch(() => null);
      return { path: p, size: st && !st.isDirectory() ? fmt(st.size) : '', modified: st ? st.mtime.toLocaleString() : '' };
    }),
  );
  return { source: 'spotlight', ms: Date.now() - t0, results };
}

export const fileOpsTools: ToolDef[] = [
  {
    name: 'copy_path',
    description: 'Copy a file or folder to another location (folder destination keeps the name; existing names get " (2)").',
    parameters: obj({ from: { type: 'string' }, to: { type: 'string' } }, ['from', 'to']),
    timeoutMs: 300000,
    async run({ from, to }) {
      const src = resolvePath(from);
      const dest = await freeName(await destFor(src, to));
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.cp(src, dest, { recursive: true, errorOnExist: true });
      return { copied: src, to: dest };
    },
  },
  {
    name: 'move_path',
    description: 'Move or rename a file or folder. To rename, give the new name in the same folder (e.g. to: "desktop/new name.txt").',
    parameters: obj({ from: { type: 'string' }, to: { type: 'string' } }, ['from', 'to']),
    timeoutMs: 300000,
    async run({ from, to }) {
      const src = resolvePath(from);
      const dest = await destFor(src, to);
      if (await exists(dest)) throw new Error(`"${dest}" already exists`);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      try {
        await fs.rename(src, dest);
      } catch (e: any) {
        if (e.code !== 'EXDEV') throw e; // across drives: copy then remove
        await fs.cp(src, dest, { recursive: true });
        await fs.rm(src, { recursive: true });
      }
      return { moved: src, to: dest };
    },
  },
  {
    name: 'delete_path',
    description: 'Delete a file or folder by sending it to the Recycle Bin (recoverable).',
    parameters: obj({ path: { type: 'string' } }, ['path']),
    confirm: true,
    async run({ path: p }) {
      const target = resolvePath(p);
      if (!(await exists(target))) throw new Error(`Not found: ${target}`);
      await shell.trashItem(target);
      return { recycled: target };
    },
  },
  {
    name: 'create_folder',
    description: 'Create a folder (and any missing parent folders).',
    parameters: obj({ path: { type: 'string' } }, ['path']),
    async run({ path: p }) {
      const dir = resolvePath(p);
      await fs.mkdir(dir, { recursive: true });
      return { created: dir };
    },
  },
  {
    name: 'zip_files',
    description: 'Compress files/folders into a .zip archive.',
    parameters: obj({ paths: { type: 'array', items: { type: 'string' } }, to: { type: 'string', description: 'Output .zip path' } }, ['paths', 'to']),
    timeoutMs: 600000,
    async run({ paths, to }) {
      const items = (paths as string[]).map(resolvePath);
      let out = resolvePath(to);
      if (!out.toLowerCase().endsWith('.zip')) out += '.zip';
      out = await freeName(out);
      if (isMac) {
        // Add each item by its base name (zip run from the item's folder) so the archive has clean paths.
        for (const it of items) await sh('zip', ['-r', '-q', out, path.basename(it)], path.dirname(it));
      } else await ps(`Compress-Archive -LiteralPath ${items.map(q).join(',')} -DestinationPath ${q(out)} -CompressionLevel Optimal`, 600000);
      return { zip: out, size: fmt((await fs.stat(out)).size) };
    },
  },
  {
    name: 'unzip_file',
    description: 'Extract a .zip archive (default: into a folder next to it with the same name).',
    parameters: obj({ zip: { type: 'string' }, to: { type: 'string' } }, ['zip']),
    timeoutMs: 600000,
    async run({ zip, to }) {
      const src = resolvePath(zip);
      const dest = to ? resolvePath(to) : await freeName(src.replace(/\.zip$/i, ''));
      if (isMac) await sh('ditto', ['-x', '-k', src, dest]);
      else await ps(`Expand-Archive -LiteralPath ${q(src)} -DestinationPath ${q(dest)}`, 600000);
      return { extracted: dest };
    },
  },
  {
    name: 'file_info',
    description: 'Details about a file or folder: size (folders summed), created/modified dates, type.',
    parameters: obj({ path: { type: 'string' } }, ['path']),
    timeoutMs: 60000,
    async run({ path: p }) {
      const target = resolvePath(p);
      const st = await fs.stat(target);
      let size = st.size, files = 0;
      if (st.isDirectory()) {
        const walk = async (d: string, depth: number): Promise<void> => {
          if (depth > 12 || files > 200000) return;
          for (const e of await fs.readdir(d, { withFileTypes: true }).catch(() => [])) {
            const f = path.join(d, e.name);
            if (e.isDirectory()) await walk(f, depth + 1);
            else {
              files++;
              size += (await fs.stat(f).catch(() => ({ size: 0 }))).size;
            }
          }
        };
        size = 0;
        await walk(target, 0);
      }
      return {
        path: target,
        type: st.isDirectory() ? 'folder' : path.extname(target).slice(1) || 'file',
        size: fmt(size),
        ...(st.isDirectory() ? { files } : {}),
        created: st.birthtime.toLocaleString(),
        modified: st.mtime.toLocaleString(),
      };
    },
  },
  {
    name: 'find_files',
    description:
      'Instant file search using the system index (Windows Search / macOS Spotlight): by file name and/or by text inside documents. ' +
      'Optional folder scope and kind (document, picture, music, video, folder). Falls back to a direct scan if the index has nothing.',
    parameters: obj({
      name: { type: 'string', description: 'Part of the file name' },
      contains: { type: 'string', description: 'Text inside the file' },
      folder: { type: 'string', description: 'Limit to this folder (default: whole PC index)' },
      kind: { type: 'string', enum: ['any', 'document', 'picture', 'music', 'video', 'folder'], default: 'any' },
      limit: { type: 'integer', default: 30, maximum: 200 },
    }),
    timeoutMs: 45000,
    async run({ name, contains, folder, kind, limit }) {
      if (!name && !contains) throw new Error('Give a name and/or contains');
      if (isMac) return spotlight({ name, contains, folder, kind, limit });
      const esc = (s: string) => s.replace(/'/g, "''");
      const where: string[] = [];
      if (name) where.push(`System.FileName LIKE '%${esc(name)}%'`);
      if (contains) where.push(`CONTAINS(*, '"${esc(contains).replace(/"/g, '')}"')`);
      if (kind && kind !== 'any') where.push(`System.Kind = '${kind}'`);
      if (folder) where.push(`SCOPE = 'file:${esc(resolvePath(folder).replace(/\\/g, '/'))}'`);
      const sql = `SELECT TOP ${limit} System.ItemPathDisplay, System.Size, System.DateModified FROM SYSTEMINDEX WHERE ${where.join(' AND ')} ORDER BY System.DateModified DESC`;
      const t0 = Date.now();
      let results: { path: string; size: string; modified: string }[] = [];
      try {
        const out = await ps(
          `$c = New-Object -ComObject ADODB.Connection; $c.Open("Provider=Search.CollatorDSO;Extended Properties='Application=Windows';"); ` +
            `$r = New-Object -ComObject ADODB.Recordset; $r.Open(${q(sql)}, $c); $o = @(); ` +
            `while (-not $r.EOF) { $o += [pscustomobject]@{ p = $r.Fields.Item('System.ItemPathDisplay').Value; s = $r.Fields.Item('System.Size').Value; m = $r.Fields.Item('System.DateModified').Value }; $r.MoveNext() }; ` +
            `$r.Close(); $c.Close(); ConvertTo-Json -InputObject $o -Compress`,
        );
        const rows = JSON.parse(out || '[]');
        results = (Array.isArray(rows) ? rows : [rows]).filter(Boolean).map((r: any) => ({
          path: r.p,
          size: r.s ? fmt(Number(r.s)) : '',
          modified: r.m ? new Date(Number(String(r.m).match(/\d+/)?.[0] ?? Date.parse(r.m))).toLocaleString() : '',
        }));
      } catch {}
      if (!results.length && name) {
        // Not indexed (e.g. other drives): direct name scan.
        const root = resolvePath(folder ?? 'home');
        const queue = [root];
        const n = name.toLowerCase();
        const deadline = Date.now() + 15000;
        while (queue.length && results.length < limit && Date.now() < deadline) {
          const dir = queue.shift()!;
          for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
            const full = path.join(dir, e.name);
            if (e.name.toLowerCase().includes(n)) results.push({ path: full, size: '', modified: '' });
            if (e.isDirectory() && !/^(node_modules|\.git|AppData|\$Recycle\.Bin|Windows)$/.test(e.name)) queue.push(full);
          }
        }
        return { source: 'scan', ms: Date.now() - t0, results };
      }
      return { source: 'windows-index', ms: Date.now() - t0, results };
    },
  },
  {
    name: 'search_in_files',
    description: 'Search text inside files of a folder (any text-like files, incl. code), returning matching lines. For unindexed folders/projects.',
    parameters: obj(
      { folder: { type: 'string' }, text: { type: 'string' }, extensions: { type: 'string', description: 'e.g. ".txt,.md,.js" (default: common text types)' }, limit: { type: 'integer', default: 40, maximum: 300 } },
      ['folder', 'text'],
    ),
    timeoutMs: 60000,
    async run({ folder, text, extensions, limit }) {
      const exts = (extensions ?? '.txt,.md,.csv,.json,.js,.ts,.py,.html,.css,.xml,.log,.ini,.yml,.yaml,.java,.cs,.php,.sql,.tsx,.jsx').toLowerCase().split(',').map((e: string) => e.trim());
      const needle = text.toLowerCase();
      const hits: { file: string; line: number; text: string }[] = [];
      const queue = [resolvePath(folder)];
      const deadline = Date.now() + 45000;
      while (queue.length && hits.length < limit && Date.now() < deadline) {
        const dir = queue.shift()!;
        for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
          const full = path.join(dir, e.name);
          if (e.isDirectory()) {
            if (!/^(node_modules|\.git|dist|build|\.cache)$/.test(e.name)) queue.push(full);
            continue;
          }
          if (!exts.includes(path.extname(e.name).toLowerCase())) continue;
          const st = await fs.stat(full).catch(() => null);
          if (!st || st.size > 5 << 20) continue;
          const lines = (await fs.readFile(full, 'utf8').catch(() => '')).split(/\r?\n/);
          lines.forEach((l, i) => {
            if (hits.length < limit && l.toLowerCase().includes(needle)) hits.push({ file: full, line: i + 1, text: l.trim().slice(0, 160) });
          });
        }
      }
      return { hits };
    },
  },
  {
    name: 'recent_files',
    description: 'Files the user opened recently (Windows Recent Items / macOS Spotlight), newest first — e.g. "open the document I was working on".',
    parameters: obj({ limit: { type: 'integer', default: 20, maximum: 100 }, filter: { type: 'string', description: 'Only names containing this' } }),
    async run({ limit, filter }) {
      if (isMac) {
        // Spotlight knows when each file was last opened.
        const out = await sh('mdfind', ['-onlyin', app.getPath('home'), 'kMDItemLastUsedDate >= $time.today(-14) && kMDItemContentTypeTree != "public.folder"'], undefined, 30000).catch(() => '');
        const f = filter?.toLowerCase();
        const files = out.split('\n').filter((p) => p && !/\/Library\/|\/\.|\.app\//.test(p) && (!f || path.basename(p).toLowerCase().includes(f)));
        const withTime = await Promise.all(files.slice(0, 400).map(async (p) => ({ p, t: (await fs.stat(p).catch(() => null))?.atimeMs ?? 0 })));
        return withTime.sort((a, b) => b.t - a.t).slice(0, limit).map((x) => ({ path: x.p, opened: new Date(x.t).toLocaleString() }));
      }
      const dir = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Recent');
      const entries = (await fs.readdir(dir, { withFileTypes: true }).catch(() => [])).filter((e) => e.isFile() && e.name.endsWith('.lnk'));
      const items = await Promise.all(
        entries.map(async (e) => {
          const lnk = path.join(dir, e.name);
          const st = await fs.stat(lnk).catch(() => null);
          let target = '';
          try {
            target = shell.readShortcutLink(lnk).target;
          } catch {}
          return { name: e.name.replace(/\.lnk$/, ''), target, opened: st?.mtimeMs ?? 0 };
        }),
      );
      const f = filter?.toLowerCase();
      return items
        .filter((i) => i.target && fsSync.existsSync(i.target) && (!f || i.name.toLowerCase().includes(f)))
        .sort((a, b) => b.opened - a.opened)
        .slice(0, limit)
        .map((i) => ({ path: i.target, opened: new Date(i.opened).toLocaleString() }));
    },
  },
];
