import { type Context, Hono } from 'hono';
import { preferredType } from '../lib/accept.js';
import { errBody, t } from '../lib/respond.js';
import type { AppEnv } from '../types.js';

const HTML = 'text/html';
const MARKDOWN = 'text/markdown';
const PLAIN = 'text/plain';
const JSON_TYPE = 'application/json';

const PAGES = ['/', '/docs', '/faq', '/privacy', '/terms'];
const PAGE_MARKDOWN = [...PAGES.map(markdownPath), '/404.md'];
const API_PREFIXES = ['/send', '/keys', '/devices', '/history', '/socket', '/reviews', '/download'];

function markdownPath(pathname: string): string {
  return pathname === '/' ? '/index.md' : `${pathname}.md`;
}

function path(c: Context<AppEnv>): string {
  return new URL(c.req.url).pathname;
}

function fetchAsset(c: Context<AppEnv>, pathname: string): Promise<Response> {
  const headers = new Headers(c.req.raw.headers);
  for (const name of ['If-None-Match', 'If-Modified-Since', 'If-Range', 'Range']) {
    headers.delete(name);
  }
  return c.env.ASSETS.fetch(new Request(new URL(pathname, c.req.url), { method: c.req.method, headers }));
}

function notAcceptable(available: string[]): Response {
  const list = available.map((type) => `- ${type}\n`).join('');
  return new Response(`Not Acceptable\n\nThis URL is available as:\n${list}`, {
    status: 406,
    headers: {
      'Content-Type': `${PLAIN}; charset=utf-8`,
      'Cache-Control': 'no-store',
      Vary: 'Accept',
    },
  });
}

async function serveAsset(c: Context<AppEnv>, pathname: string, type: string): Promise<Response> {
  const upstream = await fetchAsset(c, pathname);
  if (upstream.status !== 200) return upstream;
  const res = new Response(upstream.body, upstream);
  res.headers.set('Content-Type', `${type}; charset=utf-8`);
  res.headers.append('Vary', 'Accept');
  return res;
}

export function isSitePath(pathname: string): boolean {
  return [...PAGES, ...PAGE_MARKDOWN, '/llms.txt'].includes(pathname);
}

export async function notFound(c: Context<AppEnv>): Promise<Response> {
  const json = () => c.json(errBody('not_found', t(c).api.notFound), 404);
  const isApi = API_PREFIXES.some((prefix) => `${path(c)}/`.startsWith(`${prefix}/`));
  if (isApi || !['GET', 'HEAD'].includes(c.req.method)) return json();

  const available = [MARKDOWN, HTML, JSON_TYPE];
  const chosen = preferredType(c.req.header('Accept'), available);
  if (!chosen) return notAcceptable(available);

  if (chosen === JSON_TYPE) {
    c.header('Vary', 'Accept');
    return json();
  }

  const upstream = await serveAsset(c, chosen === MARKDOWN ? '/404.md' : '/404.html', chosen);
  if (upstream.status !== 200) return json();

  const res = new Response(upstream.body, { status: 404, headers: upstream.headers });
  res.headers.set('Cache-Control', 'no-store');
  res.headers.delete('ETag');
  res.headers.delete('Last-Modified');
  return res;
}

export const site = new Hono<AppEnv>();

site.on('GET', PAGES, async (c) => {
  const chosen = preferredType(c.req.header('Accept'), [HTML, MARKDOWN]);
  if (!chosen) return notAcceptable([HTML, MARKDOWN]);

  const mdPath = markdownPath(path(c));
  if (chosen === MARKDOWN) return serveAsset(c, mdPath, MARKDOWN);

  const upstream = await c.env.ASSETS.fetch(c.req.raw);
  const res = new Response(upstream.body, upstream);
  res.headers.append('Vary', 'Accept');
  if (res.headers.get('Content-Type')?.includes(HTML)) {
    res.headers.append('Link', `<${mdPath}>; rel="alternate"; type="text/markdown"`);
  }
  return res;
});

site.on('GET', PAGE_MARKDOWN, (c) => serveAsset(c, path(c), MARKDOWN));

site.get('/llms.txt', async (c) => {
  const chosen = preferredType(c.req.header('Accept'), [PLAIN, MARKDOWN]);
  return chosen ? serveAsset(c, '/llms.txt', chosen) : notAcceptable([PLAIN, MARKDOWN]);
});
