const CHUNK_LOAD_ERROR =
  /failed to fetch dynamically imported module|error loading dynamically imported module|chunkloaderror|loading chunk \d+ failed|importing a module script failed/i;

/** True when a lazy route's JavaScript chunk could not be fetched (usually offline). */
export function isChunkLoadError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { name, message } = error as { name?: unknown; message?: unknown };
  return (
    (typeof name === 'string' && CHUNK_LOAD_ERROR.test(name)) ||
    (typeof message === 'string' && CHUNK_LOAD_ERROR.test(message))
  );
}
