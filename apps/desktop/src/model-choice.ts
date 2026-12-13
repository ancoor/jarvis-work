/**
 * Model list helpers. The choice itself (which model everything uses) lives in active-model.ts; chats no longer have a model of
 * their own, so the old per-chat decisions are gone.
 */
import type { AiMode, SmartDecision } from './api.ts';

const DATED = /^(.*)-\d{4}-\d{2}-\d{2}$/;

/** Hide dated snapshots (gpt-5-mini-2025-08-07) when the undated alias is listed. */
export function pickerModels<T extends { connectionId: string; modelId: string }>(models: readonly T[]): T[] {
  const ids = new Set(models.map((m) => `${m.connectionId}/${m.modelId}`));
  return models.filter((m) => {
    const base = DATED.exec(m.modelId)?.[1];
    return !base || !ids.has(`${m.connectionId}/${base}`);
  });
}

/** The per-answer badge: which mode, provider and model answered; for Smart, the tier it chose and why. */
export function routingBadge(r: { mode: AiMode; providerId: string; modelId: string; smart?: SmartDecision }): string {
  const base = `${r.mode} · ${r.providerId} · ${r.modelId}`;
  if (!r.smart) return base;
  const why = r.smart.reasons.length ? `${r.smart.level}: ${r.smart.reasons.join(', ')}` : r.smart.level;
  return `Smart → ${base} (${why})`;
}
