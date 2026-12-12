function requestKey() {
  return typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export async function idempotentPost(path: string, body: unknown, canRetry: () => boolean = () => true, method: 'POST' | 'PATCH' = 'POST') {
  const key = requestKey();
  const init: RequestInit = {
    method,
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify(body),
  };
  try {
    return await fetch(path, init);
  } catch (error) {
    if (!canRetry()) throw error;
    // A transport failure can happen after the server committed. One retry with
    // the same key safely retrieves the original response.
    return fetch(path, init);
  }
}
