import { app, clipboard, screen, type BrowserWindow } from 'electron';
import { chord, click, cursorPos, glide, setCursor, sleep, w32 } from './native/win32';
import fs from 'node:fs';
import path from 'node:path';
import { execute, manifest, type ToolContext } from './tools/registry';

/**
 * `npm run selftest` — runs the non-destructive tools for real, snapshots the HUD,
 * reports renderer console errors, then exits. Verifies native bindings on this machine.
 */
export async function selfTest(win: BrowserWindow, ctx: ToolContext) {
  const out = process.env.JARVIS_SELFTEST_OUT || app.getPath('temp');
  const errors: string[] = [];
  win.webContents.on('console-message', (e) => {
    if (e.level === 'error' || e.level === 'warning') errors.push(`[renderer ${e.level}] ${e.message}`);
  });
  if (win.webContents.isLoading()) await new Promise<void>((r) => win.webContents.once('did-finish-load', () => r()));

  const WIN = process.platform === 'win32';
  const MAC = process.platform === 'darwin';
  /** CI / no-permission mode: skip checks that need Accessibility, Screen Recording or a real mouse. */
  const SMOKE = !!process.env.JARVIS_SMOKE;
  const skip = (label: string, why: string) => console.log(`SKIP  ${label.padEnd(22)} ${why}`);
  console.log(`platform: ${process.platform}${SMOKE ? ' (smoke mode: no OS-control permissions)' : ''}`);

  const cases: [string, unknown][] = [
    ['get_datetime', {}],
    ['get_system_info', {}],
    ...(SMOKE ? [] : ([['list_windows', {}]] as [string, unknown][])),
    ['list_directory', { path: 'home', limit: 5 }],
    ...(SMOKE ? [] : ([['look_at_screen', {}]] as [string, unknown][])),
    ['recall', {}],
    ['web_fetch', { url: 'https://example.com', max_chars: 200 }],
    ['press_keys', { keys: 'notakey+x' }], // must fail validation without pressing anything
    ['mouse_click', { x: 'abc', y: 5 }], // must fail schema validation
  ];
  console.log(`\n== ${manifest().length} main-process tools registered ==`);
  let failed = 0;
  for (const [name, args] of cases) {
    const r = await execute(name, args, ctx);
    const expectFail = name === 'press_keys' || name === 'mouse_click';
    const pass = expectFail ? !r.ok : r.ok;
    if (!pass) failed++;
    const summary = r.ok ? JSON.stringify(r.result).slice(0, 160) : r.error;
    console.log(`${pass ? 'PASS' : 'FAIL'}  ${name.padEnd(16)} ${String(r.ms).padStart(5)}ms  ${r.image ? `[image ${Math.round(r.image.data.length / 1024)}KB] ` : ''}${summary}`);
  }

  // ---- Click accuracy: UI Automation ground truth vs Gemini visual grounding (Windows taskbar) ----
  if (!WIN || SMOKE) skip('scan_ui / grounding', 'Windows taskbar checks');
  else {
  const scan = await execute('scan_ui', { target: 'taskbar', max: 60 }, ctx);
  const scanOk = scan.ok && (scan.result as any).count > 0;
  if (!scanOk) failed++;
  console.log(`${scanOk ? 'PASS' : 'FAIL'}  scan_ui taskbar   ${String(scan.ms).padStart(5)}ms  ${scan.ok ? `${(scan.result as any).count} elements` : scan.error}`);
  if (scan.image) fs.writeFileSync(path.join(out, 'scan-marks.jpg'), Buffer.from(scan.image.data, 'base64'));
  const fg = await execute('scan_ui', { target: 'foreground', max: 120 }, ctx);
  console.log(`${fg.ok ? 'PASS' : 'FAIL'}  scan_ui window    ${String(fg.ms).padStart(5)}ms  ${fg.ok ? `"${(fg.result as any).window}" ${(fg.result as any).count} elements` : fg.error}`);
  if (!fg.ok) failed++;
  if (fg.image) fs.writeFileSync(path.join(out, 'scan-window.jpg'), Buffer.from(fg.image.data, 'base64'));

  if (scanOk && !process.env.JARVIS_SKIP_GROUNDING) {
    // Ground-truth boxes for named taskbar buttons, then ask the vision model to find each by description.
    const { scanWindow } = await import('./native/uia');
    const { toNormalized } = await import('./coords');
    const { locate } = await import('./vision');
    const tb = await scanWindow(Number(w32().FindWindowW('Shell_TrayWnd', null)), 100);
    const named = tb.filter((e) => e.t === 'Button' && e.n && e.w > 10).slice(0, 4);
    let hits = 0;
    for (const e of named) {
      const a = toNormalized(e.x, e.y), b = toNormalized(e.x + e.w, e.y + e.h);
      const t0 = Date.now();
      try {
        const r = await locate(`the "${e.n}" button on the Windows taskbar`);
        const inside = !!r.center && r.center.x >= a.x - 3 && r.center.x <= b.x + 3 && r.center.y >= a.y - 3 && r.center.y <= b.y + 3;
        if (inside) hits++;
        console.log(`      locate "${e.n.slice(0, 30)}" → ${r.found ? `${r.center!.x},${r.center!.y}` : 'not found'}  truth [${a.x}-${b.x}, ${a.y}-${b.y}]  ${inside ? 'HIT' : 'MISS'}  ${Date.now() - t0}ms`);
      } catch (err: any) {
        console.log(`      locate "${e.n}" error: ${err.message}`);
      }
    }
    const ok = named.length > 0 && hits === named.length;
    if (!ok) failed++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  grounding accuracy  ${hits}/${named.length} clicks inside the real button`);
  }
  }

  // ---- macOS: Accessibility scan of the front app (needs the Accessibility permission) ----
  if (MAC && !SMOKE) {
    const s = await execute('scan_ui', { target: 'foreground', max: 80 }, ctx);
    if (!s.ok) failed++;
    console.log(`${s.ok ? 'PASS' : 'FAIL'}  scan_ui (macOS)  ${String(s.ms).padStart(5)}ms  ${s.ok ? `"${(s.result as any).window}" ${(s.result as any).count} elements` : s.error}`);
  }

  // ---- Capture smoothness: precise shots hide the HUD ~1-2 frames; the vision stream never does ----
  if (!WIN || SMOKE) skip('capture smoothness', 'Windows HUD-hide timing (macOS excludes the HUD natively)');
  else {
    const vis = await import('./vision');
    const { captureScreen } = vis;
    const hides: number[] = [];
    for (let i = 0; i < 5; i++) {
      await captureScreen(1280, true);
      hides.push(vis.lastHideMs);
    }
    const t0 = performance.now();
    const before = vis.lastHideMs;
    await captureScreen(1024, false);
    const streamMs = Math.round(performance.now() - t0);
    const ok = Math.max(...hides) <= 80 && vis.lastHideMs === before;
    if (!ok) failed++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  capture smoothness     HUD hidden ${hides.join('/')} ms per precise shot; vision stream frame ${streamMs} ms with no hide`);
  }

  // ---- Desktop context + browser tabs ----
  if (SMOKE) skip("desktop context", "needs OS accessibility permission");
  else {
    const c = await execute('get_desktop_context', {}, ctx);
    const r: any = c.result;
    const ok = c.ok && r.openApps.length > 0 && Array.isArray(r.taskbar);
    if (!ok) failed++;
    const chrome = r?.browsers?.map((b: any) => `${b.browser}#${b.id}: ${b.tabs.length} tabs, url=${(b.url ?? '?').slice(0, 40)}`).join(' | ');
    console.log(`${ok ? 'PASS' : 'FAIL'}  desktop context  ${String(c.ms).padStart(5)}ms  ${c.ok ? `${r.totalWindows} windows in ${r.openApps.length} apps (${r.openApps.slice(0, 4).map((a: any) => `${a.app}×${a.windows}`).join(', ')}); taskbar ${r.taskbar.length}; procs ${r.topProcesses?.length}` : c.error}`);
    if (chrome) console.log(`      browsers: ${chrome}`);
    if (r?.browsers?.length) {
      const t = await execute('browser_control', { action: 'list_tabs' }, ctx);
      const tabs = (t.result as any)?.windows?.[0]?.tabs ?? [];
      const ok2 = t.ok && tabs.length > 0;
      if (!ok2) failed++;
      console.log(`${ok2 ? 'PASS' : 'FAIL'}  browser list_tabs ${String(t.ms).padStart(5)}ms  ${t.ok ? tabs.slice(0, 5).map((x: any) => `${x.active ? '*' : ''}${x.index}.${x.title.slice(0, 25)}`).join(' | ') : t.error}`);
    }
  }

  // ---- Browser control on an ISOLATED Chrome (temp profile) — never touches the user's tabs ----
  if (process.env.JARVIS_BROWSER_TEST) {
    const chromeExe = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe']
      .find((p) => fs.existsSync(p));
    const profile = path.join(app.getAppPath(), '.cache', 'chrome-test');
    if (!chromeExe) console.log('SKIP  browser control       Chrome not installed');
    else {
      const { spawn } = await import('node:child_process');
      const { appWindows } = await import('./tools/windows');
      const before = new Set((await appWindows()).map((w) => w.hwnd));
      const proc = spawn(chromeExe, [`--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--new-window', 'https://example.com', 'https://example.org'], { detached: true, stdio: 'ignore' });
      proc.unref();
      let hwnd = 0;
      for (let i = 0; i < 40 && !hwnd; i++) {
        await sleep(500);
        hwnd = (await appWindows()).find((w) => !before.has(w.hwnd) && w.process === 'chrome.exe' && /Example/i.test(w.title))?.hwnd ?? 0;
      }
      const steps: string[] = [];
      let ok = !!hwnd;
      const bc = async (args: any) => {
        const r = await execute('browser_control', { window_id: hwnd, ...args }, ctx);
        if (!r.ok) throw new Error(`${args.action}: ${r.error}`);
        await sleep(700);
        return r.result as any;
      };
      const tabs = async () => (await bc({ action: 'list_tabs' })).windows[0];
      try {
        if (!hwnd) throw new Error('test window did not appear');
        let w = await tabs();
        steps.push(`opened ${w.tabs.length} tabs, url=${w.url}`);
        ok &&= w.tabs.length === 2;
        await bc({ action: 'switch_tab', tab: '1' });
        w = await tabs();
        steps.push(`switch→1 active="${w.tabs.find((t: any) => t.active)?.title}"`);
        ok &&= !!w.tabs[0].active;
        await bc({ action: 'new_tab', url: 'https://example.net' });
        await sleep(1500);
        w = await tabs();
        steps.push(`new_tab → ${w.tabs.length} tabs`);
        ok &&= w.tabs.length === 3;
        await bc({ action: 'close_tab', tab: '3' });
        w = await tabs();
        steps.push(`close_tab → ${w.tabs.length} tabs`);
        ok &&= w.tabs.length === 2;
        await bc({ action: 'close_window' });
        await sleep(800);
        const gone = !(await appWindows()).some((x) => x.hwnd === hwnd);
        steps.push(`close_window gone=${gone}`);
        ok &&= gone;
      } catch (e: any) {
        ok = false;
        steps.push(`error: ${e.message}`);
      }
      if (!ok) failed++;
      console.log(`${ok ? 'PASS' : 'FAIL'}  browser control        ${steps.join('; ')}`);
      try {
        if (hwnd && (await appWindows()).some((x) => x.hwnd === hwnd)) w32().PostMessageW(hwnd, 0x0010, 0, 0);
        await sleep(1500);
        fs.rmSync(profile, { recursive: true, force: true });
      } catch {}
    }
  }

  // ---- Devices, connections & signals ----
  {
    const d = await execute('device_status', { category: 'all' }, ctx);
    const r: any = d.result ?? {};
    // Build machines may have no Wi-Fi radio; require Wi-Fi only on a real Windows PC.
    const ok = d.ok && !!r.internet && Array.isArray(r.drives) && (MAC || SMOKE || !!r.wifi);
    if (!ok) failed++;
    const wifi = r.wifi?.connectedTo ? `Wi-Fi "${r.wifi.connectedTo}" ${r.wifi.signal}, ${r.wifi.nearby?.length} nearby` : `Wi-Fi: ${r.wifi?.state}`;
    console.log(`${ok ? 'PASS' : 'FAIL'}  device status    ${String(d.ms).padStart(5)}ms  ${d.ok ? `${wifi}; internet ${r.internet?.online ? `${r.internet.latencyMs}ms` : 'offline'}; BT ${r.bluetooth?.length}; USB ${r.usb?.length}; audio ${r.audio?.length}; cams ${r.cameras?.length}; battery ${typeof r.battery === 'object' ? `${r.battery.percent}% ${r.battery.status}` : r.battery}` : d.error}`);
  }

  // ---- Window layouts on a real Notepad window ----
  if (!WIN || SMOKE) skip('window layouts', 'Windows Notepad check');
  else {
    const { spawn } = await import('node:child_process');
    const { appWindows } = await import('./tools/windows');
    const before = new Set((await appWindows()).map((w) => w.hwnd));
    spawn('notepad.exe', [], { detached: true, stdio: 'ignore' }).unref();
    let np: any;
    for (let i = 0; i < 20 && !np; i++) {
      await sleep(400);
      np = (await appWindows()).find((w) => !before.has(w.hwnd) && /notepad/i.test(w.process));
    }
    const steps: string[] = [];
    let ok = !!np;
    try {
      if (!np) throw new Error('Notepad did not open');
      const box = async () => {
        const w = (await appWindows()).find((x) => x.hwnd === np.hwnd)!;
        const d = screen.getPrimaryDisplay();
        const sf = d.scaleFactor;
        return { x: Math.round(w.rect.x / sf), w: Math.round(w.rect.w / sf), max: w.maximized, min: w.minimized, wa: d.workArea };
      };
      const r1 = await execute('window_control', { target: String(np.hwnd), action: 'layout', preset: 'left' }, ctx);
      await sleep(300);
      let b = await box();
      const leftOk = r1.ok && Math.abs(b.x - b.wa.x) < 20 && Math.abs(b.w - b.wa.width / 2) < 40;
      steps.push(`snap left ${leftOk ? 'ok' : `x=${b.x} w=${b.w}`}`);
      await execute('window_control', { target: String(np.hwnd), action: 'layout', preset: 'right' }, ctx);
      await sleep(300);
      b = await box();
      const rightOk = Math.abs(b.x - (b.wa.x + b.wa.width / 2)) < 30;
      steps.push(`snap right ${rightOk ? 'ok' : `x=${b.x}`}`);
      await execute('window_control', { target: String(np.hwnd), action: 'maximize' }, ctx);
      await sleep(300);
      const maxOk = (await box()).max;
      await execute('window_control', { target: String(np.hwnd), action: 'minimize' }, ctx);
      await sleep(300);
      const minOk = (await box()).min;
      steps.push(`maximize ${maxOk ? 'ok' : 'NO'}, minimize ${minOk ? 'ok' : 'NO'}`);
      const ar = await execute('arrange_windows', { layout: 'side_by_side', targets: [String(np.hwnd)] }, ctx);
      steps.push(`arrange ${ar.ok ? 'ok' : ar.error}`);
      ok = leftOk && rightOk && maxOk && minOk && ar.ok;
    } catch (e: any) {
      ok = false;
      steps.push(e.message);
    }
    if (np) w32().PostMessageW(np.hwnd, 0x0010, 0, 0);
    if (!ok) failed++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  window layouts         ${steps.join('; ')}`);
  }

  // ---- File operations in a sandbox folder ----
  {
    const dir = path.join(app.getPath('temp'), 'jarvis-selftest-files'); // outside JARVIS's private data (the guard blocks that)
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'Project Atlas launch plan\nBudget: 42000\n');
    const steps: string[] = [];
    let ok = true;
    const step = async (name: string, args: any, check: (r: any) => boolean, label = name) => {
      const r = await execute(name, args, ctx);
      const good = r.ok && check(r.result);
      ok &&= good;
      steps.push(`${label} ${good ? 'ok' : `FAIL(${r.error ?? JSON.stringify(r.result).slice(0, 80)})`}`);
      return r.result as any;
    };
    await step('copy_path', { from: path.join(dir, 'notes.txt'), to: dir }, (r) => /notes \(2\)\.txt$/.test(r.to), 'copy');
    await step('move_path', { from: path.join(dir, 'notes (2).txt'), to: path.join(dir, 'renamed.txt') }, () => fs.existsSync(path.join(dir, 'renamed.txt')), 'rename');
    await step('create_folder', { path: path.join(dir, 'sub', 'deep') }, () => fs.existsSync(path.join(dir, 'sub', 'deep')), 'mkdir');
    await step('zip_files', { paths: [path.join(dir, 'notes.txt'), path.join(dir, 'renamed.txt')], to: path.join(dir, 'pack.zip') }, (r) => fs.existsSync(r.zip), 'zip');
    await step('unzip_file', { zip: path.join(dir, 'pack.zip') }, (r) => fs.existsSync(path.join(r.extracted, 'notes.txt')), 'unzip');
    await step('file_info', { path: dir }, (r) => r.type === 'folder' && r.files >= 4, 'info');
    await step('search_in_files', { folder: dir, text: 'Budget' }, (r) => r.hits.length >= 2, 'grep');
    await step('find_files', { name: 'renamed', folder: dir }, (r) => r.results.some((x: any) => /renamed\.txt$/.test(x.path)), 'find');
    await step('delete_path', { path: path.join(dir, 'renamed.txt') }, () => !fs.existsSync(path.join(dir, 'renamed.txt')), 'recycle');
    await step('recent_files', { limit: 5 }, (r) => Array.isArray(r), 'recent');
    if (!ok) failed++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  file operations        ${steps.join(', ')}`);
  }

  // ---- MCP connector: a local test server's tool becomes a JARVIS tool ----
  {
    fs.mkdirSync(path.join(app.getAppPath(), '.cache', 'selftest'), { recursive: true });
    const cfgFile = path.join(app.getAppPath(), '.cache', 'selftest', 'mcp-test.json');
    const server = path.join(app.getAppPath(), 'scripts', 'mcp-test-server.mjs');
    fs.writeFileSync(cfgFile, JSON.stringify({ mcpServers: { selftest: { command: process.platform === 'win32' ? 'node' : 'node', args: [server], trusted: true } } }));
    process.env.JARVIS_MCP_CONFIG = cfgFile;
    const { connectMcp } = await import('./mcp');
    const st = await connectMcp();
    const r = await execute('mcp_selftest_add', { a: 2, b: 40 }, ctx);
    const ok = st[0]?.ok && r.ok && (r.result as any)?.result === '42';
    if (!ok) failed++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  MCP connector          status ${JSON.stringify(st)}; mcp_selftest_add(2,40) → ${r.ok ? JSON.stringify(r.result) : r.error}`);
    delete process.env.JARVIS_MCP_CONFIG;
    await connectMcp(); // back to the user's real connectors
  }

  // ---- Wake on name: offline recognizer on spoken audio ----
  if (!process.env.JARVIS_SKIP_WAKE && !process.env.JARVIS_ONLY_WAKE_SKIP) {
    const dir = path.join(app.getAppPath(), '.cache', 'selftest');
    const { execFileSync } = await import('node:child_process');
    fs.mkdirSync(dir, { recursive: true });
    // 16 kHz mono PCM16 WAV from the OS's built-in speech synthesizer.
    const say = (text: string, file: string) =>
      MAC
        ? execFileSync('say', ['-o', path.join(dir, file), '--file-format=WAVE', '--data-format=LEI16@16000', text])
        : execFileSync('powershell.exe', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Speech; $f = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, 'Sixteen', 'Mono'); $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.SetOutputToWaveFile('${path.join(dir, file)}', $f); $s.Speak('${text}'); $s.SetOutputToNull()`], { windowsHide: true });
    say('Jarvis, open the calendar please.', 'wake-yes.wav');
    say('Good morning everyone, the weather is lovely today.', 'wake-no.wav');
    const pcmB64 = (f: string) => {
      const b = fs.readFileSync(path.join(dir, f));
      const at = b.indexOf('data') + 8;
      return b.subarray(at, at + ((b.length - at) & ~1)).toString('base64');
    };
    const t0 = Date.now();
    const yes = await win.webContents.executeJavaScript(`window.__wakeTest(${JSON.stringify(pcmB64('wake-yes.wav'))}, 'jarvis')`);
    const no = await win.webContents.executeJavaScript(`window.__wakeTest(${JSON.stringify(pcmB64('wake-no.wav'))}, 'jarvis')`);
    const ok = yes.woke === true && no.woke === false;
    if (!ok) failed++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  wake on name     ${String(Date.now() - t0).padStart(5)}ms  "Jarvis, open the calendar" → ${yes.woke ? `woke (heard "${yes.heard}")` : `no wake ${yes.error ?? ''}`}; unrelated speech → ${no.woke ? 'FALSE WAKE' : 'stayed asleep'}`);
  }

  // ---- Windows popup handling on a real message box ----
  if (!WIN || SMOKE) skip('popup handling', 'Windows message-box check');
  else {
    const { spawn } = await import('node:child_process');
    let answer = '';
    const box = spawn('powershell.exe', ['-NoProfile', '-Command',
      "Add-Type -AssemblyName PresentationFramework; [System.Windows.MessageBox]::Show('Save changes to report.docx?', 'JARVIS Popup Test', 'YesNoCancel')"], { windowsHide: false });
    box.stdout.on('data', (d) => (answer += d.toString()));
    let listed: any = null;
    for (let i = 0; i < 20 && !listed?.popups?.some((p: any) => p.title === 'JARVIS Popup Test'); i++) {
      await sleep(500);
      listed = (await execute('handle_popup', { action: 'list' }, ctx)).result;
    }
    const popup = listed?.popups?.find((p: any) => p.title === 'JARVIS Popup Test');
    const pressed = popup ? await execute('handle_popup', { action: 'click', button: 'No', window_id: popup.windowId }, ctx) : null;
    await new Promise((r) => { box.once('exit', r); setTimeout(r, 5000); });
    const ok = !!popup && pressed?.ok && answer.trim() === 'No';
    if (!ok) failed++;
    if (box.exitCode === null) box.kill();
    console.log(`${ok ? 'PASS' : 'FAIL'}  popup handling         saw "${popup?.message ?? '?'}" buttons [${popup?.buttons?.join(', ') ?? ''}] → pressed No → dialog returned "${answer.trim()}"`);
  }

  // ---- JARVIS browser: real form filling on a local test page (isolated temp profile) ----
  if (process.env.JARVIS_WEB_TEST) {
    process.env.JARVIS_BROWSER_PROFILE = path.join(app.getAppPath(), '.cache', 'browser-test-profile');
    const form = `<!doctype html><title>Signup Test</title><h1>Signup</h1>
      <form onsubmit="event.preventDefault(); document.getElementById('out').textContent = JSON.stringify(Object.fromEntries(new FormData(this)));">
      <label>Full name <input name="name"></label><label>Email <input name="email" type="email"></label>
      <label>Country <select name="country"><option>Choose…</option><option>Pakistan</option><option>Germany</option></select></label>
      <label><input type="checkbox" name="terms" value="yes"> I agree to the terms</label>
      <textarea name="msg" placeholder="Message"></textarea><button type="submit">Create account</button></form>
      <div style="height:2000px"></div><a href="#bottom" id="bottom">Bottom link</a><pre id="out"></pre>
      <button onclick="confirm('Delete everything?') ? document.title='confirmed' : document.title='cancelled'">Danger</button>`;
    const steps: string[] = [];
    let ok = true;
    const run = async (name: string, args: any) => {
      const r = await execute(name, args, ctx);
      if (!r.ok) throw new Error(`${name}: ${r.error}`);
      return r.result as any;
    };
    try {
      const t0 = Date.now();
      const opened = await run('web_open', { url: 'data:text/html,' + encodeURIComponent(form) });
      steps.push(`open ${Date.now() - t0}ms (${opened.page.total} elements)`);
      const els: string = opened.page.elements;
      const idOf = (re: RegExp) => Number(els.split('\n').find((l) => re.test(l))?.match(/^\[(\d+)\]/)?.[1]);
      const ids = { name: idOf(/"Full name"/), email: idOf(/"Email"/), country: idOf(/select/), terms: idOf(/checkbox/), msg: idOf(/textarea/), submit: idOf(/"Create account"/) };
      steps.push(`found ${Object.values(ids).filter(Boolean).length}/6 fields`);
      ok &&= Object.values(ids).every(Boolean);
      const t1 = Date.now();
      await run('web_fill', {
        fields: [
          { id: ids.name, value: 'Shoaib Test' }, { id: ids.email, value: 'test@example.com' },
          { id: ids.country, value: 'Pakistan' }, { id: ids.terms, value: 'true' }, { id: ids.msg, value: 'Hello from JARVIS' },
        ],
        submit_id: ids.submit,
      });
      const read = await run('web_read', { selector: '#out', max_chars: 500 });
      const got = JSON.parse(read.text || '{}');
      const formOk = got.name === 'Shoaib Test' && got.email === 'test@example.com' && got.country === 'Pakistan' && got.terms === 'yes' && got.msg === 'Hello from JARVIS';
      steps.push(`fill+submit ${Date.now() - t1}ms → ${formOk ? 'all 5 values correct' : read.text}`);
      ok &&= formOk;
      const sc = await run('web_scroll', { direction: 'bottom' });
      steps.push(`scroll → ${sc.page.scrolled}`);
      ok &&= sc.page.scrolled === '100%';
      const danger = idOf(/"Danger"/);
      const c = await run('web_click', { id: danger });
      ok &&= !!c.dialog;
      await run('web_dialog', { accept: true });
      const { page } = await import('./browser');
      const title = await (await page()).title();
      steps.push(`confirm() popup → ${c.dialog?.type}, accepted → title "${title}"`);
      ok &&= title === 'confirmed';
    } catch (e: any) {
      ok = false;
      steps.push(`error: ${e.message}`);
    }
    const { closeBrowser } = await import('./browser');
    await closeBrowser();
    try {
      fs.rmSync(process.env.JARVIS_BROWSER_PROFILE!, { recursive: true, force: true });
    } catch {}
    if (!ok) failed++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  web automation         ${steps.join('; ')}`);
  }

  // ---- Window control: mini mode restores via the orb; the overlay can't stay minimized ----
  {
    const mini = await win.webContents.executeJavaScript(
      `(async () => { document.querySelector('#btn-mini').click(); await new Promise(r => setTimeout(r, 100));
        const a = document.body.classList.contains('mini'); const exp = getComputedStyle(document.querySelector('#btn-expand')).display;
        document.querySelector('#orb').click(); await new Promise(r => setTimeout(r, 100));
        return { minimized: a, expandShown: exp !== 'none', restored: !document.body.classList.contains('mini') }; })()`,
    );
    win.minimize();
    await sleep(400);
    const ok = mini.minimized && mini.expandShown && mini.restored && !win.isMinimized() && win.isVisible();
    if (!ok) failed++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  window control         mini=${mini.minimized} expandBtn=${mini.expandShown} orbRestores=${mini.restored} survivesMinimize=${!win.isMinimized()}`);
  }

  // ---- Settings form: gear opens it, model dropdowns auto-fill from the saved key ----
  {
    const r = await win.webContents.executeJavaScript(`(async () => {
      document.querySelector('#btn-settings').click();
      const st = () => document.querySelector('.settings .set-status');
      for (let i = 0; i < 60 && st() && !/ok|bad/.test(st().className); i++) await new Promise(r => setTimeout(r, 250));
      const sel = [...document.querySelectorAll('.settings .set-select')].filter((s) => [...s.options].some((o) => /^gemini/.test(o.value)));
      const voices = [...document.querySelectorAll('.settings .set-select')].find((s) => [...s.options].some((o) => /^(Charon|Kore)$/.test(o.value)));
      return { open: !!document.querySelector('.settings'), status: st() && st().textContent, cls: st() && st().className,
        live: sel[0] ? [...sel[0].options].map(o => o.value) : [], liveSelected: sel[0] && sel[0].value,
        vision: sel[1] ? sel[1].options.length : 0, voices: voices ? voices.options.length : 0 };
    })()`);
    await sleep(300);
    const shot = await win.webContents.capturePage();
    fs.writeFileSync(path.join(out, 'settings.png'), shot.toPNG());
    await win.webContents.executeJavaScript(`document.querySelector('.settings .btn.deny')?.click(); 0`);
    // A missing/unreadable saved key is the user's state, not a code failure — the form must say so.
    const keyMissing = /bad/.test(r.cls) || !r.status || /couldn't be unlocked|Paste your API key/i.test(r.status ?? '');
    const ok = r.open && r.voices > 10 && (keyMissing || (/ok/.test(r.cls) && r.live.length > 0));
    if (!ok) failed++;
    console.log(`${!ok ? 'FAIL' : keyMissing ? 'WARN' : 'PASS'}  settings form          ${r.status}; selected "${r.liveSelected}"; live: ${r.live.slice(0, 4).join(', ')}${r.live.length > 4 ? '…' : ''}`);
  }

  // ---- Face recognition models (renderer, WebGL) ----
  {
    const t0 = Date.now();
    const r = await win.webContents.executeJavaScript('window.__faceTest ? window.__faceTest() : Promise.resolve({ error: "no hook" })');
    const ok = !r.error && r.faces === 0;
    if (!ok) failed++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  face models       ${String(Date.now() - t0).padStart(5)}ms  ${r.error ?? `backend=${r.backend}, faces on blank image=${r.faces}`}`);
  }

  // ---- Voiceprints inside Electron (onnxruntime-node) on Windows' built-in voices ----
  if (!WIN || SMOKE) skip('voiceprints', 'uses Windows built-in voices (and a 28 MB model)');
  else if (!process.env.JARVIS_SKIP_VOICE) {
    const { embedVoice, cosine, loadVoiceModel, VOICE_THRESHOLD } = await import('./voiceprint');
    const dir = path.join(app.getAppPath(), '.cache', 'selftest');
    fs.mkdirSync(dir, { recursive: true });
    const ps = `Add-Type -AssemblyName System.Speech; $f = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, 'Sixteen', 'Mono'); $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $v = $s.GetInstalledVoices() | % { $_.VoiceInfo.Name } | Select -First 2; $t = @('Good morning, please check the weather and my calendar for today.', 'Open the project folder and play some relaxing music in the background.'); $i = 0; foreach ($n in $v) { $s.SelectVoice($n); $j = 0; foreach ($x in $t) { $s.SetOutputToWaveFile((Join-Path '${dir}' "v$i-$j.wav"), $f); $s.Speak($x); $s.SetOutputToNull(); $j++ }; $i++ }`;
    const { execFileSync } = await import('node:child_process');
    try {
      execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { windowsHide: true, timeout: 60000 });
      const wav = (f: string) => {
        const b = fs.readFileSync(path.join(dir, f));
        const at = b.indexOf('data') + 8;
        return new Int16Array(b.buffer.slice(b.byteOffset + at, b.byteOffset + b.length - ((b.length - at) % 2)));
      };
      const t0 = Date.now();
      await loadVoiceModel();
      const [a0, a1, b0, b1] = await Promise.all(['v0-0.wav', 'v0-1.wav', 'v1-0.wav', 'v1-1.wav'].map(async (f) => embedVoice(wav(f))));
      const same = [cosine(a0, a1), cosine(b0, b1)], diff = [cosine(a0, b0), cosine(a1, b1)];
      const ok = same.every((s) => s >= VOICE_THRESHOLD) && diff.every((d) => d < VOICE_THRESHOLD);
      if (!ok) failed++;
      console.log(`${ok ? 'PASS' : 'FAIL'}  voiceprints       ${String(Date.now() - t0).padStart(5)}ms  same-speaker ${same.map((x) => x.toFixed(2)).join('/')}  different ${diff.map((x) => x.toFixed(2)).join('/')}  (threshold ${VOICE_THRESHOLD})`);
    } catch (e: any) {
      failed++;
      console.log(`FAIL  voiceprints       ${e.message.split('\n')[0]}`);
    }
  }

  // ---- Encrypted people database round-trip ----
  {
    const { addFaces, faceDb, forgetPerson } = await import('./people');
    try {
      addFaces('__selftest__', [Array.from({ length: 128 }, (_, i) => i / 128)]);
      const stored = faceDb().find((p) => p.name === '__selftest__');
      const raw = fs.readFileSync(path.join(app.getPath('userData'), 'people.dat'), 'utf8');
      forgetPerson('__selftest__');
      const ok = !!stored && raw.startsWith('enc:');
      if (!ok) failed++;
      console.log(`${ok ? 'PASS' : 'FAIL'}  people database        ${raw.startsWith('enc:') ? 'encrypted at rest' : 'NOT encrypted'}`);
    } catch (e: any) {
      failed++;
      console.log(`FAIL  people database        ${e.message}`);
    }
  }

  // Real keyboard input into the API-key field, exactly as a user does it: focus the field
  // (the HUD then grabs the foreground), press OS-level Ctrl+V, then type a character.
  if (SMOKE) skip('ctrl+v paste / typing', 'needs a real mouse + keyboard permission');
  else {
  const probe = `AIzaTest${Date.now()}`;
  const savedClip = await clipboard.readText().catch(() => '');
  await clipboard.writeText(probe);
  const field = `(document.querySelector('.setup input') || document.querySelector('#cmd'))`;
  const r: { x: number; y: number } = await win.webContents.executeJavaScript(
    `(async () => { document.body.classList.add('typing'); const i = ${field}; i.value = ''; await new Promise((r) => setTimeout(r, 400)); const b = i.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`,
  );
  await sleep(200);
  const home = cursorPos();
  const wb = win.getBounds();
  const p = screen.dipToScreenPoint({ x: wb.x + r.x, y: wb.y + r.y });
  await glide(p.x, p.y, 150); // real OS mouse click on the field, like a user
  await sleep(150);
  await click('left');
  await sleep(500);
  await chord('ctrl+v');
  await sleep(300);
  await chord('x');
  await sleep(300);
  const got: string = await win.webContents.executeJavaScript(`${field}.value`);
  await win.webContents.executeJavaScript(`${field}.blur(); 0`);
  await clipboard.writeText(savedClip).catch(() => {});
  setCursor(home.x, home.y);
  for (const [label, ok] of [['ctrl+v paste', got.startsWith(probe)], ['typing', got === probe + 'x']] as const) {
    if (!ok) failed++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label.padEnd(22)} field got ${JSON.stringify(got)}`);
  }
  }

  await win.webContents.executeJavaScript('window.__hudDemo && window.__hudDemo()');
  await new Promise((r) => setTimeout(r, 3000)); // let HUD animations settle
  const img = await win.webContents.capturePage();
  const file = path.join(out, 'hud-snapshot.png');
  fs.writeFileSync(file, img.toPNG());
  console.log(`HUD snapshot: ${file}`);
  console.log(errors.length ? errors.join('\n') : 'Renderer: no console errors');
  console.log(`== ${failed ? `${failed} FAILED` : 'ALL PASSED'} ==\n`);
  app.exit(failed ? 1 : 0);
}

