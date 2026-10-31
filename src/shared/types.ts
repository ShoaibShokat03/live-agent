/** Minimal JSON-Schema subset used to declare tool parameters (converted to Gemini Schema at connect time). */
export interface JSONSchema {
  type?: 'object' | 'string' | 'number' | 'integer' | 'boolean' | 'array';
  description?: string;
  properties?: Record<string, JSONSchema>;
  required?: string[];
  items?: JSONSchema;
  enum?: string[];
  minimum?: number;
  maximum?: number;
  default?: unknown;
}

export type ToolLocation = 'main' | 'renderer';

/** What the model sees + how the dispatcher should run a tool. */
export interface ToolManifest {
  name: string;
  description: string;
  parameters: JSONSchema;
  /** Requires explicit user approval before running. */
  confirm?: boolean;
  timeoutMs?: number;
  location: ToolLocation;
}

export interface ToolImage {
  data: string; // base64
  mimeType: string;
}

export interface ToolResult {
  ok: boolean;
  result?: unknown;
  error?: string;
  ms: number;
  /** Image produced by the tool; streamed to the model as a vision frame. */
  image?: ToolImage;
}

export interface StatsSnapshot {
  cpu: number; // 0-100
  cores: number[];
  memUsed: number;
  memTotal: number;
  disk?: { used: number; total: number };
  uptime: number;
  procMem: number;
}

export interface AppConfig {
  apiKey: string;
  model: string;
  /** Model used by locate_on_screen for precise visual targeting. */
  visionModel: string;
  voice: string;
  userTitle: string;
  autoApprove: boolean;
  memories: { id: string; text: string; at: string }[];
  /** Persona: JARVIS (male), FRIDAY (female) or a custom assistant. */
  persona: 'jarvis' | 'friday' | 'custom';
  assistantName: string;
  gender: 'male' | 'female';
  /** Custom persona description (style, accent, attitude). */
  personality: string;
  /** Listen locally for the assistant's name while asleep (offline Vosk). */
  wakeWord: boolean;
  /** Launch automatically when Windows starts (into the tray, asleep, listening for its name). */
  startWithWindows: boolean;
  /** Why a saved key couldn't be used (shown in Settings). */
  keyIssue?: string;
}

export type FxEvent =
  | { type: 'click'; x: number; y: number; button: string }
  | { type: 'move'; x: number; y: number }
  | { type: 'type'; text: string }
  | { type: 'scan'; boxes: { x: number; y: number; width: number; height: number }[] }
  | { type: 'target'; box: { x: number; y: number; width: number; height: number }; label: string };

export type AppEvent = { type: 'timer'; id: string; label: string } | { type: 'voice-model'; pct: number } | { type: 'device'; text: string } | { type: 'wake-model'; pct: number } | { type: 'notice'; title: string; text: string };

export interface Turn { at: number; user: string; ai: string; tools: string[] }
/** Live context injected into the system prompt at every (re)connect. */
export interface BootContext { history: Turn[]; desktop: string; activity: string[]; os: 'windows' | 'mac' | 'linux' }

export interface ModelInfo { id: string; name: string }
export interface ModelList { live: ModelInfo[]; vision: ModelInfo[] }

export interface PersonSummary { name: string; faceSamples: number; voiceSamples: number; since: string }
export interface VoiceMatch { name: string | null; score: number; candidates: { name: string; score: number }[] }

export type HotkeyAction = 'toggle-mic' | 'toggle-hud' | 'toggle-vision';

/** API exposed by the preload script as `window.hud`. */
export interface HudBridge {
  getConfig(): Promise<AppConfig>;
  setConfig(patch: Partial<AppConfig>): Promise<AppConfig>;
  toolManifest(): Promise<ToolManifest[]>;
  /** Global shortcuts actually bound (fallbacks are used when a combo is taken). */
  hotkeys(): Promise<{ mic: string; hud: string; vision: string }>;
  execTool(name: string, args: unknown): Promise<ToolResult>;
  stats(): Promise<StatsSnapshot>;
  screenFrame(): Promise<ToolImage & { width: number; height: number }>;
  /** Stores AI-generated HTML in the main process and returns its sandboxed visual:// URL. */
  putVisual(id: string, html: string): Promise<string>;
  /** Window-local rects [x, y, w, h] of clickable HUD elements; everything else is click-through. */
  setHitRects(rects: number[][]): void;
  /** Force mouse capture (dragging, editing) regardless of rects. */
  setHitLock(locked: boolean): void;
  /** Make the overlay the real foreground window so it receives the keyboard. */
  focus(): void;
  readClipboard(): Promise<string>;
  /** Make sure the offline wake-word model is on disk (downloads ~41 MB once). */
  wakeModel(): Promise<void>;
  bootContext(): Promise<BootContext>;
  addTurn(t: Turn): void;
  log(level: 'error' | 'warn' | 'info', src: string, msg: string, detail?: unknown): void;
  openLogs(): void;
  mcp: {
    status(): Promise<{ name: string; ok: boolean; tools: number; error?: string }[]>;
    open(): void;
    reload(): Promise<{ name: string; ok: boolean; tools: number; error?: string }[]>;
  };
  /** Models available to an API key (defaults to the saved key); also validates the key. */
  listModels(apiKey?: string): Promise<ModelList>;
  people: {
    list(): Promise<PersonSummary[]>;
    faces(): Promise<{ name: string; descriptors: number[][] }[]>;
    addFaces(name: string, descriptors: number[][]): Promise<{ name: string; faceSamples: number }>;
    forget(name: string): Promise<boolean>;
    enrollVoice(name: string, pcm: ArrayBuffer): Promise<{ name: string; voiceSamples: number }>;
    identifyVoice(pcm: ArrayBuffer): Promise<VoiceMatch>;
  };
  hide(): void;
  quit(): void;
  restart(): void;
  onHotkey(cb: (a: HotkeyAction) => void): void;
  onFx(cb: (e: FxEvent) => void): void;
  onEvent(cb: (e: AppEvent) => void): void;
}
