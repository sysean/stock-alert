export interface HttpResponse {
  status: number;
  /** Parsed JSON response body, when the response had one. */
  body?: unknown;
}

export interface HttpClient {
  post(
    url: string,
    body: unknown,
    headers?: Record<string, string>,
  ): Promise<HttpResponse>;
}

export const REQUEST_TIMEOUT_MS = 10_000;

async function readJson(response: Response): Promise<{ body?: unknown }> {
  try {
    const text = await response.text();
    return text === '' ? {} : { body: JSON.parse(text) as unknown };
  } catch {
    return {};
  }
}

export const defaultHttpClient: HttpClient = {
  async post(url, body, headers): Promise<HttpResponse> {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...headers,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    return { status: response.status, ...(await readJson(response)) };
  },
};
