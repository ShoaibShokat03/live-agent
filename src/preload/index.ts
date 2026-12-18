import { contextBridge, ipcRenderer } from 'electron';
import type { HudBridge } from '../shared/types';

const on = (channel: string) => (cb: (p: any) => void) => {
  ipcRenderer.on(channel, (_e, payload) => cb(payload));
};

const bridge: HudBridge = {
  getConfig: () => ipcRenderer.invoke('config:get'),
  setConfig: (patch) => ipcRenderer.invoke('config:set', patch),
  toolManifest: () => ipcRenderer.invoke('tools:manifest'),
  hotkeys: () => ipcRenderer.invoke('app:hotkeys'),
  execTool: (name, args) => ipcRenderer.invoke('tools:exec', name, args),
  beginTask: () => ipcRenderer.send('agent:begin'),
  stopTask: () => ipcRenderer.send('agent:stop'),
  answer: (id, ok) => ipcRenderer.send('agent:answer', id, ok),
  online: () => ipcRenderer.invoke('net:online'),
  local: {
    detect: (start) => ipcRenderer.invoke('local:detect', start),
    chat: (id, req) => ipcRenderer.invoke('local:chat', id, req),
    abort: (id) => ipcRenderer.send('local:abort', id),
    setActive: (on) => ipcRenderer.send('local:active', on),
  },
  voice: {
    say: (text, lang, gender, rate) => ipcRenderer.invoke('voice:say', text, lang, gender, rate),
    prepare: (lang, gender) => ipcRenderer.invoke('voice:prepare', lang, gender),
    hear: (pcm, id, final, conf) => ipcRenderer.invoke('voice:hear', pcm, id, final, conf),
    ears: () => ipcRenderer.invoke('voice:ears'),
  },
  memory: {
    list: () => ipcRenderer.invoke('memory:list'),
    add: (text, kind) => ipcRenderer.invoke('memory:add', text, kind),
    learnText: (title, text) => ipcRenderer.invoke('memory:learnText', title, text),
    learnFile: () => ipcRenderer.invoke('memory:learnFile'),
    forget: (id) => ipcRenderer.invoke('memory:forget', id),
    relevant: (text) => ipcRenderer.invoke('memory:relevant', text),
  },
  onScreen: (name) => ipcRenderer.invoke('screen:has', name),
  readAhead: () => ipcRenderer.send('screen:readAhead'),
  matchApp: (name) => ipcRenderer.invoke('apps:match', name),
  stats: () => ipcRenderer.invoke('stats:get'),
  screenFrame: (force) => ipcRenderer.invoke('screen:frame', force),
  screenNow: () => ipcRenderer.invoke('screen:now'),
  screenMap: () => ipcRenderer.invoke('screen:map'),
  putVisual: (id, html) => ipcRenderer.invoke('visual:put', id, html),
  setHitRects: (rects) => ipcRenderer.send('hit:rects', rects),
  setHitLock: (locked) => ipcRenderer.send('hit:lock', locked),
  focus: () => ipcRenderer.send('win:focus'),
  readClipboard: () => ipcRenderer.invoke('clipboard:read'),
  wakeModel: () => ipcRenderer.invoke('wake:model'),
  bootContext: () => ipcRenderer.invoke('context:boot'),
  addTurn: (t) => ipcRenderer.send('history:add', t),
  log: (level, src, msg, detail) => ipcRenderer.send('log', level, src, msg, detail),
  openLogs: () => ipcRenderer.invoke('logs:open'),
  mcp: {
    status: () => ipcRenderer.invoke('mcp:status'),
    open: () => ipcRenderer.invoke('mcp:open'),
    reload: () => ipcRenderer.invoke('mcp:reload'),
  },
  listModels: (apiKey) => ipcRenderer.invoke('models:list', apiKey),
  people: {
    list: () => ipcRenderer.invoke('people:list'),
    faces: () => ipcRenderer.invoke('people:faces'),
    addFaces: (name, d) => ipcRenderer.invoke('people:addFaces', name, d),
    forget: (name) => ipcRenderer.invoke('people:forget', name),
    enrollVoice: (name, pcm) => ipcRenderer.invoke('voice:enroll', name, pcm),
    identifyVoice: (pcm) => ipcRenderer.invoke('voice:identify', pcm),
  },
  hide: () => ipcRenderer.send('win:hide'),
  quit: () => ipcRenderer.send('app:quit'),
  restart: () => ipcRenderer.send('app:restart'),
  onHotkey: on('hotkey'),
  onFx: on('fx'),
  onEvent: on('event'),
};

contextBridge.exposeInMainWorld('hud', bridge);
