/**
 * Offline text recognition with the OCR engine built into Windows 10/11. Finds any text that is
 * visible on screen (web pages, games, custom-drawn apps) with exact boxes, without an AI model.
 */
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { captureScreen } from '../vision';
import { uia } from './uia';

export interface OcrWord { line: number; text: string; x: number; y: number; w: number; h: number }

const SETUP = String.raw`
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
$script:AsTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation` + '`1' + String.raw`' })[0]
function Wait-Op($op, $type) { $t = $script:AsTask.MakeGenericMethod($type).Invoke($null, @($op)); $null = $t.Wait(15000); $t.Result }
$script:Ocr = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if ($null -eq $script:Ocr) { throw 'No Windows OCR language is installed' }
function Read-ScreenText($file) {
  $f = Wait-Op ([Windows.Storage.StorageFile]::GetFileFromPathAsync($file)) ([Windows.Storage.StorageFile])
  $s = Wait-Op ($f.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  try {
    $d = Wait-Op ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($s)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $b = Wait-Op ($d.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $r = Wait-Op ($script:Ocr.RecognizeAsync($b)) ([Windows.Media.Ocr.OcrResult])
  } finally { $s.Dispose() }
  $out = New-Object System.Collections.Generic.List[string]
  $n = 0
  foreach ($l in $r.Lines) { foreach ($w in $l.Words) { $q = $w.BoundingRect; $out.Add(('{0}|{1}|{2}|{3}|{4}|{5}' -f $n, [int]$q.X, [int]$q.Y, [int]$q.Width, [int]$q.Height, $w.Text)) }; $n++ }
  ConvertTo-Json -InputObject @($out.ToArray()) -Compress
}
'true'`;

let loadedIn = -1; // helper generation that has the functions above

/** Every word on the primary screen, in physical pixels. */
export async function readScreen(): Promise<OcrWord[]> {
  if (process.platform !== 'win32') return [];
  if (loadedIn !== uia.generation) {
    await uia.call(SETUP, 40000);
    loadedIn = uia.generation;
  }
  const shot = await captureScreen(4096);
  // Small laptop screens have tiny text: enlarging it makes recognition far more reliable.
  const zoom = shot.width < 1700 ? 1.6 : 1;
  const img = zoom === 1 ? shot.image : shot.image.resize({ width: Math.round(shot.width * zoom), quality: 'good' });
  const file = path.join(app.getPath('temp'), `jarvis-ocr-${process.pid}.png`);
  await fs.promises.writeFile(file, img.toPNG());
  try {
    const rows = await uia.call<string[]>(`Read-ScreenText '${file.replace(/'/g, "''")}'`, 20000);
    const k = 1 / (zoom * shot.scale);
    return (rows ?? []).map((r) => {
      const [line, x, y, w, h, ...text] = r.split('|');
      return { line: +line, text: text.join('|'), x: shot.origin.x + +x * k, y: shot.origin.y + +y * k, w: +w * k, h: +h * k };
    });
  } finally {
    fs.promises.unlink(file).catch(() => {});
  }
}

export function ocrLines(words: OcrWord[]): { text: string; words: OcrWord[] }[] {
  const lines = new Map<number, OcrWord[]>();
  for (const w of words) lines.set(w.line, [...(lines.get(w.line) ?? []), w]);
  return [...lines.values()].map((ws) => ({ text: ws.map((w) => w.text).join(' '), words: ws }));
}