/**
 * Devices, connections & signals, plus power control.
 * device_status: Wi-Fi (signal, nearby networks), adapters, internet latency, Bluetooth, USB,
 * audio, battery, displays, drives. A background watcher reports plug/unplug and power changes.
 */
import { app, powerMonitor, screen } from 'electron';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import { obj, type ToolContext, type ToolDef } from './registry';

const ps = (script: string, timeout = 20000) =>
  new Promise<string>((resolve, reject) =>
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout, maxBuffer: 8 << 20 }, (e, out) =>
      e ? reject(e) : resolve(out),
    ),
  );
const run = (cmd: string, args: string[]) =>
  new Promise<string>((resolve) => execFile(cmd, args, { windowsHide: true, timeout: 15000 }, (_e, out) => resolve(out ?? '')));

/** netsh output "  Name    : value" → { name: value } (repeated keys get numbered). */
function netshBlocks(text: string): Record<string, string>[] {
  const blocks: Record<string, string>[] = [];
  let cur: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([^:]+?)\s+:\s(.*)$/);
    if (!m) {
      if (!line.trim() && Object.keys(cur).length) {
        blocks.push(cur);
        cur = {};
      }
      continue;
    }
    cur[m[1].trim()] = m[2].trim();
  }
  if (Object.keys(cur).length) blocks.push(cur);
  return blocks;
}

async function wifi() {
  const iface = netshBlocks(await run('netsh', ['wlan', 'show', 'interfaces'])).find((b) => b['State'] || b['SSID']);
  const nets = await run('netsh', ['wlan', 'show', 'networks', 'mode=bssid']);
  const nearby: { ssid: string; signal: string; auth: string }[] = [];
  let ssid = '';
  for (const line of nets.split(/\r?\n/)) {
    const s = line.match(/^SSID \d+ : (.*)$/);
    if (s) ssid = s[1].trim() || '(hidden)';
    const sig = line.match(/^\s+Signal\s+:\s(\d+%)/);
    if (sig && ssid && !nearby.some((n) => n.ssid === ssid)) nearby.push({ ssid, signal: sig[1], auth: '' });
    const au = line.match(/^\s+Authentication\s+:\s(.*)$/);
    if (au && nearby.at(-1)?.ssid === ssid) nearby.at(-1)!.auth = au[1].trim();
  }
  return iface
    ? {
        state: iface['State'],
        connectedTo: iface['SSID'],
        signal: iface['Signal'],
        band: iface['Band'] ?? iface['Radio type'],
        channel: iface['Channel'],
        receiveMbps: iface['Receive rate (Mbps)'],
        transmitMbps: iface['Transmit rate (Mbps)'],
        security: iface['Authentication'],
        nearby: nearby.sort((a, b) => parseInt(b.signal) - parseInt(a.signal)).slice(0, 12),
      }
    : { state: 'no Wi-Fi adapter or Wi-Fi off', nearby };
}

async function internet() {
  const t0 = Date.now();
  try {
    const r = await fetch('https://www.google.com/generate_204', { method: 'HEAD', signal: AbortSignal.timeout(6000) });
    return { online: r.ok || r.status === 204, latencyMs: Date.now() - t0 };
  } catch {
    return { online: false };
  }
}

async function pnp() {
  const out = await ps(
    `$d = Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Where-Object { $_.FriendlyName -and ($_.Class -in 'Bluetooth','AudioEndpoint','Camera','Image','Keyboard','Mouse','Monitor','Net','Printer','DiskDrive','USB','HIDClass','WPD','Media' -or $_.InstanceId -like 'USB*' -or $_.InstanceId -like 'BTH*') } | Select-Object FriendlyName,Class,Status,InstanceId; ` +
      `$a = Get-NetAdapter -ErrorAction SilentlyContinue | Select-Object Name,InterfaceDescription,Status,LinkSpeed,MacAddress; ` +
      `$b = Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue | Select-Object EstimatedChargeRemaining,BatteryStatus,EstimatedRunTime; ` +
      `@{ devices = @($d); adapters = @($a); battery = @($b) } | ConvertTo-Json -Depth 3 -Compress`,
    30000,
  );
  return JSON.parse(out || '{}');
}

function drives() {
  const out: { drive: string; freeGB: number; totalGB: number }[] = [];
  for (let c = 67; c <= 90; c++) {
    const root = `${String.fromCharCode(c)}:\\`;
    try {
      const s = fs.statfsSync(root);
      if (s.blocks > 0) out.push({ drive: root, freeGB: +((s.bavail * s.bsize) / 1073741824).toFixed(1), totalGB: +((s.blocks * s.bsize) / 1073741824).toFixed(1) });
    } catch {}
  }
  return out;
}

