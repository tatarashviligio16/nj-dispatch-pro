export function publicConfig(env) {
  const url = env.SUPABASE_URL?.replace(/\/$/, '');
  const publishableKey = env.SUPABASE_PUBLISHABLE_KEY;
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url || '') ||
      !publishableKey?.startsWith('sb_publishable_')) return null;
  return { url, publishableKey };
}

export function json(data, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
}

export async function authorize(request, env) {
  const token = request.headers.get('Authorization');
  if (!token?.startsWith('Bearer ')) return json({ error: 'Unauthorized' }, 401);
  const config = publicConfig(env);
  if (!config) return json({ error: 'Dispatch environment is not configured' }, 503);
  try {
    const response = await fetch(config.url + '/auth/v1/user', {
      headers: { apikey: config.publishableKey, Authorization: token },
      signal: AbortSignal.timeout(8000)
    });
    if (response.status === 401 || response.status === 403) return json({ error: 'Invalid session' }, 401);
    if (!response.ok) return json({ error: 'Authorization service unavailable' }, 503);
    const user = await response.json();
    if (!user.id || !['admin', 'dispatcher'].includes(user.app_metadata?.dispatch_role)) {
      return json({ error: 'Dispatch access required' }, 403);
    }
    return null;
  } catch {
    return json({ error: 'Authorization service unavailable' }, 503);
  }
}

export async function readJson(request, maximumBytes) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') || '')) {
    return { error: json({ error: 'Expected application/json' }, 415) };
  }
  if (!request.body) return { error: json({ error: 'Missing JSON body' }, 400) };
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maximumBytes) {
        await reader.cancel();
        return { error: json({ error: 'Request body too large' }, 413) };
      }
      text += decoder.decode(value, { stream: true });
    }
    const body = JSON.parse(text + decoder.decode());
    if (!body || Array.isArray(body) || typeof body !== 'object') throw Error('Expected JSON object');
    return { body };
  } catch {
    return { error: json({ error: 'Invalid JSON object' }, 400) };
  }
}
