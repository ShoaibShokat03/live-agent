import {
  EndSensitivity,
  GoogleGenAI,
  Modality,
  StartSensitivity,
  type FunctionCall,
  type FunctionDeclaration,
  type FunctionResponse,
  type LiveServerMessage,
  type Session,
} from '@google/genai';
import { urduArgs, UrduStream, wantsHindi } from '../../shared/urdu-script';

export type LiveState = 'connecting' | 'live' | 'reconnecting' | 'closed' | 'error';

export interface LiveCallbacks {
  onState(state: LiveState, detail?: string): void;
  onAudio(b64: string): void;
  onInterrupted(): void;
  onInputText(text: string): void;
  onOutputText(text: string): void;
  onTurnComplete(): void;
  /** A tool that was run before the sentence was finished. */
  onEarlyTool?: (name: string, args: Record<string, unknown>, ok: boolean, ms: number) => void;
  onToolCall(calls: FunctionCall[]): void;
  onToolCancel(ids: string[]): void;
}

/** What the HUD needs from an assistant, whether it runs at Google or on this PC. */
export interface AssistantClient {
  readonly isLive: boolean;
  connect(): Promise<void>;
  sendAudio(b64: string, pcm?: Int16Array, rms?: number): void;
  endAudio(): void;
  sendImage(b64: string, mimeType?: string, fromTool?: boolean): void;
  sendText(text: string): void;
  sendToolResponses(r: FunctionResponse[]): void;
  close(): void;
}

export interface LiveOptions {
  apiKey: string;
  model: string;
  voice: string;
  systemInstruction: () => string | Promise<string>;
  declarations: FunctionDeclaration[];
}

/** Close codes that mean "your request is wrong" — retrying won't help. */
const FATAL_CODES = new Set([1007, 1008]);

/** Account/config problems: retrying can't fix these, so stop and tell the user what to do. */
export function explainFatal(text: string): string | null {
  if (/credit|prepay|billing/i.test(text)) return 'Your Gemini API credits are used up. Top up in AI Studio (aistudio.google.com → Billing), then press Save & Reconnect in Settings (gear icon).';
  if (/quota|RESOURCE_EXHAUSTED|rate limit/i.test(text)) return 'Gemini quota exceeded. Wait a minute or raise your limits in AI Studio.';
  if (/API key not valid|API_KEY_INVALID|PERMISSION_DENIED|unauthori[sz]ed|invalid authentication/i.test(text)) return 'The Gemini API key was rejected. Open Settings (gear icon) and paste a valid key.';
  if (/not found for API version|is not supported for|models\/.+ is not found/i.test(text)) return 'The configured Gemini model is not available to this key. Pick another Live model in Settings (gear icon).';
  return null;
}

/**
 * Gemini Live session with automatic, seamless reconnection:
 * session-resumption handles + context-window compression keep one logical
 * conversation alive across the server's ~10 min connection limit and goAway notices.
 */
export class LiveClient implements AssistantClient {
  private ai: GoogleGenAI;
  private session?: Session;
  private resumeHandle?: string;
  private ready = false;
  private closing = false;
  private retries = 0;

  constructor(private opts: LiveOptions, private cb: LiveCallbacks) {
    this.ai = new GoogleGenAI({ apiKey: opts.apiKey });
  }

  get isLive() {
    return this.ready;
  }