// ---------------- macOS ----------------
async function profiler(types: string[]): Promise<any> {
  const out = await run('system_profiler', ['-json', '-detailLevel', 'mini', ...types]);
  try {
    return JSON.parse(out || '{}');
  } catch {
    return {};
  }
}

/** Flatten system_profiler's nested "_items" trees into device names. */
function names(items: any[] | undefined, depth = 0): string[] {
  if (!Array.isArray(items) || depth > 5) return [];
  return items.flatMap((i) => [...(i?._name && !/^(USB\d|Bus|Root|hub)/i.test(i._name) ? [i._name] : []), ...names(i?._items, depth + 1)]);
}

async function macDeviceStatus(category: string) {
  const want = (c: string) => category === 'all' || category === c;
  const types = [
    ...(want('wifi') || want('network') ? ['SPAirPortDataType'] : []),
    ...(want('bluetooth') ? ['SPBluetoothDataType'] : []),
    ...(want('usb') ? ['SPUSBDataType', 'SPUSBHostDataType'] : []),
    ...(want('audio') ? ['SPAudioDataType'] : []),
    ...(category === 'all' ? ['SPCameraDataType'] : []),
  ];
  const [p, net, batt]: [any, Awaited<ReturnType<typeof internet>> | null, string] = await Promise.all([
    types.length ? profiler(types) : Promise.resolve({}),
    want('network') ? internet() : null,
    want('battery') ? run('pmset', ['-g', 'batt']) : '',
  ]);
  const out: Record<string, unknown> = {};
  if (p.SPAirPortDataType) {
    const iface = p.SPAirPortDataType?.[0]?.spairport_airport_interfaces?.[0] ?? {};
    const cur = iface.spairport_current_network_information ?? {};
    const others = iface.spairport_airport_other_local_wireless_networks ?? [];
    const rssi = String(cur.spairport_signal_noise ?? '').match(/-?\d+/)?.[0];
    out.wifi = {
      state: iface.spairport_status_information ?? (cur._name ? 'connected' : 'not connected'),
      connectedTo: cur._name,
      signal: rssi ? `${rssi} dBm (${Math.max(0, Math.min(100, 2 * (Number(rssi) + 100)))}%)` : undefined,
      channel: cur.spairport_network_channel,
      transmitMbps: cur.spairport_network_rate,
      security: cur.spairport_security_mode,
      nearby: others.slice(0, 12).map((n: any) => ({ ssid: n._name, signal: n.spairport_signal_noise, security: n.spairport_security_mode })),
    };
  }
  if (net) out.internet = net;
  if (p.SPBluetoothDataType) {
    const bt = p.SPBluetoothDataType?.[0] ?? {};
    const list = (k: string) => (bt[k] ?? []).map((d: any) => Object.keys(d)[0]);
    out.bluetooth = { state: bt.controller_properties?.controller_state, connected: list('device_connected'), paired: list('device_not_connected') };
  }
  if (p.SPUSBDataType || p.SPUSBHostDataType) out.usb = [...new Set([...names(p.SPUSBDataType), ...names(p.SPUSBHostDataType)])];
  if (p.SPAudioDataType) out.audio = names(p.SPAudioDataType);
  if (p.SPCameraDataType) out.cameras = names(p.SPCameraDataType);
  if (want('battery')) {
    const m = String(batt).match(/(\d+)%;\s*([^;]+);\s*([^\n]*)/);
    out.battery = m ? { percent: Number(m[1]), status: m[2].trim(), remaining: m[3].replace(/present: true/, '').trim(), onBattery: powerMonitor.isOnBatteryPower() } : 'no battery (desktop Mac)';
  }
  if (want('displays')) out.displays = screen.getAllDisplays().map((d) => ({ size: `${d.size.width}x${d.size.height}`, scale: d.scaleFactor, refreshHz: d.displayFrequency, primary: d.id === screen.getPrimaryDisplay().id }));
  if (want('storage')) {
    const vols = ['/', ...(fs.existsSync('/Volumes') ? fs.readdirSync('/Volumes').map((v) => `/Volumes/${v}`) : [])];
    out.drives = vols.flatMap((v) => {
      try {
        const s = fs.statfsSync(v);
        return [{ drive: v, freeGB: +((s.bavail * s.bsize) / 1073741824).toFixed(1), totalGB: +((s.blocks * s.bsize) / 1073741824).toFixed(1) }];
      } catch {
        return [];
      }
    });
  }
  return out;
}

