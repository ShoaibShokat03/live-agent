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
  /** Only read once, to move facts from older versions into memory.json. */
  memories?: { id: string; text: string; at: string }[];
  /** Persona: JARVIS (male), FRIDAY (female) or a custom assistant. */
  persona: 'jarvis' | 'friday' | 'custom';
  assistantName: string;
  gender: 'male' | 'female';
  /** Custom persona description (style, accent, attitude). */
  personality: string;
  /** Listen locally for the assistant's name while asleep (offline Vosk). */
  wakeWord: boolean;
  /** auto = Gemini when there is a key and internet, otherwise the local model. */
  engine: 'auto' | 'cloud' | 'local';
  /** Local model to use; empty = pick the best one automatically. */
  localModel: string;
  /** Randomness of answers; null = the model's normal value. */
  creativity: number | null;
  /** Speed of the offline voice (1 = normal). */
  speechRate: number;
  replyLength: 'short' | 'normal' | 'detailed';
  /** Let the local model reason before answering (slower). */
  thinking: boolean;
  /** Local model's working memory in tokens. */
  contextSize: number;
  cursorSpeed: 'slow' | 'normal' | 'fast' | 'instant';
  /** Short cancellable countdown before clicks that send, post or delete. */
  reviewPause: boolean;
  /** Launch automatically when Windows starts (into the tray, asleep, listening for its name). */
  startWithWindows: boolean;
  /** Start again by itself if it closes without the user choosing Quit. */
  keepRunning: boolean;
  /** important = speak messages, calls and urgent ones; all = speak every one; off = never. */
  notifications: 'important' | 'all' | 'off';
  /** Keep an eye on the screen: what opens, switches and pops up, and a fresh look when asked about it. */
  watchScreen: boolean;
  /** Personality builder. */
  tone: 'formal' | 'friendly' | 'casual';
  humor: 'none' | 'light' | 'witty';
  energy: 'calm' | 'lively';
  /** Its own character: background, likes, opinions. */
  backstory: string;
  /** Why a saved key couldn't be used (shown in Settings). */
  keyIssue?: string;
}

export interface MemoryItem { id: string; text: string; kind: 'fact' | 'rule'; at: string }
export interface MemoryHit { text: string; from: 'fact' | 'rule' | 'document' | 'conversation'; title?: string; at: string }
export interface MemoryList { items: MemoryItem[]; docs: { id: string; title: string; source: string; at: string; parts: number }[] }

export interface LocalModel { name: string; size: number; tools: boolean; vision: boolean; audio: boolean; thinking: boolean }
export interface LocalInfo { available: boolean; reason: string; model: LocalModel | null; models: LocalModel[] }
export interface LocalMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  images?: string[];
  tool_calls?: { function: { name: string; arguments: Record<string, unknown> } }[];
  tool_name?: string;
}
export interface LocalToolSchema { type: 'function'; function: { name: string; description: string; parameters: JSONSchema } }
export interface LocalChatRequest { messages: LocalMessage[]; tools?: LocalToolSchema[]; format?: unknown; temperature?: number; maxTokens?: number; think?: boolean }
export interface LocalChatResult { text: string; calls: { name: string; args: Record<string, unknown> }[]; promptTokens: number; aborted?: boolean }

export type DrawShape = 'circle' | 'arrow' | 'box' | 'highlight' | 'text';
export interface DrawSpec { shape: DrawShape; x: number; y: number; width: number; height: number; text?: string; step?: number; seconds?: number; color?: string }

export type FxEvent =
  | ({ type: 'draw' } & DrawSpec)
  | { type: 'review'; label: string; seconds: number }
  | { type: 'ask'; id: number; title: string; detail: string }
  | { type: 'control'; kind: 'takeover' | 'stop' }
  | { type: 'local-text'; id: string; text: string }
  | { type: 'local-call'; id: string; call: { name: string; args: Record<string, unknown> } }
  | { type: 'click'; x: number; y: number; button: string; label?: string }
  | { type: 'aim'; x: number; y: number; label?: string }
  | { type: 'move'; x: number; y: number }
  | { type: 'type'; text: string }
  | { type: 'scan'; boxes: { x: number; y: number; width: number; height: number }[] }
  | { type: 'target'; box: { x: number; y: number; width: number; height: number }; label: string };

