export interface HttpResponse {
  status: number;
}

export interface HttpClient {
  post(
    url: string,
    body: unknown,
    headers?: Record<string, string>,
  ): Promise<HttpResponse>;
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
    });
    return { status: response.status };
  },
};
