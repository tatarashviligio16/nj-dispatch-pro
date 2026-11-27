import { json, publicConfig } from '../_dispatch-auth.js';

export function onRequestGet({ env }) {
  const config = publicConfig(env);
  return config ? json(config) : json({ error: 'Dispatch environment is not configured' }, 503);
}