export type AppEvent =
  | { type: 'settings'; keys: (keyof AppConfig)[] }
  | { type: 'memory' }
  | { type: 'voice-download'; pct: number }
  | { type: 'model-download'; name: string; pct: number; done?: boolean; error?: string }
  | { type: 'timer'; id: string; label: string } | { type: 'voice-model'; pct: number } | { type: 'device'; text: string } | { type: 'wake-model'; pct: number } | { type: 'notice'; title: string; text: string }
  | { type: 'screen'; text: string }
  | { type: 'notification'; id: number; at: number; app: string; title: string; body: string; important: boolean; speak: boolean };

export interface Turn { at: number; user: string; ai: string; tools: string[] }
/** Live context injected into the system prompt at every (re)connect. */
export interface BootContext { history: Turn[]; desktop: string; activity: string[]; memory: MemoryList; os: 'windows' | 'mac' | 'linux' }

export interface ModelInfo { id: string; name: string }
export interface ModelList { live: ModelInfo[]; vision: ModelInfo[] }

export interface PersonSummary { name: string; faceSamples: number; voiceSamples: number; since: string }
export type VoiceLang = 'en' | 'ur';

export interface VoiceMatch { sex?: 'male' | 'female' | null; name: string | null; score: number; candidates: { name: string; score: number }[] }

export type HotkeyAction = 'toggle-mic' | 'toggle-hud' | 'toggle-vision';

/** API exposed by the preload script as `window.hud`. */
export interface HudBridge {
  getConfig(): Promise<AppConfig>;
  setConfig(patch: Partial<AppConfig>): Promise<AppConfig>;
  toolManifest(): Promise<ToolManifest[]>;
  /** Global shortcuts actually bound (fallbacks are used when a combo is taken). */
  hotkeys(): Promise<{ mic: string; hud: string; vision: string }>;
  execTool(name: string, args: unknown): Promise<ToolResult>;
  /** The user gave a new instruction: JARVIS may use the mouse and keyboard again. */
  beginTask(): void;
  /** Drop every pending action now. */
  stopTask(): void;
  answer(id: number, ok: boolean): void;
  online(): Promise<boolean>;
  local: {
    /** Find the local AI; start=true launches Ollama if it is installed but not running. */
    detect(start?: boolean): Promise<LocalInfo>;
    chat(id: string, req: LocalChatRequest): Promise<LocalChatResult>;
    abort(id: string): void;
    /** Tell the main process which engine is active, so offline really means offline. */
    setActive(on: boolean): void;
  };
  voice: {
    /** One sentence as sound; null while the voice is still being downloaded. */
    say(text: string, lang: VoiceLang, gender: 'male' | 'female', rate: number): Promise<{ samples: Float32Array; rate: number } | null>;
    prepare(lang: VoiceLang, gender: 'male' | 'female'): Promise<void>;
    /** What was said ('' = only noise), or null while the models are still being fetched. id = the sentence; final = false for a pause inside it. */
    hear(pcm: ArrayBuffer, id: number, final: boolean, englishConf?: number): Promise<Heard | null>;
    ears(): Promise<void>;
  };
  memory: {
    list(): Promise<MemoryList>;
    add(text: string, kind?: 'fact' | 'rule'): Promise<{ saved: string; replaced?: string; already?: boolean }>;
    learnText(title: string, text: string): Promise<{ learned: string; parts: number }>;
    /** Opens a file picker; null = cancelled. */
    learnFile(): Promise<{ learned: string; parts: number } | null>;
    forget(id: string): Promise<unknown>;
    /** The few memories that matter for this request. */
    relevant(text: string): Promise<MemoryHit[]>;
  };
  /** Exact name of an installed app that clearly matches, or null. */
  matchApp(name: string): Promise<string | null>;
  /** Exact label of a button, link or field in the window in front, or null. */
  onScreen(name: string): Promise<string | null>;
  /** Have the window in front read now, so the next click finds its target at once. */
  readAhead(): void;
  stats(): Promise<StatsSnapshot>;
  /** Latest screen frame; null when nothing changed since the last one. force = always send. */
  screenFrame(force?: boolean): Promise<(ToolImage & { width: number; height: number }) | null>;
  /** What is on the screen now and what happened just before ('' when not watching). */
  screenNow(): Promise<string>;
  /** Numbered list of what can be clicked or typed into in the window in front ('' if none). */
  screenMap(): Promise<string>;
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

export interface Heard { text: string; lang: 'en' | 'ur' }
