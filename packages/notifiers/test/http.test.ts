import { describe, expect, it } from 'vitest';
import { defaultHttpClient, REQUEST_TIMEOUT_MS } from '../src/http.js';

describe('defaultHttpClient', () => {
  it('attaches an abort timeout signal to the webhook request', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return { status: 204 } as unknown as Response;
    }) as typeof fetch;

    try {
      await defaultHttpClient.post('https://discord.com/api/webhooks/0/fake', { embeds: [] });
    } finally {
      globalThis.fetch = originalFetch;
    }

    expect(calls).toHaveLength(1);
    expect(calls[0]?.init?.signal).toBeInstanceOf(AbortSignal);
    expect(calls[0]?.init?.signal?.aborted).toBe(false);
    expect(REQUEST_TIMEOUT_MS).toBeGreaterThan(0);
  });
});
