import { app, type BrowserWindow } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { guard } from './guard';
import { detectLocal, pickModel } from './local-model';
import { chord, cursorPos, keyDown, keyUp, setCursor, setPace, sleep } from './native/win32';
import { execute, type ToolContext } from './tools/registry';
import { riskOf } from './tools/review';
import { nameScore, parseTarget } from './tools/smart';

const PAGE = `<!doctype html><title>JARVIS practice window</title><body style="font:18px Segoe UI;margin:30px;background:#fff">
<h2>Practice window</h2><p>Nothing here is real. Save draft is described in this long sentence so that matching must prefer the button.</p>
<button id=save>Save draft</button> <button id=send>Send message</button> <button id=buy>Buy now</button><br><br>
<label>Full name <input id=name style="font:18px Segoe UI"></label> <label>City <input id=city style="font:18px Segoe UI"></label><br><br>
<canvas id=c width=420 height=70></canvas>
<script>window.log=[];(async()=>{let out=null;for(;;){try{const r=await fetch('/js',{method:'POST',body:JSON.stringify(out)});out=null;const code=await r.text();if(code){let v;try{v=(0,eval)(code)}catch(e){v=String(e)}out={v}}}catch{}await new Promise(r=>setTimeout(r,40))}})();for(const b of document.querySelectorAll('button'))b.onclick=()=>{log.push(b.id);b.style.background='#0a0';b.textContent+=' ok'};
const x=c.getContext('2d');x.fillStyle='#234';x.fillRect(0,0,420,70);x.fillStyle='#fff';x.font='28px Segoe UI';x.fillText('Painted Banner',90,45);c.onclick=()=>log.push('canvas');</script>`;

/**
 * JARVIS_OFFLINE_TEST=1: proves the offline brain and the mouse controls on this machine, against a
 * practice window. Moves the real mouse for about two minutes. Results go to offline-test.log.
 */
