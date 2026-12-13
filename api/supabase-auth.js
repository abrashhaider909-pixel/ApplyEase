import { URL } from 'node:url';

const AUTH_PATHS = new Set([
  '/auth/v1/token',
  '/auth/v1/user',
  '/auth/v1/logout'
]);

const AUTH_METHODS = {
  '/auth/v1/token': new Set(['POST']),
  '/auth/v1/user': new Set(['GET', 'PUT', 'PATCH']),
  '/auth/v1/logout': new Set(['POST'])
};

function send(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

function getPublicConfig() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.VITE_SUPABASE_URL || '';
  const key =
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    '';

  if (!url || !key) return null;
  try {
    const projectUrl = new URL(url);
    if (
      projectUrl.protocol !== 'https:' ||
      !projectUrl.hostname.endsWith('.supabase.co') ||
      projectUrl.username ||
      projectUrl.password
    ) {
      return null;
    }
    return { projectUrl, key };
  } catch {
    return null;
  }
}

export default async function handler(req, res) {
  if (!['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    res.setHeader('Allow', 'GET, HEAD, POST, PUT, PATCH, DELETE');
    return send(res, 405, { error: 'method_not_allowed' });
  }

  const config = getPublicConfig();
  if (!config) {
    return send(res, 503, { error: 'Supabase public client configuration is missing on the server.' });
  }

  const requestUrl = new URL(req.url, 'http://localhost');
  const requestedPath = requestUrl.searchParams.get('path');
  let authUrl;
  try {
    authUrl = new URL(requestedPath || '', config.projectUrl);
  } catch {
    return send(res, 400, { error: 'invalid_auth_path' });
  }
  const isAuthPath = AUTH_PATHS.has(authUrl.pathname);
  const isRestPath = authUrl.pathname.startsWith('/rest/v1/');
  if (authUrl.origin !== config.projectUrl.origin || (!isAuthPath && !isRestPath) || authUrl.hash) {
    return send(res, 400, { error: 'unsupported_auth_path' });
  }
  if (isAuthPath && !AUTH_METHODS[authUrl.pathname].has(req.method)) {
    res.setHeader('Allow', [...AUTH_METHODS[authUrl.pathname]].join(', '));
    return send(res, 405, { error: 'method_not_allowed' });
  }

  const headers = new Headers({ apikey: config.key });
  for (const headerName of [
    'accept',
    'authorization',
    'content-type',
    'content-profile',
    'if-match',
    'if-none-match',
    'prefer',
    'range',
    'range-unit',
    'x-client-info',
    'x-supabase-api-version'
  ]) {
    const value = req.headers[headerName];
    if (typeof value === 'string') headers.set(headerName, value);
  }
  if (!headers.has('accept')) headers.set('accept', 'application/json');

  const options = { method: req.method, headers, redirect: 'manual' };
  if (!['GET', 'HEAD'].includes(req.method) && req.body !== undefined) {
    options.body = JSON.stringify(req.body);
  }

  try {
    const upstream = await fetch(authUrl, options);
    const body = await upstream.text();
    res.statusCode = upstream.status;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/json; charset=utf-8');
    for (const name of [
      'content-location',
      'content-range',
      'etag',
      'preference-applied',
      'range-unit',
      'retry-after',
      'x-ratelimit-limit',
      'x-ratelimit-remaining'
    ]) {
      const value = upstream.headers.get(name);
      if (value) res.setHeader(name, value);
    }
    res.end(body);
  } catch {
    send(res, 502, { error: 'Supabase Auth could not be reached from the application server.' });
  }
}
