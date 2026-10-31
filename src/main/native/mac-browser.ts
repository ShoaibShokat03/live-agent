/**
 * macOS browsers via AppleScript/JXA: exact tab titles, URLs and the active tab for Chrome-family
 * browsers (Chrome, Edge, Brave, Vivaldi, Arc) and Safari, plus direct tab control.
 * First use triggers macOS's "allow JARVIS to control <browser>" Automation prompt.
 */
import { asStr, jxa } from './mac';

const CHROMIUM = ['Google Chrome', 'Microsoft Edge', 'Brave Browser', 'Vivaldi', 'Arc'];
const BROWSER_APPS = [...CHROMIUM, 'Safari'];

export interface MacBrowserWindow {
  id: number; // window index (1-based) within the app — combined with browser name below
  browser: string;
  url?: string;
  tabs: { index: number; title: string; active: boolean; url: string }[];
}

export async function listMacBrowsers(): Promise<MacBrowserWindow[]> {
  return jxa<MacBrowserWindow[]>(`
    const out = [];
    for (const name of ${JSON.stringify(BROWSER_APPS)}) {
      let app; try { app = Application(name); if (!app.running()) continue; } catch (e) { continue; }
      const safari = name === 'Safari';
      try {
        app.windows().forEach((w, wi) => {
          try {
            const tabs = w.tabs();
            const active = safari ? w.currentTab().index() : w.activeTabIndex();
            const list = tabs.map((t, i) => ({ index: i + 1, title: safari ? t.name() : t.title(), url: t.url() || '', active: i + 1 === active }));
            out.push({ id: wi + 1, browser: name, url: (list.find((t) => t.active) || {}).url, tabs: list });
          } catch (e) {}
        });
      } catch (e) {}
    }
    return JSON.stringify(out);`, 30000);
}

export const isMacBrowserApp = (name: string) => BROWSER_APPS.some((b) => b.toLowerCase() === name.toLowerCase());

/** Tab/window actions on a macOS browser window (window index is 1-based, front window = 1). */
export async function macBrowserAction(browser: string, windowIndex: number, action: string, tabIndex?: number, url?: string) {
  const safari = browser === 'Safari';
  const active = safari ? 'w.currentTab()' : 'w.activeTab()';
  const body: Record<string, string> = {
    switch_tab: safari ? `w.currentTab = w.tabs[${(tabIndex ?? 1) - 1}];` : `w.activeTabIndex = ${tabIndex ?? 1};`,
    close_tab: `w.tabs[${(tabIndex ?? 1) - 1}].close();`,
    new_tab: safari
      ? `const t = app.Tab({ url: ${asStr(url ?? 'about:blank')} }); w.tabs.push(t); w.currentTab = t;`
      : `w.tabs.push(app.Tab({ url: ${asStr(url ?? 'chrome://newtab')} }));`,
    navigate: `${active}.url = ${asStr(url ?? '')};`,
    reload: safari ? `${active}.url = ${active}.url();` : `${active}.reload();`,
    back: safari ? `app.doJavaScript('history.back()', { in: ${active} });` : `${active}.goBack();`,
    forward: safari ? `app.doJavaScript('history.forward()', { in: ${active} });` : `${active}.goForward();`,
    new_window: safari ? `app.Document({ url: ${asStr(url ?? 'about:blank')} }).make();` : `const nw = app.Window().make(); ${url ? `nw.activeTab.url = ${asStr(url)};` : ''}`,
    close_window: `w.close();`,
  };
  if (!body[action]) throw new Error(`Unsupported action ${action}`);
  await jxa(`const app = Application(${asStr(browser)}); app.activate(); const w = app.windows[${windowIndex - 1}]; ${body[action]} return '"ok"';`);
}
