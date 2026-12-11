import { fitHistory, OMITTED_NOTE } from '../context-fit.ts';
import { SYSTEM_PROMPT, buildSystem, contextUsage, friendlyModelName, resolveChatWindow, withSummarySection } from '../chat-budget.ts';
import { createHandoff, tryLockChat } from '../chat-handoff.ts';
import { isSwitch, lastAnswerModel, markerRow, needsMarker, withContinueNote } from '../continuity.ts';
import { aiFor } from '../ai-call.ts';
import {
  HANDOFF_REASON, HANDOFF_THRESHOLD, MANUAL_HANDOFF_REASON, buildSegmentContext, carriedFrom, decideHandoff, decodeCursor, encodeCursor, handoffMarker,
  isTurn, markerSummary,
} from '../handoff.ts';
import type { StoredMessage } from '@jarvis/database';
import { type ChatMessage, type ContentPart, type GenerateRequest } from '@jarvis/contracts';
import type { RouteResult } from '@jarvis/ai-provider-manager';
import { TaintTracker, mentionsDev, mentionsTasks, runToolLoop, toolPrompt } from '@jarvis/tool-gateway';
import { expect, HttpError, optionalString, requireString, type App, type Handler, type SseWriter } from '../http.ts';
import type { RecalledMemory, Services } from '../services.ts';
import { ownerId } from './settings.ts';

function pageParams(query: URLSearchParams): { limit: number; before?: ReturnType<typeof decodeCursor> & object } {
  const rawLimit = query.get('limit');
  const limit = rawLimit === null ? 30 : Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1) throw new HttpError(400, 'bad_limit', 'limit must be a positive whole number');
  const rawBefore = query.get('before');
  const before = rawBefore ? decodeCursor(rawBefore) : undefined;
  if (rawBefore && !before) throw new HttpError(400, 'bad_cursor', 'before is not a cursor from this API');
  return { limit: Math.min(limit, 100), ...(before ? { before } : {}) };
}