let pendingPower: NodeJS.Timeout | null = null;
async function macPower(action: string, delay: number) {
  const osaRun = (s: string) => run('osascript', ['-e', s]);
  switch (action) {
    case 'lock': await run('pmset', ['displaysleepnow']); return { action, note: 'Display slept; macOS locks if a password is required after sleep.' };
    case 'sleep': await run('pmset', ['sleepnow']); return { action };
    case 'hibernate': await run('pmset', ['sleepnow']); return { action: 'sleep', note: 'macOS manages hibernation itself; the Mac is sleeping.' };
    case 'sign_out': await osaRun('tell application "System Events" to log out'); return { action };
    case 'cancel':
      if (pendingPower) clearTimeout(pendingPower);
      pendingPower = null;
      return { cancelled: true };
    case 'restart':
    case 'shutdown': {
      const verb = action === 'restart' ? 'restart' : 'shut down';
      if (pendingPower) clearTimeout(pendingPower);
      pendingPower = setTimeout(() => osaRun(`tell application "System Events" to ${verb}`), delay * 1000);
      return { action, inSeconds: delay, cancel: 'say "cancel shutdown"' };
    }
  }
  throw new Error(`Unknown action ${action}`);
}

function startMacDeviceWatch(ctx: ToolContext) {
  const notify = (text: string) => ctx.emit('event', { type: 'device', text });
  powerMonitor.on('on-ac', () => notify('Charger connected — running on AC power'));
  powerMonitor.on('on-battery', () => notify('Charger disconnected — running on battery'));
  // ioreg lists the USB tree in milliseconds; diff it to announce plug/unplug.
  let prev: Set<string> | null = null;
  const poll = async () => {
    const out = await run('ioreg', ['-p', 'IOUSB', '-w0']);
    const now = new Set([...out.matchAll(/\+-o ([^@<]+?)@/g)].map((m) => m[1].trim()).filter((n) => !/Root Hub|XHCI|EHCI|Hub$/i.test(n)));
    if (prev) {
      const added = [...now].filter((n) => !prev!.has(n));
      const removed = [...prev].filter((n) => !now.has(n));
      if (added.length) notify(`Device connected: ${added.slice(0, 3).join(', ')}`);
      if (removed.length) notify(`Device disconnected: ${removed.slice(0, 3).join(', ')}`);
    }
    prev = now;
  };
  poll();
  setInterval(poll, 4000);
}

const BATTERY_STATUS: Record<number, string> = { 1: 'discharging', 2: 'on AC power', 3: 'fully charged', 4: 'low', 5: 'critical', 6: 'charging', 7: 'charging (high)', 8: 'charging (low)', 9: 'charging (critical)' };