  async connect() {
    this.closing = false;
    this.ready = false;
    this.cb.onState(this.resumeHandle ? 'reconnecting' : 'connecting');
    const { model, voice, declarations, systemInstruction } = this.opts;
    try {
      this.session = await this.ai.live.connect({
        model,
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
          systemInstruction: await systemInstruction(),
          tools: [{ functionDeclarations: declarations }, { googleSearch: {} }],
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          contextWindowCompression: { slidingWindow: {} },
          sessionResumption: { handle: this.resumeHandle },
          realtimeInputConfig: {
            automaticActivityDetection: {
              startOfSpeechSensitivity: StartSensitivity.START_SENSITIVITY_HIGH,
              endOfSpeechSensitivity: EndSensitivity.END_SENSITIVITY_HIGH,
              prefixPaddingMs: 120,
              silenceDurationMs: 450,
            },
          },
        },
        callbacks: {
          onmessage: (m) => this.onMessage(m),
          onerror: (e) => this.cb.onState('error', (e as ErrorEvent).message || 'Connection error'),
          onclose: (e) => this.onClose(e),
        },
      });
    } catch (e: any) {
      const msg = e?.message ?? String(e);
      const fatal = explainFatal(msg);
      this.cb.onState('error', fatal ?? msg);
      if (!fatal) this.scheduleReconnect();
    }
  }

  // Gemini often writes spoken Urdu in Hindi letters; the sound is right, only the spelling is not.
  private heard = new UrduStream();
  private said = new UrduStream();
  private asked = '';
  private endHeard() {
    const rest = this.heard.flush();
    if (rest) this.cb.onInputText(rest);
  }
  private endSaid() {
    const rest = this.said.flush();
    if (rest) this.cb.onOutputText(rest);
  }

  private onMessage(m: LiveServerMessage) {
    if (m.setupComplete) {
      this.ready = true;
      this.retries = 0;
      this.cb.onState('live');
    }
    const sc = m.serverContent;
    if (sc) {
      if (sc.interrupted) this.said.flush(), this.cb.onInterrupted();
      for (const p of sc.modelTurn?.parts ?? []) {
        if (p.inlineData?.data && p.inlineData.mimeType?.startsWith('audio/')) this.cb.onAudio(p.inlineData.data);
      }
      if (sc.inputTranscription?.text) {
        this.asked += sc.inputTranscription.text;
        const t = this.heard.push(sc.inputTranscription.text);
        if (t) this.cb.onInputText(t);
      }
      if (sc.outputTranscription?.text) {
        this.endHeard();
        const t = wantsHindi(this.asked) ? sc.outputTranscription.text : this.said.push(sc.outputTranscription.text);
        if (t) this.cb.onOutputText(t);
      }
      if (sc.turnComplete) {
        this.endHeard();
        this.endSaid();
        this.asked = '';
        this.cb.onTurnComplete();
      }
    }
    if (m.toolCall?.functionCalls?.length) {
      this.endHeard();
      this.cb.onToolCall(wantsHindi(this.asked) ? m.toolCall.functionCalls : m.toolCall.functionCalls.map((c) => ({ ...c, args: urduArgs(c.args) })));
    }
    if (m.toolCallCancellation?.ids?.length) this.cb.onToolCancel(m.toolCallCancellation.ids);
    const r = m.sessionResumptionUpdate;
    if (r?.resumable && r.newHandle) this.resumeHandle = r.newHandle;
    if (m.goAway) {
      // Server is about to drop us — hop to a fresh connection now, carrying the handle.
      this.ready = false;
      this.session?.close();
    }
  }

  private onClose(e: CloseEvent) {
    this.ready = false;
    this.session = undefined;
    if (this.closing) return this.cb.onState('closed');
    const fatal = explainFatal(e.reason ?? '');
    if (FATAL_CODES.has(e.code) || fatal) {
      this.resumeHandle = undefined;
      return this.cb.onState('error', fatal ?? (e.reason || `Session rejected (code ${e.code})`));
    }
    this.scheduleReconnect(e.reason);
  }

  private scheduleReconnect(reason?: string) {
    if (this.closing) return;
    const delay = Math.min(8000, 250 * 2 ** this.retries++);
    this.cb.onState('reconnecting', reason);
    setTimeout(() => !this.closing && !this.session && this.connect(), delay);
  }

  sendAudio(b64: string) {
    if (this.ready) this.session?.sendRealtimeInput({ audio: { data: b64, mimeType: 'audio/pcm;rate=16000' } });
  }

  endAudio() {
    if (this.ready) this.session?.sendRealtimeInput({ audioStreamEnd: true });
  }

  sendImage(b64: string, mimeType = 'image/jpeg') {
    if (this.ready) this.session?.sendRealtimeInput({ video: { data: b64, mimeType } });
  }

  sendText(text: string) {
    if (this.ready) this.session?.sendRealtimeInput({ text });
  }

  sendToolResponses(functionResponses: FunctionResponse[]) {
    if (this.session && functionResponses.length) this.session.sendToolResponse({ functionResponses });
  }

  close() {
    this.closing = true;
    this.ready = false;
    this.session?.close();
  }
}
