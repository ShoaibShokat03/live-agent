/**
 * Connectors via the Model Context Protocol (MCP) — the standard plug-in system for AI assistants.
 * Add servers (GitHub, Gmail, Slack, Notion, databases, smart home…) to %APPDATA%\jarvis-live\mcp.json
 * (same format as Claude Desktop) and their tools appear in JARVIS as mcp_<server>_<tool>.
 */
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { JSONSchema } from '../shared/types';
import { log } from './logger';
import { register, unregisterPrefix, type ToolDef } from './tools/registry';

interface ServerConfig {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  /** Run this server's tools without asking for approval each time. */
  trusted?: boolean;
  disabled?: boolean;
}

export interface McpStatus { name: string; ok: boolean; tools: number; error?: string }

export const mcpFile = () => process.env.JARVIS_MCP_CONFIG || path.join(app.getPath('userData'), 'mcp.json');

const EXAMPLE = {
  mcpServers: {
    // Example (disabled): official filesystem server limited to a folder.
    filesystem_example: {
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem', 'D:/'],
      disabled: true,
    },
  },
};

const clients: { close: () => Promise<void> }[] = [];
let status: McpStatus[] = [];

const safe = (s: string) => s.replace(/[^a-zA-Z0-9_]/g, '_').replace(/_+/g, '_');

/** MCP tools use full JSON Schema; reduce to the subset Gemini function calling accepts. */
function toSubset(s: any, depth = 0): JSONSchema {
  if (!s || typeof s !== 'object' || depth > 6) return { type: 'string' };
  const alt = s.anyOf ?? s.oneOf;
  if (Array.isArray(alt)) {
    const first = alt.find((o: any) => o?.type !== 'null') ?? alt[0];
    return toSubset({ ...first, description: s.description ?? first?.description }, depth + 1);
  }
  let type = Array.isArray(s.type) ? s.type.find((t: string) => t !== 'null') : s.type;
  if (!type) type = s.properties ? 'object' : s.items ? 'array' : 'string';
  const out: JSONSchema = { type };
  if (s.description) out.description = String(s.description).slice(0, 400);
  if (Array.isArray(s.enum)) out.enum = s.enum.map(String);
  if (type === 'object') {
    out.properties = Object.fromEntries(Object.entries(s.properties ?? {}).map(([k, v]) => [k, toSubset(v, depth + 1)]));
    if (Array.isArray(s.required)) out.required = s.required.filter((r: string) => r in (out.properties ?? {}));
  }
  if (type === 'array') out.items = toSubset(s.items ?? { type: 'string' }, depth + 1);
  if (typeof s.minimum === 'number') out.minimum = s.minimum;
  if (typeof s.maximum === 'number') out.maximum = s.maximum;
  return out;
}

async function connectOne(name: string, cfg: ServerConfig): Promise<ToolDef[]> {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const client = new Client({ name: 'jarvis', version: '1.0.0' });
  let transport: any;
  if (cfg.url) {
    const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
    transport = new StreamableHTTPClientTransport(new URL(cfg.url), { requestInit: { headers: cfg.headers } });
  } else if (cfg.command) {
    const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
    transport = new StdioClientTransport({
      command: cfg.command,
      args: cfg.args ?? [],
      env: { ...(process.env as Record<string, string>), ...(cfg.env ?? {}) },
      cwd: cfg.cwd,
      stderr: 'ignore',
    });
  } else throw new Error('needs "command" or "url"');

  await Promise.race([client.connect(transport), new Promise((_, rej) => setTimeout(() => rej(new Error('connect timed out')), 20000))]);
  clients.push({ close: () => client.close() });
  const { tools } = await client.listTools();
  return tools.map((t: any) => {
    const readOnly = t.annotations?.readOnlyHint === true;
    return {
      name: `mcp_${safe(name)}_${safe(t.name)}`.slice(0, 64),
      description: `[${name}] ${t.description ?? t.name}`.slice(0, 1000),
      parameters: toSubset(t.inputSchema ?? { type: 'object', properties: {} }),
      confirm: !cfg.trusted && !readOnly,
      timeoutMs: 120000,
      async run(args: Record<string, unknown>) {
        const r: any = await client.callTool({ name: t.name, arguments: args });
        const parts: any[] = r.content ?? [];
        const text = parts.filter((p) => p.type === 'text').map((p) => p.text).join('\n');
        const img = parts.find((p) => p.type === 'image');
        if (r.isError) throw new Error(text || 'Connector reported an error');
        const out: Record<string, unknown> = { result: text || r.structuredContent || '(no text output)' };
        if (img) out.__image = { data: img.data, mimeType: img.mimeType };
        return out;
      },
    } as ToolDef;
  });
}

/** (Re)connect every configured server; registers their tools. Never throws. */
export async function connectMcp(): Promise<McpStatus[]> {
  await disconnectMcp();
  let cfg: { mcpServers?: Record<string, ServerConfig> } = {};
  try {
    if (!fs.existsSync(mcpFile())) fs.writeFileSync(mcpFile(), JSON.stringify(EXAMPLE, null, 2));
    cfg = JSON.parse(fs.readFileSync(mcpFile(), 'utf8'));
  } catch (e: any) {
    status = [{ name: 'mcp.json', ok: false, tools: 0, error: `Invalid JSON: ${e.message}` }];
    log('error', 'mcp', status[0].error!);
    return status;
  }
  const entries = Object.entries(cfg.mcpServers ?? {}).filter(([, c]) => !c.disabled);
  status = await Promise.all(
    entries.map(async ([name, c]) => {
      try {
        const tools = await connectOne(name, c);
        register(tools);
        return { name, ok: true, tools: tools.length };
      } catch (e: any) {
        log('error', 'mcp', `${name}: ${e.message}`);
        return { name, ok: false, tools: 0, error: e.message };
      }
    }),
  );
  return status;
}

export async function disconnectMcp() {
  unregisterPrefix('mcp_');
  await Promise.all(clients.splice(0).map((c) => c.close().catch(() => {})));
}

export const mcpStatus = () => status;
