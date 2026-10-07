export interface HttpResponse {
  status: number;
  arrayBuffer(): Promise<ArrayBuffer | Uint8Array>;
  json?(): Promise<unknown>;
}

export interface HttpClient {
  get(url: string, headers?: Record<string, string>): Promise<HttpResponse>;
  post?(
    url: string,
    body: unknown,
    headers?: Record<string, string>,
  ): Promise<HttpResponse>;
}

export const defaultHttpClient: HttpClient = {
  async get(url, headers): Promise<HttpResponse> {
    const response = await fetch(url, { headers });
    return {
      status: response.status,
      arrayBuffer: () => response.arrayBuffer(),
      json: () => response.json(),
    };
  },

  async post(url, body, headers): Promise<HttpResponse> {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...headers,
      },
      body: JSON.stringify(body),
    });
    return {
      status: response.status,
      arrayBuffer: () => response.arrayBuffer(),
      json: () => response.json(),
    };
  },
};
