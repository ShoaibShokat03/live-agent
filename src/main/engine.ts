/**
 * The speech engine (sherpa-onnx). It and the memory search each bring their own onnxruntime.dll, and
 * Windows keeps only the first one loaded: the memory search's newer copy works for both, the
 * other way round memory search fails. So that one always goes first.
 */
export async function sherpa(): Promise<any> {
  await import('onnxruntime-node').catch(() => {});
  return (await import('sherpa-onnx-node')).default;
}