export function registerChat(app: App, s: Services): void {
  /** A segment's own rows, what it carried over from the segment before it, and what the model sees of both. */
  const loadSegment = async (uid: string, convId: string) => {
    const prior = await s.store.messages(uid, convId);
    const marker = handoffMarker(prior);
    const from = marker?.meta?.['fromConversationId'];
    const carried: StoredMessage[] = marker && typeof from === 'string' ? carriedFrom(marker, await s.store.messages(uid, from)) : [];
    return { prior, carried, seg: buildSegmentContext(prior, carried) };
  };

  /**
   * A chat has no model of its own: every message follows the owner's one active model (docs/architecture/active-model.md).
   * The only per-chat setting left is Private: a chat started in a local-only workspace, or one that was locked to Local before,
   * stays on this computer until the owner allows cloud models for it.
   */
  app.post('/api/v1/conversations', async (ctx, res) => {
    const uid = await ownerId(s);
    const b = (ctx.body ?? {}) as Record<string, unknown>;
    const workspaceId = requireString(b['workspaceId'], 'workspaceId');
    const ws = await s.store.workspace(uid, workspaceId);
    if (!ws) throw new HttpError(404, 'workspace_not_found');
    const id = await s.store.createConversation(uid, { workspaceId, ...(ws.localOnly ? { localOnly: true } : {}), ...(optionalString(b['title'], 'title') ? { title: b['title'] as string } : {}) });
    res.status(201);
    return { id };
  });

  app.get('/api/v1/conversations/:id', async (ctx) => {
    const uid = await ownerId(s);
    const id = ctx.params['id']!;
    const workspaceId = await s.store.conversationWorkspace(uid, id);
    if (!workspaceId) throw new HttpError(404, 'not_found');
    // `session` stays null for older clients: the model is no longer a property of the chat.
    return { id, workspaceId, privateChat: await s.store.conversationLocalOnly(uid, id), session: null };
  });

  /** The model is chosen once, for everything: see PUT /api/v1/ai/active. */
  app.put('/api/v1/conversations/:id/model', async () => {
    throw new HttpError(410, 'use_active_model', 'Chats follow the model chosen at the top of the window. Change it there.');
  });

  /** The owner explicitly lets a Private chat use cloud models from now on (audit-logged). */
  app.post('/api/v1/conversations/:id/allow-cloud', async (ctx) => {
    const uid = await ownerId(s);
    const id = ctx.params['id']!;
    const workspaceId = await s.store.conversationWorkspace(uid, id);
    if (!workspaceId) throw new HttpError(404, 'not_found');
    const ws = await s.store.workspace(uid, workspaceId);
    // A local-only workspace stays local whatever a chat says; only the chat's own mark can be lifted.
    await s.store.setConversationLocalOnly(uid, id, false);
    return { id, privateChat: false, workspaceStaysLocal: !!ws?.localOnly };
  });

  app.get('/api/v1/conversations/:id/messages', async (ctx) => s.store.messages(await ownerId(s), ctx.params['id']!));

  /**
   * The chat the owner resumes in a workspace: its newest non-archived conversation, which is the last segment of a chain
   * (docs/design/CHAT-CONTINUITY.md). `conversationId` is null until the first message of a workspace is sent.
   */
  app.get('/api/v1/workspaces/:workspaceId/chat/current', async (ctx) => {
    const uid = await ownerId(s);
    const workspaceId = ctx.params['workspaceId']!;
    const ws = await s.store.workspace(uid, workspaceId);
    if (!ws) throw new HttpError(404, 'workspace_not_found');
    const id = await s.store.currentChat(uid, workspaceId);
    if (!id) return { conversationId: null, startedAt: null, segmentStartedAt: null, origin: null, segments: 0, messages: 0, privateChat: ws.localOnly, workspaceStartedAt: null };
    const chain = await s.store.chatChain(uid, id);
    const first = chain.segments[0];
    const head = chain.segments.at(-1);
    if (!first || !head) throw new HttpError(404, 'not_found');
    const origin = head.handedOffFrom ? 'handoff' : 'fresh';
    let handoff: { at: string; reason: string; summary: string } | undefined;
    if (origin === 'handoff') {
      const marker = handoffMarker(await s.store.messages(uid, id));
      const reason = marker?.meta?.['reason'];
      handoff = { at: marker?.createdAt ?? head.createdAt, reason: typeof reason === 'string' ? reason : head.reason ?? HANDOFF_REASON, summary: markerSummary(marker) };
    }
    return {
      conversationId: id, startedAt: first.createdAt, segmentStartedAt: head.createdAt, origin, ...(handoff ? { handoff } : {}),
      segments: chain.segments.length, messages: chain.messages, privateChat: head.localOnly, workspaceStartedAt: await s.store.workspaceStartedAt(uid, workspaceId),
    };
  });

  /**
   * The whole chat in pages that walk backwards: every segment of the chain `:id` belongs to (any segment id works).
   * `before` is the `nextBefore` of the previous page. Items come oldest-first and carry `conversationId`; `conversations`
   * describes each segment on the page; `chatStartedAt` is set only on the last page (nothing older).
   */
  app.get('/api/v1/conversations/:id/history', async (ctx) => {
    const uid = await ownerId(s);
    const id = ctx.params['id']!;
    if (!(await s.store.conversationWorkspace(uid, id))) throw new HttpError(404, 'not_found');
    const { limit, before } = pageParams(ctx.query);
    const page = await s.store.chatHistory(uid, id, { limit, ...(before ? { before } : {}) });
    return {
      items: page.items, conversations: page.conversations, nextBefore: page.next ? encodeCursor(page.next) : null,
      chatStartedAt: page.next ? null : (await s.store.chatChain(uid, id)).segments[0]?.createdAt ?? null,
    };
  });

  /** The owner's chats in a workspace, one row per chat (a chain, identified by its newest segment), newest activity first. */
  app.get('/api/v1/workspaces/:workspaceId/chats', async (ctx) => {
    const uid = await ownerId(s);
    const workspaceId = ctx.params['workspaceId']!;
    if (!(await s.store.workspace(uid, workspaceId))) throw new HttpError(404, 'workspace_not_found');
    const { limit, before } = pageParams(ctx.query);
    const page = await s.store.chatList(uid, workspaceId, { limit, ...(before ? { before } : {}) });
    return { items: page.items, nextBefore: page.next ? encodeCursor(page.next) : null };
  });

  /** Reopen a chat from the list (any segment id): it becomes the one that resumes. Answers the chain's newest segment. */
  app.post('/api/v1/conversations/:id/open', async (ctx) => {
    const uid = await ownerId(s);
    const id = ctx.params['id']!;
    const workspaceId = await s.store.conversationWorkspace(uid, id);
    if (!workspaceId) throw new HttpError(404, 'not_found');
    const head = await s.store.openChat(uid, id);
    if (!head) throw new HttpError(404, 'not_found');
    return { id: head, workspaceId };
  });

  /**
   * Send a user message; stream the reply as SSE.
   * Events: switched {fromModelId, toModelId, toLabel} · routing {connectionId, providerId, modelId, mode, activeRev} · delta {text}
   *         handoff_started {} (before the summary call) · handoff {conversationId, summary, reason, at} (first, when this message was answered in a new chat segment; every later event belongs to it)
   *         notice {reason, detail, used} · done {messageId, usage, stopReason} · pause {reason, options, notice} · error {code, message}
   * Body: {text, attachments?, autoOnce?, retry?}. `autoOnce` answers this one message with Auto in the current mode (a chosen model that
   * could not answer; the owner asked for "just this message"), without changing the active model.
   */
  app.post('/api/v1/conversations/:id/messages', async (ctx, res) => {
    // One send or handoff at a time per chat (the lock is on the chat's newest segment). A handoff inside the send moves the lock to the new segment too.
    const locks: (() => void)[] = [];
    const uid = await ownerId(s);
    const first = ctx.params['id']!;
    const unlock = tryLockChat((await s.store.chatHead(uid, first)) ?? first);
    if (!unlock) throw new HttpError(409, 'busy', 'This chat is busy. Wait for the current reply or handoff to finish.');
    locks.push(unlock);
    try { return await sendMessage(ctx, res, locks); } finally { for (const u of locks) u(); }
  });

  const sendMessage = async (...[ctx, res, locks]: [...Parameters<Handler>, (() => void)[]]) => {
    const uid = await ownerId(s);
    const conversationId = ctx.params['id']!;
    const workspaceId = await s.store.conversationWorkspace(uid, conversationId);
    if (!workspaceId) throw new HttpError(404, 'not_found');
    const b = (ctx.body ?? {}) as Record<string, unknown>;
    const text = requireString(b['text'], 'text');
    const ignorePin = b['autoOnce'] === true;
    const content: ContentPart[] = [{ type: 'text', text }];
    if (Array.isArray(b['attachments'])) {
      for (const a of b['attachments'] as Record<string, unknown>[]) {
        expect(a['type'] === 'image' || a['type'] === 'document', 'attachment type must be image|document');
        content.push({ type: a['type'] as 'image', mediaType: requireString(a['mediaType'], 'mediaType') as 'image/png', data: requireString(a['data'], 'data') });
      }
    }
    const images = content.some((p) => p.type !== 'text');
    const ai = aiFor(s);
    const who = { userId: uid, workspaceId };
    // The id the client holds is not stable across a send: a handoff moves the answer into a new segment.
    let convId = conversationId;
    const sseRef: { w?: SseWriter } = {};
    const getSse = (): SseWriter => (sseRef.w ??= res.sse());

    // This segment's own rows, plus (in a handed-off segment) the carried messages of the previous one.
    const loaded = await loadSegment(uid, convId);
    const prior = loaded.prior;
    let carried = loaded.carried;
    let seg = loaded.seg;

    // "Try again" and "just this message" send the same text once more: it is not stored a second time.
    const last = prior.at(-1);
    const sameAsLast = b['retry'] === true && last?.role === 'user' && last.content.length === 1 && last.content[0]!.type === 'text' && (last.content[0] as { text: string }).text === text;
    const userMessage: ChatMessage = { role: 'user', content };
    const preMessages: ChatMessage[] = sameAsLast ? seg.messages : [...seg.messages, userMessage];

    // Recall relevant memory (spec Module 05). Embeddings are local in every
    // mode, so this never changes the effective AI mode. Degrades to no recall.
    let recalled: RecalledMemory[] = [];
    if (s.memory) {
      try { recalled = await s.memory.recall(uid, workspaceId, text); } catch { recalled = []; }
    }

    const privateChat = await s.store.conversationLocalOnly(uid, convId);
    const opts = { privateChat, ignorePin, ...(images ? { images: true } : {}) };

    // What would answer this message: its real memory size sizes the history, and a different model than last time means a switch.
    const preview = await ai.previewFor('chat', who, { ...opts, text });
    const selected = preview.selected;
    const previousModel = lastAnswerModel([...carried, ...prior]);
    const switched = isSwitch(previousModel, selected?.modelId);

    // Module 19: send only the newest part of a long conversation that fits the model that will answer.
    // The whole transcript stays in the database.
    const settings = await s.store.aiSettings(uid);
    const { windowTokens, outputTokens } = await resolveChatWindow(s, ai, who, { ...opts, text }, preview);

    // Chat continuity: at 75% of the usable input budget this segment is handed off to a fresh one that carries a summary.
    // Never fails the reply: any problem here leaves the chat in the current segment (fitHistory below is still the safety net).
    const usage = contextUsage({ windowTokens, outputTokens, system: withSummarySection(buildSystem(recalled, preMessages, windowTokens), seg.summary), messages: preMessages });
    const decision = decideHandoff({ messages: preMessages, ...(sameAsLast ? {} : { newMessage: userMessage }), ownTurns: prior.filter(isTurn).map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content })), summaryTokens: usage.systemTokens, budgetTokens: usage.usableTokens });
    if (decision.handoff) {
      try {
        const sse = getSse();
        sse.send('handoff_started', {});
        const made = await createHandoff(s, ai, { userId: uid, workspaceId, fromId: convId, prior, carried, previousSummary: seg.summary, windowTokens, privateChat, reason: HANDOFF_REASON, signal: ctx.signal });
        const relock = tryLockChat(made.conversationId);
        if (relock) locks.push(relock);
        convId = made.conversationId;
        carried = made.tail;
        sse.send('handoff', { conversationId: made.conversationId, summary: made.summary, reason: made.reason, at: made.at });
      } catch { /* the reply is more important than the handoff: stay in this segment */ }
    }

    if (!sameAsLast) await s.store.appendMessage(uid, { conversationId: convId, role: 'user', content, trust: 'user' });
    const history = await s.store.messages(uid, convId);
    seg = buildSegmentContext(history, carried);
    // Marker rows (a model switch, a summary, a handoff) are for the transcript, never for the model.
    const allMessages: ChatMessage[] = seg.messages;
    const systemBase = withSummarySection(buildSystem(recalled, allMessages, windowTokens), seg.summary);
    const fitted = fitHistory(allMessages, windowTokens - outputTokens - Math.ceil(systemBase.length / 4) - 200);
    const messages = fitted.messages;
    const withOmitted = fitted.omitted > 0 ? `${systemBase}\n\n${OMITTED_NOTE}` : systemBase;
    // After a switch the new model is told, once, to carry on as if nothing changed.
    const system = withContinueNote(withOmitted, switched);
    const gen: GenerateRequest = { modelId: '', system, messages, maxOutputTokens: outputTokens, signal: ctx.signal };

    const sse = getSse();
    const parts: string[] = [];
    let replyTrust: 'system' | 'untrusted' = 'system';
    // The quiet line appears above the streaming answer, before the first word.
    if (switched && selected) sse.send('switched', { fromModelId: previousModel, toModelId: selected.modelId, toLabel: friendlyModelName(selected.modelId) });

    // Tools (Phase 5): offered only when this workspace has a signed-in account that may be used,
    // so chats without connected apps keep their normal streaming path.
    const ws = await s.store.workspace(uid, workspaceId);
    const allTools = s.gateway && ws ? await s.gateway.availableTools({ id: ws.id, type: ws.type, localOnly: ws.localOnly }) : [];
    const tools = allTools.filter((t) => (t.app !== 'tasks' || mentionsTasks(text)) && (t.app !== 'dev' || mentionsDev(text)));
    let result: RouteResult;
    if (tools.length > 0 && s.gateway && ws) {
      const gateway = s.gateway;
      const taint = new TaintTracker();
      // Earlier answers built from email or other outside content keep this conversation tainted.
      if ([...carried, ...prior, ...history].some((m) => m.trust === 'untrusted')) taint.add('earlier outside content in this conversation');
      const toolSystem = `${system}

${toolPrompt(tools)}`;
      let lastOk: Extract<RouteResult, { kind: 'ok' }> | undefined;
      let failed: RouteResult | undefined;
      const flat = (m: ChatMessage): string => (typeof m.content === 'string' ? m.content : m.content.map((p) => (p.type === 'text' ? p.text : `[${p.type}]`)).join(' '));
      try {
        const out = await runToolLoop({
          tools,
          taint,
          turns: messages.map((m) => ({ role: m.role as 'user' | 'assistant', text: flat(m) })),
          onTool: (toolId) => sse.send('tool', { toolId }),
          ask: async (turns) => {
            const r = await ai.generateFor('chat', who, { ...gen, system: toolSystem, messages: turns.map((t) => ({ role: t.role, content: t.text })) }, { ...opts, images: false, capabilities: ['text'] });
            if (r.kind !== 'ok') { failed = r; throw new Error('route_failed'); }
            lastOk = r;
            return r.response.text;
          },
          run: (call, sources) => gateway.execute({ toolId: call.toolId, workspace: { id: ws.id, type: ws.type, localOnly: ws.localOnly }, args: call.args, untrustedSources: sources }),
        });
        replyTrust = out.tainted ? 'untrusted' : 'system';
        sse.send('delta', { text: out.text });
        result = { ...lastOk!, response: { ...lastOk!.response, text: out.text } };
      } catch (e) {
        if (!failed) throw e;
        result = failed;
      }
    } else {
      result = await ai.generateFor('chat', who, gen, {
        ...opts,
        onEvent: (ev) => { if (ev.type === 'text_delta') { parts.push(ev.text); sse.send('delta', { text: ev.text }); } },
      });
    }

    switch (result.kind) {
      case 'ok': {
        // The concrete mode that answered (a Smart chat reports which tier and why).
        sse.send('routing', { connectionId: result.connectionId, providerId: result.providerId, modelId: result.modelId, mode: result.mode, activeRev: settings.activeRev, ...(result.smart ? { smart: result.smart } : {}) });
        if (result.notice) sse.send('notice', { reason: result.notice.reason, detail: result.notice.detail, ...(result.notice.used ? { used: result.notice.used } : {}) });
        const assistantText = result.response.text || parts.join('');
        // The line in the transcript records the model that REALLY answered (a fallback is told truthfully).
        if (previousModel && result.modelId !== previousModel && needsMarker(history, result.modelId)) {
          await s.store.appendMessage(uid, { conversationId: convId, ...markerRow({ fromModelId: previousModel, toModelId: result.modelId, toLabel: friendlyModelName(result.modelId), mode: result.mode }) });
        }
        const messageId = await s.store.appendMessage(uid, { conversationId: convId, role: 'assistant', content: [{ type: 'text', text: assistantText }], trust: replyTrust, modelId: result.modelId, connectionId: result.connectionId });
        sse.send('done', { messageId, usage: result.response.usage, stopReason: result.response.stopReason, modelId: result.modelId, connectionId: result.connectionId });
        // Capture durable memories from this turn, after responding (never blocks the reply).
        if (s.memory) {
          void s.memory.capture({ userId: uid, workspaceId, conversationId: convId, userText: text, assistantText, ...(messageId ? { userMessageId: messageId } : {}) }).catch(() => {});
        }
        break;
      }
      case 'pause': {
        // The chosen model could not answer: the owner decides what happens (never a silent substitution).
        const options: string[] = [...result.options];
        const chosen = preview.pinned || !!preview.notice?.wanted;
        if (chosen && result.reason !== 'budget_exhausted') options.unshift('try_auto_once');
        if (chosen || result.reason === 'budget_exhausted') options.push('choose_model');
        sse.send('pause', { reason: result.reason, options, excluded: result.excluded, detail: result.detail, ...(result.cause ? { cause: result.cause } : {}), ...(result.notice ? { notice: { reason: result.notice.reason, detail: result.notice.detail } } : {}) });
        break;
      }
      case 'policy_conflict':
        sse.send('error', { code: 'policy_conflict', message: result.detail });
        break;
      case 'error':
        sse.send('error', { code: result.error.classification, message: result.error.message, connectionId: result.connectionId });
        break;
    }
    sse.close();
  };

  /**
   * How full the chat's current segment is (any segment id of the chat works). `usedTokens` is an estimate (4 characters a token) of what the
   * next send would carry: system prompt + summary section + carried messages + own messages; recalled memory is not included. `usableTokens`
   * is the window minus the room kept for the answer: the same number the automatic handoff measures against (HANDOFF_THRESHOLD of it).
   */
  app.get('/api/v1/conversations/:id/context', async (ctx) => {
    const uid = await ownerId(s);
    const id = ctx.params['id']!;
    const workspaceId = await s.store.conversationWorkspace(uid, id);
    if (!workspaceId) throw new HttpError(404, 'not_found');
    const head = (await s.store.chatHead(uid, id)) ?? id;
    const { prior, seg } = await loadSegment(uid, head);
    const privateChat = await s.store.conversationLocalOnly(uid, head);
    const { preview, windowTokens, outputTokens } = await resolveChatWindow(s, aiFor(s), { userId: uid, workspaceId }, { privateChat });
    const u = contextUsage({ windowTokens, outputTokens, system: withSummarySection(SYSTEM_PROMPT, seg.summary), messages: seg.messages });
    const canHandOff = prior.filter(isTurn).length >= 2;
    const modelId = preview.selected?.modelId ?? null;
    return {
      windowTokens: u.windowTokens, usableTokens: u.usableTokens, usedTokens: u.usedTokens, ratio: u.ratio, handoffAt: HANDOFF_THRESHOLD,
      modelId, modelLabel: modelId ? friendlyModelName(modelId) : null, estimated: true, canHandOff,
      ...(canHandOff ? {} : { cannotHandOffReason: 'nothing_to_summarize' as const }),
    };
  });

  /**
   * The owner hands the chat off now, at any fill level: same mechanics as the automatic handoff (createHandoff), reason 'manual'.
   * `:id` must be the chat's newest segment; a stale id answers 409 not_current (details.conversationId = the newest one) and changes
   * nothing, because summarising a chat the screen is not showing would be a surprise. 409 busy while a send or handoff runs on it.
   */
  app.post('/api/v1/conversations/:id/handoff', async (ctx) => {
    const uid = await ownerId(s);
    const id = ctx.params['id']!;
    const workspaceId = await s.store.conversationWorkspace(uid, id);
    if (!workspaceId) throw new HttpError(404, 'not_found');
    const unlock = tryLockChat(id);
    if (!unlock) throw new HttpError(409, 'busy', 'This chat is busy. Wait for the current reply or handoff to finish.');
    try {
      const head = (await s.store.chatHead(uid, id)) ?? id;
      if (head !== id) throw new HttpError(409, 'not_current', 'This chat has moved on to a newer part.', { conversationId: head });
      const { prior, carried, seg } = await loadSegment(uid, id);
      if (prior.filter(isTurn).length < 2) throw new HttpError(409, 'nothing_to_summarize', 'There is not enough in this chat to summarise yet.');
      const privateChat = await s.store.conversationLocalOnly(uid, id);
      const { windowTokens } = await resolveChatWindow(s, aiFor(s), { userId: uid, workspaceId }, { privateChat });
      const made = await createHandoff(s, aiFor(s), { userId: uid, workspaceId, fromId: id, prior, carried, previousSummary: seg.summary, windowTokens, privateChat, reason: MANUAL_HANDOFF_REASON, signal: ctx.signal });
      return { conversationId: made.conversationId, summary: made.summary, reason: made.reason, at: made.at };
    } finally { unlock(); }
  });
}
