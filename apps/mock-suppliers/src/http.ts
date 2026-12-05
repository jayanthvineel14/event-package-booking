import type { IncomingMessage, ServerResponse } from 'node:http';

export interface MockRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  params: Record<string, string>;
  headers: IncomingMessage['headers'];
  body: unknown;
}

export interface MockResponse {
  status: number;
  body: unknown;
}

export type Handler = (request: MockRequest) => MockResponse | Promise<MockResponse>;

interface Route {
  method: string;
  pattern: RegExp;
  keys: string[];
  handler: Handler;
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export const json = (status: number, body: unknown): MockResponse => ({ status, body });

export function errorBody(code: string, message: string, extra: Record<string, unknown> = {}) {
  return { error: { code, message, ...extra } };
}

/** A deliberately small router: `/airline/holds/:token/confirm` style patterns, JSON only. */
export class Router {
  private readonly routes: Route[] = [];

  on(method: string, path: string, handler: Handler): this {
    const keys: string[] = [];
    const pattern = new RegExp(
      `^${path.replace(/:([a-zA-Z]+)/g, (_, key: string) => {
        keys.push(key);
        return '([^/]+)';
      })}$`,
    );
    this.routes.push({ method, pattern, keys, handler });
    return this;
  }

  async handle(incoming: IncomingMessage, outgoing: ServerResponse): Promise<void> {
    const url = new URL(incoming.url ?? '/', 'http://localhost');
    let response: MockResponse;
    try {
      const route = this.routes.find(
        (candidate) => candidate.method === incoming.method && candidate.pattern.test(url.pathname),
      );
      if (!route) {
        throw new HttpError(404, 'NOT_FOUND', `No route for ${incoming.method} ${url.pathname}`);
      }
      const match = route.pattern.exec(url.pathname) ?? [];
      const params = Object.fromEntries(
        route.keys.map((key, index) => [key, decodeURIComponent(match[index + 1] ?? '')]),
      );
      response = await route.handler({
        method: incoming.method ?? 'GET',
        path: url.pathname,
        query: url.searchParams,
        params,
        headers: incoming.headers,
        body: await readJson(incoming),
      });
    } catch (error) {
      response =
        error instanceof HttpError
          ? json(error.status, errorBody(error.code, error.message, error.extra))
          : json(500, errorBody('INTERNAL_ERROR', (error as Error).message));
    }
    const payload = JSON.stringify(response.body ?? null);
    outgoing.writeHead(response.status, {
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(payload),
    });
    outgoing.end(payload);
  }
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > 64 * 1024) {
      throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Request body too large');
    }
    chunks.push(buffer);
  }
  if (chunks.length === 0) {
    return undefined;
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new HttpError(400, 'INVALID_JSON', 'Request body is not valid JSON');
  }
}

export function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function requireHeader(request: MockRequest, name: string): string {
  const value = request.headers[name];
  if (typeof value !== 'string' || value.length === 0) {
    throw new HttpError(400, 'MISSING_HEADER', `${name} header is required`);
  }
  return value;
}