export const deviceTools: ToolDef[] = [
  {
    name: 'device_status',
    description:
      'Connections, devices and signals: Wi-Fi (connected network, signal strength, speed, nearby networks), network adapters, internet latency, ' +
      'Bluetooth devices, USB devices, cameras, audio devices, keyboards/mice, printers, battery, displays, drives.',
    parameters: obj({
      category: { type: 'string', enum: ['all', 'wifi', 'network', 'bluetooth', 'usb', 'audio', 'battery', 'displays', 'storage'], default: 'all' },
    }),
    timeoutMs: 45000,
    async run({ category }) {
      if (process.platform === 'darwin') return macDeviceStatus(category);
      const want = (c: string) => category === 'all' || category === c;
      const out: Record<string, unknown> = {};
      const [wf, net, dev] = await Promise.all([
        want('wifi') || want('network') ? wifi() : null,
        want('network') ? internet() : null,
        ['all', 'bluetooth', 'usb', 'audio', 'battery', 'network'].includes(category) ? pnp().catch(() => ({})) : null,
      ]);
      if (wf) out.wifi = wf;
      if (net) out.internet = net;
      const devices: any[] = dev?.devices ?? [];
      const ok = (d: any) => (d.Status === 'OK' ? '' : ` (${d.Status})`);
      if (want('network') && dev) out.adapters = (dev.adapters ?? []).map((a: any) => ({ name: a.Name, device: a.InterfaceDescription, status: a.Status, speed: a.LinkSpeed }));
      if (want('bluetooth') && dev) out.bluetooth = devices.filter((d) => d.Class === 'Bluetooth' || /^BTH/.test(d.InstanceId)).map((d) => d.FriendlyName + ok(d));
      if (want('usb') && dev)
        out.usb = [...new Set(devices.filter((d) => /^USB/.test(d.InstanceId) && !/hub|root|host controller|composite/i.test(d.FriendlyName)).map((d) => `${d.FriendlyName} [${d.Class}]${ok(d)}`))];
      if (want('audio') && dev) out.audio = devices.filter((d) => d.Class === 'AudioEndpoint').map((d) => d.FriendlyName + ok(d));
      if (category === 'all' && dev) {
        out.cameras = devices.filter((d) => /Camera|Image/.test(d.Class)).map((d) => d.FriendlyName);
        out.inputDevices = [...new Set(devices.filter((d) => /Keyboard|Mouse/.test(d.Class)).map((d) => d.FriendlyName))];
        out.printers = devices.filter((d) => d.Class === 'Printer').map((d) => d.FriendlyName);
      }
      if (want('battery') && dev) {
        const b = dev.battery?.[0];
        out.battery = b
          ? { percent: b.EstimatedChargeRemaining, status: BATTERY_STATUS[b.BatteryStatus] ?? b.BatteryStatus, minutesLeft: b.EstimatedRunTime < 71582788 ? b.EstimatedRunTime : undefined, onBattery: powerMonitor.isOnBatteryPower() }
          : 'no battery (desktop PC)';
      }
      if (want('displays')) out.displays = screen.getAllDisplays().map((d) => ({ size: `${d.size.width}x${d.size.height}`, scale: d.scaleFactor, refreshHz: d.displayFrequency, primary: d.id === screen.getPrimaryDisplay().id }));
      if (want('storage')) out.drives = drives();
      return out;
    },
  },
  {
    name: 'switch_device',
    description: 'Turn Wi-Fi or Bluetooth on or off, or set the screen brightness (value 0-100, or up / down).',
    parameters: obj({ device: { type: 'string', enum: ['wifi', 'bluetooth', 'brightness'] }, value: { type: 'string', description: 'on, off, up, down or 0-100' } }, ['device', 'value']),
    timeoutMs: 30000,
    async run({ device, value }) {
      if (process.platform !== 'win32') throw new Error('This works on Windows only');
      const v = String(value).toLowerCase().trim();
      if (device === 'brightness') {
        const step = /up|more|on/.test(v) ? 20 : /down|less|off/.test(v) ? -20 : null;
        const to = step === null ? parseInt(v, 10) : null;
        if (step === null && Number.isNaN(to)) throw new Error('Say up, down, or a number from 0 to 100');
        const out = await ps(`$ErrorActionPreference='Stop'; $now=(Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorBrightness | Select-Object -First 1).CurrentBrightness
$to=[math]::Max(5,[math]::Min(100,${step === null ? to : `$now+(${step})`}))
$m=Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorBrightnessMethods | Select-Object -First 1
Invoke-CimMethod -InputObject $m -MethodName WmiSetBrightness -Arguments @{Timeout=[uint32]1;Brightness=[byte]$to} | Out-Null; $to`).catch(() => { throw new Error('This screen does not let Windows change its brightness'); });
        return { device, brightness: Number(out.trim()) };
      }
      const on = /^(on|enable|true|yes)/.test(v);
      if (!on && !/^(off|disable|false|no)/.test(v)) throw new Error('Say on or off');
      // The same switch as in Windows' quick settings: needs no administrator rights.
      const out = await ps(`$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Runtime.WindowsRuntime
$as=([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
function Wait-Op($op,$type){ $t=$as.MakeGenericMethod($type).Invoke($null,@($op)); $t.Wait(-1) | Out-Null; $t.Result }
[Windows.Devices.Radios.Radio,Windows.System.Devices,ContentType=WindowsRuntime] | Out-Null
[Windows.Devices.Radios.RadioAccessStatus,Windows.System.Devices,ContentType=WindowsRuntime] | Out-Null
Wait-Op ([Windows.Devices.Radios.Radio]::RequestAccessAsync()) ([Windows.Devices.Radios.RadioAccessStatus]) | Out-Null
$r=Wait-Op ([Windows.Devices.Radios.Radio]::GetRadiosAsync()) ([System.Collections.Generic.IReadOnlyList[Windows.Devices.Radios.Radio]]) | Where-Object { $_.Kind -eq '${device === 'wifi' ? 'WiFi' : 'Bluetooth'}' } | Select-Object -First 1
if(-not $r){ 'missing' } else { $a=Wait-Op ($r.SetStateAsync('${on ? 'On' : 'Off'}')) ([Windows.Devices.Radios.RadioAccessStatus]); "$a $($r.State)" }`);
      const name = device === 'wifi' ? 'Wi-Fi' : 'Bluetooth';
      if (/missing/.test(out)) throw new Error(`This PC has no ${name}`);
      if (!/Allowed/.test(out)) throw new Error(`Windows did not allow JARVIS to switch ${name}`);
      return { device: name, state: on ? 'on' : 'off' };
    },
  },
  {
    name: 'system_power',
    description:
      'Power control of the PC: lock, sleep, hibernate, restart, shutdown, sign_out, or cancel a scheduled restart/shutdown. ' +
      'delay_seconds schedules restart/shutdown so the user can cancel.',
    parameters: obj(
      {
        action: { type: 'string', enum: ['lock', 'sleep', 'hibernate', 'restart', 'shutdown', 'sign_out', 'cancel'] },
        delay_seconds: { type: 'integer', minimum: 0, maximum: 86400, default: 30 },
      },
      ['action'],
    ),
    confirm: true,
    async run({ action, delay_seconds }) {
      if (process.platform === 'darwin') return macPower(action, delay_seconds);
      const t = String(delay_seconds);
      const cmds: Record<string, [string, string[]]> = {
        lock: ['rundll32.exe', ['user32.dll,LockWorkStation']],
        sleep: ['rundll32.exe', ['powrprof.dll,SetSuspendState', '0,1,0']],
        hibernate: ['shutdown.exe', ['/h']],
        restart: ['shutdown.exe', ['/r', '/t', t]],
        shutdown: ['shutdown.exe', ['/s', '/t', t]],
        sign_out: ['shutdown.exe', ['/l']],
        cancel: ['shutdown.exe', ['/a']],
      };
      const [cmd, args] = cmds[action];
      await run(cmd, args);
      return { action, ...(action === 'restart' || action === 'shutdown' ? { inSeconds: delay_seconds, cancel: 'say "cancel shutdown"' } : {}) };
    },
  },
];

