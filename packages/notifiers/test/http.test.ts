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

  it('returns the parsed JSON body when there is one, and none otherwise', async () => {
    const originalFetch = globalThis.fetch;
    const bodies = ['{"code":0,"msg":"success"}', '', 'not json'];
    globalThis.fetch = (async () => new Response(bodies.shift() || null, { status: 200 })) as typeof fetch;
    try {
      expect(await defaultHttpClient.post('https://example.test/hook', {})).toEqual({
        status: 200,
        body: { code: 0, msg: 'success' },
      });
      expect(await defaultHttpClient.post('https://example.test/hook', {})).toEqual({ status: 200 });
      expect(await defaultHttpClient.post('https://example.test/hook', {})).toEqual({ status: 200 });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