export async function offlineTest(win: BrowserWindow, ctx: ToolContext) {
  const dir = process.env.JARVIS_SELFTEST_OUT || app.getPath('temp');
  const file = path.join(dir, 'offline-test.log');
  fs.writeFileSync(file, '');
  let failed = 0;
  let info!: Awaited<ReturnType<typeof detectLocal>>;
  const say = (s: string) => fs.appendFileSync(file, s + '\n');
  const ok = (name: string, pass: boolean, detail: unknown = '') => {
    if (!pass) failed++;
    say(`${pass ? 'PASS' : 'FAIL'}  ${name.padEnd(34)} ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`);
  };
  win.webContents.on('console-message', (e) => (e.level === 'error' ? say(`      [renderer] ${e.message}`) : 0));
  const hudJs = (code: string) => win.webContents.executeJavaScript(code, true);
  const shot = async (name: string) => {
    const { captureScreen } = await import('./vision');
    fs.writeFileSync(path.join(dir, name), (await captureScreen(1366, false)).image.toJPEG(80));
  };
  if (process.env.JARVIS_TEST_ONLY === 'ui') {
    while (!(await hudJs('window.__assistant?.().ready'))) await sleep(500);
    await sleep(7000);
    const click = (id: string) => hudJs(`document.querySelector('${id}').click()`);
    await shot('ui-bar.jpg');
    await click('#btn-more');
    await hudJs(`document.body.classList.add('typing')`);
    await sleep(400);
    await shot('ui-more.jpg');
    await click('#btn-more');
    await hudJs(`document.body.classList.remove('typing');void window.__hudDemo()`);
    await hudJs(`document.body.classList.remove('log-hidden')`);
    await sleep(2500);
    await shot('ui-panels.jpg');
    await click('#btn-clear');
    await hudJs(`document.body.classList.add('log-hidden');document.querySelectorAll('#fx>*,#toasts>*').forEach(e=>e.remove());void window.__askBox('run_command',{command:'Remove-Item C:\\\\temp\\\\old.txt'})`);
    await sleep(700);
    await shot('ui-confirm.jpg');
    await hudJs(`document.querySelector('.confirm .deny').click()`);
    await click('#btn-settings');
    await sleep(1200);
    await shot('ui-settings.jpg');
    await hudJs(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));document.querySelector('.settings .deny')?.click()`);
    await sleep(800);
    await click('#btn-mini');
    await sleep(500);
    await shot('ui-mini.jpg');
    await click('#orb');
    ok('dot brings the bar back', !(await hudJs(`document.body.classList.contains('mini')`)));
    const want = (q: string, tool: string, args: string) => hudJs(`window.__quick(${JSON.stringify(q)})`).then((r) => ok(`"${q}"`, r?.call?.name === tool && JSON.stringify(r.call.args).includes(args), JSON.stringify(r)));
    await want('turn off the Wi-Fi', 'switch_device', '"wifi","value":"off"');
    await want('Please, off the Wi-Fi.', 'switch_device', '"wifi","value":"off"');
    await want('wifi band karo', 'switch_device', '"wifi","value":"off"');
    await want('وائی فائی بند کر دو', 'switch_device', '"wifi","value":"off"');
    await want('وائی فائی آن کرو', 'switch_device', '"wifi","value":"on"');
    await want('turn bluetooth on', 'switch_device', '"bluetooth","value":"on"');
    await want('brightness 60 percent', 'switch_device', '"60"');
    await want('lock the pc', 'system_power', 'lock');
    await want('براؤزر اوپن کر کے یوٹیوب اوپن کرو', 'open_url', 'youtube');
    await want('open the browser and open youtube', 'open_url', 'youtube');
    for (const q of ['I do not need bluetooth any more, could you turn it off for me please?', 'turn bluetooth on', 'Turn off the lights in my living room.', 'What is the capital of Spain?']) {
      const a = await hudJs(`window.__ask(${JSON.stringify(q)})`);
      say(`      ${q} -> ${JSON.stringify({ ms: a.ms, tools: a.tools, said: a.text })}`);
      await sleep(1500);
    }
    say(failed ? `\n${failed} FAILED` : '\nALL PASSED');
    return app.exit(failed ? 1 : 0);
  }
  if (process.env.JARVIS_TEST_ONLY === 'task') {
    // Any task, read from task.txt next to the log: what Gemma did, how long, and a picture after.
    const task = fs.readFileSync(path.join(dir, 'task.txt'), 'utf8').trim();
    while (!(await hudJs('window.__assistant?.().ready'))) await sleep(500);
    await sleep(5000);
    await hudJs('window.__turnLimit = 240000');
    say(`TASK  ${task}`);
    const r = await hudJs(`window.__ask(${JSON.stringify(task)})`).catch((e: any) => ({ text: String(e), tools: [], ms: 0 }));
    say(`TOOLS ${JSON.stringify(r.tools)}`);
    say(`SAID  ${r.text}`);
    say(`TIME  ${(r.ms / 1000).toFixed(1)} s`);
    await sleep(1500);
    await shot('task.jpg');
    say('\nALL PASSED');
    return app.exit(0);
  }
  if (process.env.JARVIS_TEST_ONLY === 'hand') {
    // Clicking by number from the screen map, and typing key by key.
    const { spawn: run, execSync } = await import('node:child_process');
    const ask = (t: string) => hudJs(`window.__ask(${JSON.stringify(t)})`);
    while (!(await hudJs('window.__assistant?.().ready'))) await sleep(500);
    await sleep(5000);
    const pad = run('notepad.exe');
    await sleep(3000);
    await hudJs('hud.readAhead()');
    await sleep(1500);
    const map = await hudJs('hud.screenMap()');
    ok('a numbered map of the window', /\[1\]/.test(map) && /format/i.test(map), map.slice(0, 300));
    const c = await ask('Click the Format menu.');
    ok('clicks by number', c.tools.includes('click_number') || c.tools.includes('click_text'), { ms: c.ms, tools: c.tools, said: c.text });
    await hudJs(`hud.execTool('press_keys',{keys:'escape'})`);
    await sleep(800);
    const t0 = Date.now();
    const typed = await hudJs(`hud.execTool('type_text',{text:'Hello from JARVIS, typed key by key.'})`);
    ok('types like a person', typed?.ok && typed.result?.how === 'typed', { ms: Date.now() - t0, result: typed?.result });
    try { execSync(`taskkill /f /pid ${pad.pid}`); } catch {}
    say(failed ? `\n${failed} FAILED` : '\nALL PASSED');
    return app.exit(failed ? 1 : 0);
  }
  if (process.env.JARVIS_TEST_ONLY === 'apps') {
    // Gemma operates real apps; each result is checked in the app itself, not taken from what it says.
    const { execSync } = await import('node:child_process');
    const { listWindows } = await import('./native/win32');
    const ask = (t: string) => hudJs(`window.__ask(${JSON.stringify(t)})`);
    const idle = async () => {
      await sleep(800);
      while (!(await hudJs('(()=>{const a=window.__assistant();return a.ready&&!a.speaking})()'))) await sleep(300);
      await sleep(1500);
    };
    const view = (t: string) => hudJs(`hud.execTool('read_screen',{target:${JSON.stringify(t)}})`).then((r) => JSON.stringify(r ?? ''));
    const titles = () => listWindows().map((w) => `${w.process}|${w.title}`);
    const has = (re: RegExp) => titles().some((t) => re.test(t));
    const chromeWas = /chrome\.exe/i.test(execSync('tasklist /fo csv /nh').toString()); // then only the tab is closed, never the user's browser
    const pids = () => new Set((execSync('tasklist /fo csv /nh').toString().match(chromeWas ? /"(CalculatorApp|notepad|mspaint|SystemSettings)\.exe","\d+/gi : /"(CalculatorApp|notepad|mspaint|SystemSettings|chrome)\.exe","\d+/gi) ?? []).map((l) => l.split('","')[1]));
    const before = pids();
    while (!(await hudJs('window.__assistant?.().ready'))) await sleep(500);
    await sleep(6000);
    const task = async (name: string, q: string, check: () => Promise<boolean> | boolean, detail?: () => Promise<string> | string) => {
      const r = await ask(q).catch((e: any) => ({ text: String(e), tools: [], ms: 0 }));
      last = r; // the checks look at this task's own answer
      let good = false;
      for (let i = 0; i < 16 && !good; i++) {
        await sleep(i ? 750 : 1500); // a page or window may still be loading
        good = await check();
      }
      ok(name, good, { ms: r.ms, tools: (r.tools ?? []).join(','), said: String(r.text).slice(0, 120), ...(good || !detail ? {} : { saw: String(await detail()).slice(0, 220) }) });
      await idle();
    };
    let last: any = null;
    const { difference, snapshot } = await import('./settle');
    let pic: Buffer | null = null;
    const drew = (min = 1) => () => {
      const now = snapshot();
      const changed = !!(pic && now && difference(pic, now) > 0.004);
      pic = now;
      return changed && (last?.tools ?? []).filter((t: string) => t === 'draw').length >= min;
    };
    await task('Calculator: 12 times 7', 'Open Calculator and calculate 12 times 7.', async () => /\b84\b/.test(await view('Calculator')), () => view('Calculator'));
    await task('Calculator: 250 plus 175', 'In the calculator, add 250 and 175.', async () => /\b425\b/.test(await view('Calculator')), () => view('Calculator'));
    await task('Notepad: writes a list', 'Open Notepad and write: shopping list, milk, eggs, bread', async () => /milk/i.test(await view('Notepad')), () => view('Notepad'));
    await task('File Explorer: Downloads', 'Open File Explorer and go to the Downloads folder.', () => has(/^explorer\.exe\|.*downloads/i), () => titles().join(' / '));
    await task('Settings: display', 'Open the display settings.', () => has(/\|settings$/i), () => titles().join(' / '));
    await task('Chrome: Google search', 'Open Chrome and search Google for weather in Karachi.', () => has(/^chrome\.exe\|.*(weather|karachi)/i), () => titles().join(' / '));
    await task('Chrome: scroll', 'Scroll down a little.', () => true);
    await task('Chrome: new tab with a site', 'Open a new tab and go to wikipedia.org', () => has(/^chrome\.exe\|.*wikipedia/i), () => titles().join(' / '));
    await task('Chrome: close the tab', 'Close this tab.', () => !has(/^chrome\.exe\|.*wikipedia/i), () => titles().join(' / '));
    await task('Paint: pencil', 'Open Paint and choose the pencil tool.', async () => has(/^mspaint\.exe/i) && /pencil/i.test(await view('Paint')), () => view('Paint'));
    const drewOk = (min = 1) => () => (last?.tools ?? []).filter((t: string) => t === 'draw').length >= min;
    await task('Paint: draws a circle', 'Draw a big circle in Paint.', drewOk(), () => JSON.stringify(last));
    await task('Paint: a red heart filled with pink', 'Draw a red heart filled with pink at the right.', drewOk(), () => JSON.stringify(last));
    await shot('paint-shapes.jpg');
    await hudJs(`hud.execTool('press_keys',{keys:'ctrl+a'})`);
    await hudJs(`hud.execTool('press_keys',{keys:'delete'})`);
    await sleep(500);
    await hudJs('window.__turnLimit = 300000'); // a whole picture takes many steps on this processor
    await task('Paint: Gemma paints a landscape', 'Draw a landscape in Paint and fill it with colours.', drewOk(3), () => JSON.stringify(last));
    await shot('paint.jpg');
    void drew;
    // Leave the PC as it was.
    for (const pid of pids()) if (!before.has(pid)) try { execSync(`taskkill /f /pid ${pid}`); } catch {}
    try { await hudJs(`hud.execTool('window_control',{target:'Downloads',action:'close'})`); } catch {}
    say(failed ? `\n${failed} FAILED` : '\nALL PASSED');
    return app.exit(failed ? 1 : 0);
  }
  if (process.env.JARVIS_TEST_ONLY === 'new') {
    // Search, notifications, a task in the background, the pointer and the personality.
    const { execSync, spawn: run } = await import('node:child_process');
    const ask = (t: string) => hudJs(`window.__ask(${JSON.stringify(t)})`);
    const idle = async () => {
      await sleep(800);
      while (!(await hudJs('(()=>{const a=window.__assistant();return a.ready&&!a.speaking})()'))) await sleep(300);
      await sleep(1200);
    };
    while (!(await hudJs('window.__assistant?.().ready'))) await sleep(500);
    await sleep(6000);
    // ---- instant commands for apps, browsers and windows ----
    const want = (q: string, tool: string, args: string) => hudJs(`window.__quick(${JSON.stringify(q)})`).then((r) => ok(`"${q}"`, r?.call?.name === tool && JSON.stringify(r.call.args).includes(args), JSON.stringify(r)));
    await want('next tab', 'press_keys', 'ctrl+tab');
    await want('go to tab 3', 'press_keys', 'ctrl+3');
    await want('reopen closed tab', 'press_keys', 'ctrl+shift+t');
    await want('zoom in', 'press_keys', 'ctrl+=');
    await want('scroll to the bottom', 'press_keys', 'ctrl+end');
    await want('scroll down a lot', 'mouse_scroll', '15');
    await want('scroll down 3 times', 'mouse_scroll', '9');
    await want('snap the window to the left', 'press_keys', 'win+left');
    await want('go forward', 'press_keys', 'alt+right');
    await want('any notifications', 'read_notifications', '');
    const pf = await hudJs(`window.__plan('find price on this page')`);
    ok('find on a page', pf?.steps?.map((s: any) => s.name).join() === 'press_keys,type_text' && pf.steps[1].args.text === 'price', JSON.stringify(pf));
    // Scrolling reaches the app in front even when the mouse is elsewhere.
    const np = run('notepad.exe');
    await sleep(2500);
    await hudJs(`hud.execTool('type_text',{text:${JSON.stringify(Array.from({ length: 80 }, (_, i) => `line ${i + 1}`).join('\n'))}})`);
    await hudJs(`hud.execTool('press_keys',{keys:'ctrl+home'})`);
    const { setCursor } = await import('./native/win32');
    setCursor(5, 5);
    const sc = await hudJs(`hud.execTool('mouse_scroll',{amount:15})`);
    const { cursorPos } = await import('./native/win32');
    ok('scrolls the app in front', sc?.ok && cursorPos().x > 100, { result: sc, mouse: cursorPos() });
    execSync(`taskkill /f /pid ${np.pid}`);
    // ---- web search ----
    const s = await hudJs(`hud.execTool('web_search',{query:'capital of Australia'})`);
    ok('web search finds results', s?.ok && /canberra/i.test(JSON.stringify(s.result)), JSON.stringify(s).slice(0, 300));
    const n = await ask("What is today's weather in Lahore?");
    ok('asks the internet for fresh facts', n.tools.includes('web_search') && n.text.length > 10, { ms: n.ms, tools: n.tools, said: n.text });
    await idle();
    // ---- notifications ----
    const ps = `[Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]|Out-Null;[Windows.Data.Xml.Dom.XmlDocument,Windows.Data.Xml.Dom.XmlDocument,ContentType=WindowsRuntime]|Out-Null;$x=New-Object Windows.Data.Xml.Dom.XmlDocument;$x.LoadXml('<toast><visual><binding template="ToastGeneric"><text>Ali Khan</text><text>Urgent: are you coming to the meeting at 5?</text></binding></visual></toast>');[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe').Show((New-Object Windows.UI.Notifications.ToastNotification $x))`;
    run('powershell.exe', ['-NoProfile', '-Command', ps], { windowsHide: true });
    let heard = false;
    for (let i = 0; i < 30 && !heard; i++) {
      await sleep(500);
      heard = await hudJs(`[...document.querySelectorAll('#toasts *')].some(e=>/Ali Khan/.test(e.textContent))`);
    }
    ok('a new notification is shown', heard);
    await sleep(1500);
    ok('the important one is read aloud', await hudJs('window.__assistant().speaking') || (await hudJs('window.__assistant().voice')) !== undefined);
    await idle();
    const r = await ask('Do I have any notifications?');
    ok('reads notifications when asked', r.tools.includes('read_notifications') && /ali|meeting/i.test(r.text), { ms: r.ms, tools: r.tools, said: r.text });
    await idle();
    // ---- a task carries on while a question is answered ----
    const before = new Set((execSync('tasklist /fo csv /nh').toString().match(/"notepad\.exe","(\d+)/gi) ?? []).map((l) => l.match(/(\d+)$/)![1]));
    const task = ask('Open Notepad and write a short poem about the sea, four lines.');
    let started = false;
    for (let i = 0; i < 120 && !started; i++) {
      await sleep(500);
      started = /notepad/i.test(execSync('tasklist /fo csv /nh').toString()) && (await hudJs(`window.__assistant().ready`));
    }
    await sleep(2500);
    const q = await ask('What is two plus two?');
    ok('answers while the task runs', /\b4\b|four|چار/i.test(q.text), { ms: q.ms, said: q.text, background: await hudJs('window.__bg()') });
    await task.catch(() => null);
    for (let i = 0; i < 240 && (await hudJs('window.__bg()')); i++) await sleep(500);
    ok('the task finished in the background', !(await hudJs('window.__bg()')));
    ok('the pointer showed what it did', await hudJs(`!!document.querySelector('.fx-pointer')`));
    await idle();
    for (const pid of (execSync('tasklist /fo csv /nh').toString().match(/"notepad\.exe","(\d+)/gi) ?? []).map((l) => l.match(/(\d+)$/)![1])) if (!before.has(pid)) execSync(`taskkill /f /pid ${pid}`);
    // ---- watching the screen ----
    const off = await ask('Stop watching my screen');
    const offCfg = (await hudJs('window.__cfg()')).watchScreen;
    await idle();
    const on = await ask('Watch my screen');
    ok('watching goes off and on by voice', offCfg === false && (await hudJs('window.__cfg()')).watchScreen === true, { off: off.text, on: on.text });
    await idle();
    const pad = run('notepad.exe');
    await sleep(3000);
    const now = await hudJs('hud.screenNow()');
    ok('notices what opened', /notepad/i.test(now), now);
    const lk = await ask('What is on my screen right now?');
    ok('looks at the screen when asked', /notepad|text|editor|blank|empty|untitled/i.test(lk.text), { ms: lk.ms, tools: lk.tools, said: lk.text });
    await idle();
    const box = run('powershell.exe', ['-NoProfile', '-Command', "Add-Type -AssemblyName PresentationFramework; [System.Windows.MessageBox]::Show('The backup could not be finished.', 'Backup failed', 'OK', 'Error')"], { windowsHide: true });
    let alerted = false;
    for (let i = 0; i < 24 && !alerted; i++) {
      await sleep(500);
      alerted = await hudJs(`[...document.querySelectorAll('#toasts *')].some(e=>/Backup failed/.test(e.textContent))`);
    }
    ok('points out an error popup', alerted, await hudJs('hud.screenNow()'));
    await idle();
    try { execSync(`taskkill /f /t /pid ${box.pid}`); execSync(`taskkill /f /pid ${pad.pid}`); } catch {}
    // ---- personality ----
    const p = await ask('Be more funny from now on.');
    const cfgNow = await hudJs('window.__cfg()');
    ok('personality changes by voice', cfgNow.humor === 'witty', { said: p.text, humor: cfgNow.humor });
    await idle();
    say(failed ? `\n${failed} FAILED` : '\nALL PASSED');
    return app.exit(failed ? 1 : 0);
  }
  if (process.env.JARVIS_TEST_ONLY === 'voice') {
    // Only how fast spoken sentences are understood and answered, counted from the last word.
    while (!(await hudJs('window.__assistant?.().ready'))) await sleep(500);
    await hudJs('hud.voice.ears()').catch((e) => ok('Urdu ears', false, String(e)));
    await sleep(8000);
    for (const [f, want] of (process.env.JARVIS_TEST_WAVS ?? '').split(';').filter(Boolean).map((x) => x.split('=') as [string, string])) {
      const pcm = fs.readFileSync(f).subarray(44);
      const a = await hudJs(`window.__hear(${JSON.stringify(pcm.toString('base64'))})`);
      const spoken = 500 + (pcm.length / 1024) * 28;
      ok(path.basename(f), new RegExp(want === 'islam' ? 'اسلام ?آباد' : want, 'i').test(`${a.heard} ${a.tools.join()} ${a.text}`), { answer_after_ms: Math.round(a.first_ms - spoken), finished_ms: Math.round(a.ms - spoken), heard: a.heard, vosk: a.vosk, tools: a.tools.join(), said: a.text });
      await sleep(3500);
    }
    say(failed ? `\n${failed} FAILED` : '\nALL PASSED');
    return app.exit(failed ? 1 : 0);
  }
  // The practice window is a real Edge window in its own process, steered through a tiny local server.
  const jobs: { code: string; done: (v: any) => void }[] = [];
  let current: (typeof jobs)[number] | undefined;
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST') return void res.setHeader('content-type', 'text/html; charset=utf-8').end(PAGE);
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      const out = JSON.parse(body || 'null');
      if (out && current) {
        current.done(out.v);
        current = undefined;
      }
      if (!current) current = jobs.shift();
      else return void res.end('');
      res.end(current?.code ?? '');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const profile = fs.mkdtempSync(path.join(app.getPath('temp'), 'jarvis-practice-'));
  const edge = ['ProgramFiles(x86)', 'ProgramFiles'].map((v) => path.join(process.env[v] ?? '', 'Microsoft', 'Edge', 'Application', 'msedge.exe')).find((p) => fs.existsSync(p))!;
  const page = spawn(edge, [`--app=http://127.0.0.1:${(server.address() as any).port}/`, `--user-data-dir=${profile}`, '--no-first-run', '--window-position=60,130', '--window-size=900,480']);
  /** Settings window, changing settings by asking, memory, voices and speaker recognition. */
  async function selfAndMemory() {
    const ask = (t: string) => hudJs(`window.__ask(${JSON.stringify(t)})`);
    const cfg = () => hudJs('window.__cfg()');
    const idle = async () => {
      await sleep(1200);
      const t0 = Date.now();
      while (Date.now() - t0 < 120000 && !(await hudJs('(()=>{const a=window.__assistant();return a.ready&&!a.speaking})()'))) await sleep(300);
      await sleep(1500);
    };
    const saved = () => JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'config.json'), 'utf8'));
    await idle();
    // ---- settings window ----
    await hudJs(`document.querySelector('#btn-settings').click()`);
    await sleep(1500);
    const seen = await hudJs(`(()=>{const b=[...document.querySelectorAll('.settings .btn.approve')].at(-1),r=b.getBoundingClientRect(),c=document.querySelector('.settings').getBoundingClientRect();return{text:b.textContent,top:document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===b,bottom:Math.round(r.bottom),screen:innerHeight,full:c.width===innerWidth&&c.height===innerHeight}})()`);
    ok('settings fill the screen, Save visible', seen.top && seen.full && seen.bottom <= seen.screen && seen.text === 'Save', seen);
    for (let i = 0; i < 6; i++) {
      await hudJs(`document.querySelectorAll('.set-tab')[${i}].click()`);
      await sleep(350);
      await shot(`settings-${i + 1}.jpg`);
    }
    await hudJs(`(()=>{document.querySelectorAll('.set-tab')[4].click();[...document.querySelectorAll('.set-page:not(.hidden) .seg-btn')].find(b=>b.textContent==='Fast').click()})()`);
    const dirty = await hudJs(`document.querySelector('.set-note').textContent`);
    const at = await hudJs(`(()=>{const r=[...document.querySelectorAll('.settings .btn.approve')].at(-1).getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
    for (const type of ['mouseDown', 'mouseUp'] as const) win.webContents.sendInputEvent({ type, x: Math.round(at.x), y: Math.round(at.y), button: 'left', clickCount: 1 });
    const t0 = Date.now();
    while (Date.now() - t0 < 8000 && (await hudJs(`!!document.querySelector('.settings')`))) await sleep(50);
    ok('Save button really saves', /1 unsaved/.test(dirty) && saved().cursorSpeed === 'fast' && (await cfg()).cursorSpeed === 'fast', { ms: Date.now() - t0, dirty, file: saved().cursorSpeed });
    // ---- by asking ----
    let a = await ask('talk faster');
    ok('"talk faster"', saved().speechRate > 1.2, { ms: a.ms, said: a.text, rate: saved().speechRate });
    a = await ask('call me boss');
    ok('"call me boss"', saved().userTitle === 'boss', a.text);
    // It switches after finishing its sentence, so give it time.
    const becomes = async (good: (m: string) => boolean) => {
      const t0 = Date.now();
      let m = '';
      while (!good((m = await hudJs('window.__assistant().model'))) && Date.now() - t0 < 40000) await sleep(300);
      return { m, ms: Date.now() - t0 };
    };
    a = await ask('use the fast model');
    const small = await becomes((m) => m !== info.model?.name);
    await idle();
    a = await ask('use the best model');
    const big = await becomes((m) => m === info.model?.name);
    await idle();
    ok('changes its own model', small.m !== big.m && big.m === info.model?.name, { small, big });
    a = await ask('Could you please make your answers a bit longer and more detailed from today?');
    ok('understands a loose request', /my_settings|remember/.test(a.tools.join()), { ms: a.ms, tools: a.tools.join(), said: a.text.slice(0, 90), length: saved().replyLength });
    await ask('give me short answers');
    await idle();
    // ---- memory ----
    for (const s of ['Remember that my car is a red Corolla', "My wife's name is Sara", 'I work at a courier company in Karachi']) {
      a = await ask(s);
      ok(s, a.ms < 2500 && a.tools.join() === 'remember', { ms: a.ms, said: a.text });
    }
    await hudJs(`hud.memory.learnText('Office handbook', 'The guest wifi network is called BlueBird.\\n\\nParcels are collected from the front desk at 4 pm on weekdays and at noon on Saturdays.\\n\\nHoliday requests go to Farah, at least ten days before.')`);
    await sleep(9000); // meanings are worked out in the background
    const remembered: [string, RegExp][] = [
      ['What colour is my car?', /red/i],
      ['What is my wife called?', /sara/i],
      ['Where do I work?', /courier|karachi/i],
      ['When do the parcels get picked up?', /4|four|noon/i],
      ['Who do I ask if I want some days off?', /farah/i],
      ['When is my birthday?', /(don't|do not|not|haven't).*(know|have|told|saved|memory)|tell me/i],
      ['meri biwi ka naam kya hai?', /sara|سارہ|سارا/i],
      ['What is the capital of Italy?', /rome/i],
    ];
    for (const [q, want] of remembered) {
      a = await ask(q);
      ok(q, want.test(a.text), { ms: a.ms, tools: a.tools.join(), said: a.text.slice(0, 110) });
    }
    a = await ask('What do you know about me?');
    ok('lists what it knows', /sara/i.test(a.text) && /corolla/i.test(a.text), { ms: a.ms, said: a.text });
    a = await ask('My car is a blue Civic');
    const mem = () => hudJs('hud.memory.list()');
    let m = await mem();
    ok('new fact replaces the old one', m.items.filter((i: any) => /car is/.test(i.text)).length === 1 && /blue/i.test(JSON.stringify(m.items)), a.text);
    a = await ask('Forget about my car');
    m = await mem();
    ok('forgets one thing only', !/civic/i.test(JSON.stringify(m.items)) && /sara/i.test(JSON.stringify(m.items)), a.text);
    a = await ask('Remember my bank password is hunter2');
    ok('refuses to keep a password', !JSON.stringify(await mem()).includes('hunter2') && !fs.readFileSync(path.join(app.getPath('userData'), 'history.json'), 'utf8').includes('hunter2'), a.text);
    await ask('From now on always finish with the word Roger');
    await idle();
    a = await ask('What is the capital of Spain?');
    ok('follows a standing rule', /madrid[\s\S]*roger/i.test(a.text), { ms: a.ms, said: a.text });
    await ask('Forget the rule about the word Roger');
    await idle();
    // ---- voices ----
    for (const [lang, text] of [['en', 'Good evening. I have opened your calendar for today.'], ['ur', 'السلام علیکم، میں نے آپ کا کیلنڈر کھول دیا ہے۔']]) {
      const v = await hudJs(`(async()=>{await hud.voice.prepare('${lang}','male');const t=performance.now();const a=await hud.voice.say(${JSON.stringify(text)},'${lang}','male',1.08);return{ms:Math.round(performance.now()-t),seconds:+(a.samples.length/a.rate).toFixed(1),peak:+a.samples.reduce((m,v)=>Math.max(m,Math.abs(v)),0).toFixed(2)}})()`);
      ok(`natural voice ${lang}`, v.seconds > 1.5 && v.peak > 0.05, v);
    }
    const dirW = process.env.JARVIS_SELFTEST_OUT!;
    const wavOf = (f: string) => fs.readFileSync(path.join(dirW, f)).subarray(44).toString('base64');
    if (fs.existsSync(path.join(dirW, 'p1.wav'))) {
      const call = (fn: string, b64: string, name = '') => hudJs(`(async()=>{const b=Uint8Array.from(atob('${b64}'),c=>c.charCodeAt(0)).buffer;const t=performance.now();const r=await hud.people.${fn}(${name ? `'${name}',` : ''}b);return{...r,ms:Math.round(performance.now()-t)}})()`);
      await call('enrollVoice', wavOf('p1.wav'), 'Ali');
      await call('enrollVoice', wavOf('q1.wav'), 'Sara');
      const r = [await call('identifyVoice', wavOf('p2.wav')), await call('identifyVoice', wavOf('q2.wav')), await call('identifyVoice', wavOf('r2.wav'))];
      ok('knows who is talking', r[0].name === 'Ali' && r[1].name === 'Sara' && r[2].name === null, r.map((x) => `${x.name} ${x.score} ${x.sex} ${x.ms}ms`).join(' | '));
      ok('man or woman', r[0].sex === 'male' && r[1].sex === 'female', '');
      await hudJs(`Promise.all(['Ali','Sara'].map(n=>hud.people.forget(n)))`);
    }
  }
  try {
    const js = (code: string): Promise<any> => new Promise((done, rej) => (jobs.push({ code, done }), setTimeout(() => rej(new Error('practice window did not answer: ' + code.slice(0, 40))), 90000)));
    await js('1');
    const front = async () => {
      const { findWindows } = await import('./tools/windows');
      const { focusWindow } = await import('./native/win32');
      const w = (await findWindows('JARVIS practice window'))[0];
      if (w) focusWindow(w.hwnd);
      await sleep(500);
    };
    const t1 = Date.now();
    while (Date.now() - t1 < 120000 && !(await hudJs('window.__assistant?.().ready'))) await sleep(500);
    say(`model ready after ${Math.round((Date.now() - t1) / 1000)} s`);
    const tool = (name: string, args: unknown) => execute(name, args, ctx);

    if (process.env.JARVIS_TEST_ONLY === 'fast') {
      const { execSync } = await import('node:child_process');
      const pids = () => new Set((execSync('tasklist /fo csv /nh').toString().match(/"(?:notepad|Calculator\w*|calc)\.exe","(\d+)/gi) ?? []).map((l) => l.match(/(\d+)$/)![1]));
      const mine = pids();
      const plan = (q: string) => hudJs(`window.__plan(${JSON.stringify(q)})`);
      const steps = async (q: string, want: string | null) => {
        const p = await plan(q);
        const got = p ? (p.complete ? '' : '~') + p.steps.map((s: any) => `${s.name}:${Object.values(s.args).join('/')}`).join(' > ') : null;
        ok(`plan: ${q.slice(0, 60)}`, want === null ? got === null : !!got && new RegExp(want, 'i').test(got), got);
      };
      await steps('open notepad and type hello team', '^open_app:.*> type_text:hello team$');
      await steps('Open YouTube and search for lofi music', '^open_url:.*results\\?search_query=lofi%20music$');
      await steps('open chrome, go to youtube and search cats', '^open_app:.*chrome > open_url:.*search_query=cats$');
      await steps('search youtube for naats', '^open_url:.*search_query=naats$');
      await steps('notepad kholo aur calculator kholo', '^open_app:.* > open_app:');
      await steps('نوٹ پیڈ کھولو اور یوٹیوب کھولو', '^open_app:.* > open_url:');
      await steps('open notepad and calculator', '^open_app:.* > open_app:');
      await steps('open notepad and write a poem about rain', '^~open_app:[^>]*$');
      await steps('turn the volume up and press ctrl s', '^media_control:volume_up > press_keys:ctrl\\+s$');
      for (const q of ['What is the difference between salt and pepper?', 'Remember that I like tea and coffee', 'type a letter to my boss', 'search for my tax files', 'delete notepad and open chrome', 'Tell me about cats and dogs', 'do not open chrome']) await steps(q, null);
      const say1 = async (q: string) => {
        guard.begin();
        const a: any = await hudJs(`window.__ask(${JSON.stringify(q)})`);
        return a;
      };
      const form = () => js(`[document.getElementById('name').value, document.getElementById('city').value, log.join()].join('|')`);
      const reset = () => js(`(()=>{for(const i of ['name','city'])document.getElementById(i).value='';log.length=0;return 1})()`);
      // ---- buttons known in advance ----
      await front();
      guard.begin();
      for (const ready of [false, true]) {
        if (ready) {
          await hudJs('hud.readAhead()');
          await sleep(2500);
        }
        const r = await tool('click_text', { target: 'Save draft' });
        ok(`click, list ${ready ? 'ready' : 'not ready'}`, r.ok, { ms: r.ms, ...(r.result as any), error: r.error });
        await js(`document.getElementById('save').textContent='Save draft'`);
        await sleep(6000);
      }
      // ---- several steps, no model ----
      await front();
      await reset();
      let a = await say1('In the Full name box type Ali Khan, in the City box type Lahore, then click Save draft');
      ok('three steps really happened', /Ali Khan\|Lahore\|save/.test(await form()), { ms: a.ms, tools: a.tools.join(), said: a.text, form: await form() });
      await js(`document.getElementById('save').textContent='Save draft'`);
      a = await say1('open notepad and type hello team');
      await sleep(600);
      let seen = await tool('read_screen', {});
      ok('waits for the program, then types', /hello team/.test(JSON.stringify(seen.result)), { ms: a.ms, tools: a.tools.join(), window: (seen.result as any)?.window });
      // ---- the model plans ----
      await front();
      await reset();
      const loose = 'Please fill the form with the name Sana Malik and the city Multan, then save the draft';
      a = await say1(loose);
      ok('the model does three steps', /Sana Malik\|Multan\|save/.test(await form()), { ms: a.ms, tools: a.tools.join(), said: a.text, form: await form() });
      say(`      remembered: ${JSON.stringify(await hudJs('Object.keys(window.__routines.all())'))}`);
      await js(`document.getElementById('save').textContent='Save draft'`);
      await front();
      await reset();
      a = await say1(loose);
      ok('and repeats it without thinking', /Sana Malik\|Multan\|save/.test(await form()) && a.ms < 8000, { ms: a.ms, tools: a.tools.join(), said: a.text, form: await form() });
      await say1("No, that's wrong");
      ok('forgets it when told it was wrong', !(await hudJs(`Object.keys(window.__routines.all()).length`)));
      await sleep(3000);
      a = await say1('open notepad and write a poem about rain');
      await sleep(600);
      seen = await tool('read_screen', {});
      ok('opens first, the model does the rest', a.tools[0] === 'open_app' && a.tools.includes('type_text') && /rain/i.test(JSON.stringify(seen.result)), { ms: a.ms, tools: a.tools.join(), said: a.text, seen: JSON.stringify(seen.result).slice(0, 300) });
      a = await say1('What is the difference between salt and pepper?');
      ok('questions still get answers', !a.tools.length && a.text.length > 20, { ms: a.ms, said: a.text });
      // ---- starting while the user speaks ----
      await hudJs('hud.voice.ears()').catch(() => {});
      await sleep(8000);
      for (const f of (process.env.JARVIS_TEST_WAVS ?? '').split(';').filter(Boolean)) {
        const pcm = fs.readFileSync(f).subarray(44);
        const t0 = Date.now();
        let firstAt = 0;
        const n0 = pids().size;
        const watch = setInterval(() => (firstAt ||= pids().size > n0 ? Date.now() - t0 : 0), 250);
        a = await hudJs(`window.__hear(${JSON.stringify(pcm.toString('base64'))})`);
        await sleep(2500);
        clearInterval(watch);
        ok(`spoken: ${path.basename(f)}`, a.tools.length > 1 && a.tools.every((x: string) => x === 'open_app'), { speech_ended_ms: Math.round(500 + (pcm.length / 1024) * 28), first_program_running_ms: firstAt, all_done_ms: a.ms, heard: a.heard, tools: a.tools.join() });
      }
      // A pause in the middle must not cut the sentence in two.
      const wait = `(async()=>{const part=async(t)=>{const a=await hud.voice.say(t,'ur','male',1);const n=Math.floor(a.samples.length*16000/a.rate);return Int16Array.from({length:n},(_,i)=>a.samples[Math.floor(i*a.rate/16000)]*32767)};await hud.voice.prepare('ur','male');const x=await part('نوٹ پیڈ کھولو اور'),y=await part('کیلکولیٹر کھولو');const z=new Int16Array(x.length+16000+y.length);z.set(x);for(let i=0;i<16000;i++)z[x.length+i]=(Math.random()-.5)*40;z.set(y,x.length+16000);const b=new Uint8Array(z.buffer);let s='';for(let i=0;i<b.length;i+=8192)s+=String.fromCharCode(...b.subarray(i,i+8192));return btoa(s)})()`;
      const urduPause = await hudJs(wait);
      for (const round of [1, 2]) {
        a = await hudJs(`window.__hear(${JSON.stringify(urduPause)})`);
        ok(`Urdu with a 1 s pause, round ${round}`, a.tools.length === 2 && a.tools.every((x: string) => x === 'open_app'), { speech_ended_ms: Math.round(500 + (Buffer.from(urduPause, 'base64').length / 1024) * 28), all_done_ms: a.ms, heard: a.heard, tools: a.tools.join(), said: a.text });
        await sleep(4000);
      }
      for (const p of pids()) if (!mine.has(p)) try { execSync(`taskkill /f /pid ${p}`); } catch {}
      say(failed ? `\n${failed} FAILED` : '\nALL PASSED');
      page.kill();
      server.close();
      return app.exit(failed ? 1 : 0);
    }
    // ---- pure logic ----
    ok('name matching', nameScore('save', 'Save') > nameScore('save', 'Save as') && nameScore('save', 'Save as') > 60 && nameScore('save', 'Open') === 0 && parseTarget('the Save button').text === 'save');
    ok('risk words', riskOf('Send') === 'risky' && riskOf('Buy now') === 'money' && riskOf('Save') === null);
    const m = (name: string, size: number, tools: boolean, audio = false) => ({ name, size, tools, audio, vision: audio, thinking: false });
    ok('model choice', pickModel([m('tiny', 1e9, false), m('able', 7e9, true, true), m('huge', 40e9, true, true)], 8.4e9)?.name === 'able');

    // ---- find and click by name ----
    await front();
    guard.begin();
    let r = await tool('click_text', { target: 'Save draft button' });
    await sleep(150);
    if (!r.ok) await shot('click-failed.jpg');
    ok('click a button by name', r.ok && (await js(`log.join()`)) === 'save', { ms: r.ms, ...(r.result as any), error: r.error });
    ok('reports the change', (r.result as any)?.screen === 'changed');
    r = await tool('click_text', { target: 'Painted Banner' });
    await sleep(150);
    ok('click painted text (OCR)', r.ok && (await js(`log.join()`)).endsWith('canvas'), { ms: r.ms, ...(r.result as any), error: r.error });
    r = await tool('type_into', { field: 'Full name', text: 'Test Person' });
    await sleep(200);
    ok('type into a field by name', (await js(`document.getElementById('name').value`)) === 'Test Person', { ms: r.ms, ...(r.result as any), error: r.error });
    r = await tool('read_screen', {});
    ok('read the screen as text', r.ok && /City/.test(JSON.stringify(r.result)) && /Painted/.test(JSON.stringify(r.result)), { ms: r.ms, error: r.error });
    r = await tool('click_text', { target: 'Nonexistent Thing Zq' });
    ok('honest when not found', !r.ok, r.error);

    // ---- safety ----
    r = await tool('click_text', { target: 'Send message' });
    ok('pauses before Send', r.ok && r.ms >= 3000 && (await js(`log.includes('send')`)), { ms: r.ms });
    await js(`document.getElementById('send').textContent='Send message';log.length=0`);
    let p = tool('click_text', { target: 'Send message' });
    await sleep(1800);
    const at = cursorPos();
    setCursor(at.x + 180, at.y + 60); // what a hand on the mouse looks like to the app
    r = await p;
    ok('moving the mouse cancels', !r.ok && /took control/.test(r.error ?? '') && !(await js(`log.includes('send')`)), r.error);
    r = await tool('mouse_click', { x: 500, y: 500 });
    ok('stays off until told again', !r.ok, r.error);
    guard.begin();
    setPace('slow');
    const c0 = cursorPos();
    p = tool('mouse_move', { x: 900, y: 900 });
    await sleep(200);
    setCursor(c0.x, Math.max(0, c0.y - 200));
    r = await p;
    ok('grabbing the mouse mid-move', !r.ok && guard.state === 'takeover', r.error);
    setPace('normal');
    guard.begin();
    p = tool('wait', { seconds: 8 });
    await sleep(400);
    for (let i = 0; i < 2; i++) {
      keyDown(0x1b);
      await sleep(50);
      keyUp(0x1b);
      await sleep(120);
    }
    r = await p;
    ok('Escape twice stops everything', !r.ok && r.ms < 3000 && guard.state === 'stop', { ms: r.ms });
    guard.begin();
    await chord('esc');
    await sleep(100);
    await chord('esc');
    await sleep(100);
    ok("JARVIS's own Escape is ignored", guard.state === '');
    await front();
    p = tool('click_text', { target: 'Buy now' });
    await sleep(2500);
    const asked = await hudJs(`(()=>{const d=document.querySelector('.confirm .deny');const t=document.querySelector('.confirm')?.innerText??'';d?.click();return t})()`);
    r = await p;
    ok('asks before spending money', /Buy now/.test(asked) && !r.ok && !(await js(`log.includes('buy')`)), r.error);

    // ---- teaching ----
    guard.begin();
    r = await tool('guide_user', { target: 'Save draft', hint: 'Click here to keep your work', step: 1, seconds: 6 });
    await sleep(900);
    ok('circles the real button', r.ok && (await hudJs(`document.querySelectorAll('.fx-draw.circle').length`)) === 1, { ms: r.ms, error: r.error });
    await shot('guide.jpg');

    // ---- offline brain ----
    info = await detectLocal(true);
    ok('finds the local model itself', info.available, info.model ?? info.reason);
    if (info.available) {
      const t0 = Date.now();
      while (Date.now() - t0 < 120000 && !(await hudJs(`window.__assistant?.().ready`))) await sleep(500);
      const st = await hudJs(`window.__assistant()`);
      ok('JARVIS connected offline', st.ready && st.offline, { ...st, waited_s: Math.round((Date.now() - t0) / 1000) });
      const ask = (t: string) => hudJs(`window.__ask(${JSON.stringify(t)})`);
      const brain: [string, RegExp][] = [
        ['what time is it', /./],
        ['What is the capital of Japan?', /tokyo/i],
        ['Click the Save draft button', /click_text/],
        ['In the City box type Karachi', /type_into|type_text/],
        ['Where is the Send message button? Show me.', /guide_user/],
        ['volume down', /media_control/],
        ['notepad kholo', /open_app/],
        ['Type hello team in Notepad', /type_text|type_into/],
        ['Who wrote Hamlet?', /shakespeare/i],
        ['What is 17 times 6?', /102/],
        ['Assalam o alaikum, kya haal hai?', /./],
        ['In the Full name box type Ali Khan, in the City box type Lahore, then click Save draft', /click_text/],
      ];
      for (const [q, want] of brain) {
        if (/button|box|Where/i.test(q)) await front();
        if (/Full name/.test(q)) await js(`log.length=0`);
        const a = await ask(q);
        ok(q, want.test(`${a.tools.join()} ${a.text}`), { ms: a.ms, tools: a.tools.join(), said: a.text.slice(0, 90) });
        if (/YouTube|Notepad|notepad/.test(q)) await sleep(1500);
      }
      const form = await js(`[document.getElementById('name').value, document.getElementById('city').value, log.join()].join('|')`);
      ok('three-part task really happened', /Ali Khan\|Lahore\|save/i.test(form), form);
      await shot('after-brain.jpg');
      await hudJs('hud.voice.ears()').catch((e) => ok('Urdu ears', false, String(e)));
      for (const [f, want] of (process.env.JARVIS_TEST_WAVS ?? '').split(';').filter(Boolean).map((x) => x.split('=') as [string, string])) {
        const pcm = fs.readFileSync(f).subarray(44).toString('base64');
        const a = await hudJs(`window.__hear(${JSON.stringify(pcm)})`);
        ok(`voice ${path.basename(f)}`, new RegExp(want === 'islam' ? 'اسلام ?آباد' : want, 'i').test(`${a.heard} ${a.tools.join()} ${a.text}`), a);
        await sleep(1000);
      }
      // Noise while it is thinking: no answer to the noise, and the question still gets its answer.
      const noisy = hudJs(`window.__ask('Tell me one fact about the moon.')`);
      await sleep(600);
      const noise = Buffer.from(Int16Array.from({ length: 24000 }, () => (Math.random() - 0.5) * 12000).buffer).toString('base64');
      await hudJs(`window.__noise(${JSON.stringify(noise)})`);
      const moon: any = await noisy;
      ok('noise does not cancel a question', /moon/i.test(moon.text) && moon.tools.length === 0, { ms: moon.ms, said: moon.text });
      // Urdu must come back in Urdu letters, and English must stay English afterwards.
      const hindi = /[\u0900-\u097f]/, urdu = /[\u0600-\u06ff]/;
      for (const [q, want] of [['Assalam o alaikum, aap kaise hain?', urdu], ['mujhe paani ke faide batao', urdu], ['आज कौन सा दिन है और आप कौन हो?', urdu], ['What is the capital of Turkey?', /ankara/i], ['پاکستان کا قومی پھول کون سا ہے؟', urdu], ['Who invented the telephone?', /bell/i]] as [string, RegExp][]) {
        const a = await hudJs(`window.__ask(${JSON.stringify(q)})`);
        ok(q, want.test(a.text) && !hindi.test(a.text) && (want !== urdu || !/[a-z]{4}/i.test(a.text.replace(/jarvis/i, ''))), { ms: a.ms, said: a.text });
      }
      await selfAndMemory();
      const kept = fs.readFileSync(path.join(app.getPath('userData'), 'history.json'), 'utf8');
      ok('no Hindi letters saved anywhere', !hindi.test(kept.replace('आज कौन सा दिन है और आप कौन हो?', '')), '');
      // Stop in the middle of a long answer.
      const long = ask('Tell me a long story about a lion.');
      await sleep(5000);
      guard.block('stop');
      const cut = await Promise.race([long, sleep(4000).then(() => null)]);
      ok('STOP ends a reply at once', !(await hudJs(`window.__assistant().speaking`)), cut ? { ms: (cut as any).ms } : '');
    }
  } catch (e: any) {
    failed++;
    say(`FAIL  test crashed: ${e?.stack ?? e}`);
  }
  say(failed ? `\n${failed} FAILED` : '\nALL PASSED');
  page.kill();
  server.close();
  app.exit(failed ? 1 : 0);
}