// ---------------- Live watcher: device plug/unplug + power source ----------------
let watcher: ChildProcess | null = null;

export function startDeviceWatch(ctx: ToolContext) {
  if (process.platform === 'darwin') return startMacDeviceWatch(ctx);
  if (process.platform !== 'win32' || watcher) return;
  const notify = (text: string) => ctx.emit('event', { type: 'device', text });
  powerMonitor.on('on-ac', () => notify('Charger connected — running on AC power'));
  powerMonitor.on('on-battery', () => notify('Charger disconnected — running on battery'));
  // Win32_DeviceChangeEvent fires on plug/unplug; diff the device list to name what changed.
  const script = `
$prev = @{}; Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Where-Object FriendlyName | ForEach-Object { $prev[$_.InstanceId] = $_.FriendlyName }
Register-WmiEvent -Class Win32_DeviceChangeEvent -SourceIdentifier dc | Out-Null
while ($true) {
  $e = Wait-Event -SourceIdentifier dc; Remove-Event -SourceIdentifier dc
  Start-Sleep -Milliseconds 1500
  Get-Event -SourceIdentifier dc -ErrorAction SilentlyContinue | Remove-Event
  $now = @{}; Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Where-Object FriendlyName | ForEach-Object { $now[$_.InstanceId] = $_.FriendlyName }
  foreach ($k in $now.Keys) { if (-not $prev.ContainsKey($k)) { [Console]::Out.WriteLine('+' + $now[$k]); [Console]::Out.Flush() } }
  foreach ($k in $prev.Keys) { if (-not $now.ContainsKey($k)) { [Console]::Out.WriteLine('-' + $prev[$k]); [Console]::Out.Flush() } }
  $prev = $now
}`;
  watcher = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true });
  let buf = '';
  let batch: string[] = [];
  let timer: NodeJS.Timeout | undefined;
  watcher.stdout?.setEncoding('utf8');
  watcher.stdout?.on('data', (d: string) => {
    buf += d;
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line || /hub|root|composite|host controller|volume|generic|enumerator/i.test(line)) continue;
      batch.push(line);
      clearTimeout(timer);
      timer = setTimeout(() => {
        const added = [...new Set(batch.filter((l) => l[0] === '+').map((l) => l.slice(1)))];
        const removed = [...new Set(batch.filter((l) => l[0] === '-').map((l) => l.slice(1)))];
        batch = [];
        if (added.length) notify(`Device connected: ${added.slice(0, 3).join(', ')}`);
        if (removed.length) notify(`Device disconnected: ${removed.slice(0, 3).join(', ')}`);
      }, 800);
    }
  });
  app.on('will-quit', () => watcher?.kill());
}
