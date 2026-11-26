// Binding between the verified Ollama endpoint and a model selection. This module performs no
// network access: it only normalizes the loopback address and compares it with the last successful
// discovery result.

import { validateOllamaUrl } from './ai-adapter.mjs';

export function normalizedOllamaEndpoint(input) {
  const v = validateOllamaUrl(input);
  return v.ok ? { ok: true, base: v.base } : { ok: false, code: v.code, base: null };
}

export function verifyOllamaBinding(input, connection, model) {
  const endpoint = normalizedOllamaEndpoint(input);
  if (!endpoint.ok) return { ok: false, code: endpoint.code, base: null, model: '' };
  const models = Array.isArray(connection?.models) ? connection.models : [];
  if (connection?.status !== 'ok' || connection?.base !== endpoint.base || !models.length) {
    return { ok: false, code: 'endpoint-unverified', base: endpoint.base, model: '' };
  }
  const selected = typeof model === 'string' ? model.trim() : '';
  if (!selected || !models.includes(selected)) return { ok: false, code: 'bad-model', base: endpoint.base, model: selected };
  return { ok: true, code: null, base: endpoint.base, model: selected };
}
