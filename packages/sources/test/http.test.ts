import { describe, expect, it } from 'vitest';
import { defaultHttpClient, REQUEST_TIMEOUT_MS } from '../src/http.js';

describe('defaultHttpClient', () => {
  it('attaches an abort timeout signal to every request', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return {
        status: 200,
        arrayBuffer: async () => new ArrayBuffer(0),
        json: async () => ({}),
      } as unknown as Response;
    }) as typeof fetch;

    try {
      await defaultHttpClient.get('https://example.com/quotes');
      await defaultHttpClient.post?.('https://example.com/quote', { a: 1 });
    } finally {
      globalThis.fetch = originalFetch;
    }

    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.init?.signal).toBeInstanceOf(AbortSignal);
      expect(call.init?.signal?.aborted).toBe(false);
    }
    expect(REQUEST_TIMEOUT_MS).toBeGreaterThan(0);
  });
});
