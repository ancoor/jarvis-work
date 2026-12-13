/** Sample data for the design preview page (preview.html). Only used by the preview, never by the app. */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { chatFixtures, noteModelSwitch, withCompaction } from './preview-chat.ts';
const now = Date.now();
/** A moment earlier today (a fraction of the way from local midnight to now), so "done today" stays true at any hour. */
const today = (frac: number): string => { const m = new Date(now).setHours(0, 0, 0, 0); return new Date(m + Math.max(1, frac * (now - m))).toISOString(); };
const iso = (h: number): string => new Date(now + h * 3_600_000).toISOString();

const tasks: any[] = [
  { id: 't1', title: 'Debug and fix the missing target price on the 1-day BTC market first thing tomorrow morning', status: 'open', priority: 'high', dueAt: iso(20), recurrence: 'none', source: 'ai', confirmed: false, category: 'urgent', sourceRef: 'slack:D1:1.0', notes: 'From priya in DM with priya (Slack):\n"The 1-day BTC market is missing the target price, can you look first thing tomorrow?"\n\nWhy: she asked for it by tomorrow morning.', createdAt: iso(-30) },
  { id: 't2', title: 'Approve the release for Priya so she can ship the billing fix', status: 'open', priority: 'high', dueAt: iso(3), recurrence: 'none', source: 'ai', confirmed: false, category: 'blocker', sourceRef: 'gmail:m1', notes: 'From Priya Shah in Email: Release approval (Email at ' + iso(-2) + '):\n"Subject: Release approval\nWe are blocked until you approve."', createdAt: iso(-2) },
  { id: 't3', title: 'Sync with Sam on the Polymarket RTDS-to-Polybolt migration', status: 'open', priority: 'normal', recurrence: 'none', source: 'ai', confirmed: false, sourceRef: 'slack:D2:2.0', notes: 'From sam in DM with sam (Slack): "Let us sync on the migration."', createdAt: iso(-5) },
  { id: 't4', title: 'Send the Q3 report to finance', status: 'open', priority: 'high', dueAt: iso(30), recurrence: 'none', source: 'user', confirmed: true, category: 'urgent', repoId: 'r1', createdAt: iso(-60) },
  { id: 't5', title: 'Add CSV export to the reports page', status: 'open', priority: 'normal', dueAt: iso(52), recurrence: 'none', source: 'ai', confirmed: true, sourceRef: 'slack:C1:3.0', repoId: 'r1', devTaskId: '1a2b3c', createdAt: iso(-50) },
  { id: 't6', title: 'Renew the domain', status: 'open', priority: 'low', recurrence: 'yearly' as any, source: 'user', confirmed: true, createdAt: iso(-200) },
  { id: 't8', title: 'Fix the checkout rounding bug', status: 'open', priority: 'high', dueAt: iso(8), recurrence: 'none', source: 'ai', confirmed: true, devTaskId: '9d8e7f', repoId: 'r1', createdAt: iso(-40) },
  { id: 't9', title: 'Add retry to the uploader', status: 'open', priority: 'normal', recurrence: 'none', source: 'user', confirmed: true, devTaskId: '5a6b7c', createdAt: iso(-30) },
  { id: 't7', title: 'Book the offsite', status: 'done', priority: 'normal', recurrence: 'none', source: 'user', confirmed: true, completedAt: today(0.2), completedHow: 'done_by_me' },
  { id: 't10', title: 'Reply to Priya about the invoice', status: 'done', priority: 'normal', recurrence: 'none', source: 'ai', confirmed: true, completedAt: today(0.5), completedHow: 'already_done', completedNote: 'Sorted it on a call' },
  { id: 't11', title: 'Add dark mode to the settings page', status: 'done', priority: 'normal', recurrence: 'none', source: 'ai', confirmed: true, completedAt: today(0.8), completedHow: 'built_by_jarvis', completedLink: 'https://github.com/acme/shop/pull/42', devTaskId: 'ffee11' },
  { id: 't12', title: 'Migrate the old billing cron', status: 'done', priority: 'normal', recurrence: 'none', source: 'ai', confirmed: true, completedAt: iso(-30), completedHow: 'no_longer_needed' },
  { id: 't13', title: 'Update the onboarding doc', status: 'done', priority: 'normal', recurrence: 'none', source: 'user', confirmed: true, completedAt: iso(-60) },
];

/** Blocks features add to the brief, filled by previewApi. */
const extraBrief: Record<string, unknown> = {};
const added: any[] = [];
let signedIn = false;
/** Repositories moved between workspaces during a preview, so the list agrees with what was clicked. */
const repoWs: Record<string, string | null> = {};
const SHOT = 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160"><rect width="240" height="160" fill="#172334"/><rect x="16" y="16" width="208" height="22" rx="4" fill="#25BCE8"/><rect x="16" y="52" width="150" height="12" rx="3" fill="#3a4b63"/><rect x="16" y="74" width="190" height="12" rx="3" fill="#3a4b63"/><text x="16" y="130" fill="#e6edf6" font-family="sans-serif" font-size="16">Total 10.00</text></svg>');
const ROUND = "Q1 - Rounding: half-up or banker's rounding for EU invoices?\nRecommended: half-up, as in your screenshot.\n\nQ2 - Scope: should the PDF total change too, or only the screen?\nRecommended: both, so they always agree.";
const devTasks: any[] = [
  { id: '0190aaaa-bbbb-cccc-dddd-eeeeee1a2b3c', number: 126, repoPath: 'D:\\Coding\\shop', title: 'Add CSV export to the reports page', instructions: 'x', status: 'working', phase: 'agent', branch: 'jarvis/add-csv-export-1a2b3c', worktreePath: 'D:\\Coding\\shop-jarvis-worktrees\\add-csv-export-1a2b3c', checkCommands: [], createdAt: iso(-1), result: { chat: [{ role: 'owner', text: 'Add an export button to the reports page that downloads the Q3 report as CSV, with a test.', at: iso(-1) }] } },
  { id: '0190aaaa-bbbb-cccc-dddd-eeeeee9d8e7f', number: 127, repoPath: 'D:\\Coding\\shop', title: 'Fix the checkout rounding bug', instructions: 'x', status: 'needs_input', phase: 'done', branch: 'jarvis/fix-rounding-9d8e7f', worktreePath: 'D:\\Coding\\shop-jarvis-worktrees\\fix-rounding-9d8e7f', checkCommands: [], createdAt: iso(-3), result: { grill: true, attachments: [{ name: 'checkout-total.png', path: '.jarvis/attachments/1-checkout-total.png', bytes: 48211 }], question: ROUND, chat: [{ role: 'owner', text: '<goal>\nFix the rounding bug in checkout totals.\n</goal>', at: iso(-3) }, { role: 'agent', text: 'I read the code: two places round (totals.ts and the PDF).\nNEEDS_INPUT:\n' + ROUND, at: iso(-2.9) }] } },
  { id: '0190aaaa-bbbb-cccc-dddd-eeeeee5a6b7c', number: 128, repoPath: 'D:\\Coding\\tools', title: 'Add retry to the uploader', instructions: 'x', status: 'ready', phase: 'done', branch: 'jarvis/add-retry-5a6b7c', worktreePath: 'D:\\Coding\\tools-jarvis-worktrees\\add-retry-5a6b7c', checkCommands: [], createdAt: iso(-6), result: { agent: { summary: 'Added exponential backoff and a test.' }, diffStat: ' src/upload.ts | 24 ++++++++++++\n test/upload.test.ts | 41 +++++++++++\n 2 files changed, 65 insertions(+)', checks: [{ command: 'pnpm typecheck', passed: true, exitCode: 0, timedOut: false, tail: '' }, { command: 'pnpm test', passed: true, exitCode: 0, timedOut: false, tail: '' }], reviews: [{ kind: 'code', verdict: 'approve', summary: 'Clear change with a test.', issues: [] }, { kind: 'security', verdict: 'approve', summary: 'No new inputs.', issues: [] }], chat: [{ role: 'owner', text: 'Add retry to the uploader with backoff.', at: iso(-6) }, { role: 'agent', text: 'Added exponential backoff and a test.', at: iso(-5.5) }] } },
];

/** A sample day with overlaps: three meetings at once in the morning, two in the afternoon, a clash across two calendars, and an all-day event. */
function sampleDay(): unknown {
  const d = new Date();
  const at = (h: number, m = 0) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m).toISOString();
  const ymd = (n: number) => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate() + n); return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0'); };
  const e = (id: string, title: string, s: string, en: string, more: Record<string, unknown> = {}) => ({ id, title, start: s, end: en, allDay: false, attendees: 0, ...more });
  if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('empty')) return { connected: true, accounts: [{ id: 'a5', label: 'Rikoouu Calendar', kind: 'work', events: [] }] };
  if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('shot')) {
    return { connected: true, accounts: [{ id: 'a5', label: 'Rikoouu Calendar', kind: 'work', events: [e('s1', 'Dev Sync Up - YC', at(10, 0), at(11, 0), { attendees: 5, response: 'accepted' }), e('s2', 'ZOQO - Testing/Walkthrough/Feedback', at(18, 0), at(19, 0), { attendees: 4 }), e('s3', 'YC eng', at(22, 30), at(22, 30), {})] }] };
  }
  if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('few')) {
    return { connected: true, accounts: [{ id: 'a5', label: 'Rikoouu Calendar', kind: 'work', events: [e('f1', 'Standup', at(10, 0), at(10, 30), { attendees: 8, response: 'accepted' }), e('f2', 'Lunch with Sam', at(13, 0), at(14, 0), { attendees: 2, location: 'Cafe Azure' })] }] };
  }
  return {
    connected: true,
    accounts: [
      { id: 'a5', label: 'Rikoouu Calendar', kind: 'work', events: [
        { id: 'o1', title: 'Team offsite (Bangalore)', start: ymd(0), end: ymd(1), allDay: true, attendees: 0 },
        e('w1', 'Standup', at(9, 30), at(10, 0), { attendees: 8, response: 'accepted', meetUrl: 'https://meet.google.com/abc-defg-hij' }),
        e('w2', 'Design review', at(10, 0), at(11, 0), { attendees: 6, response: 'accepted', location: 'Room 4', meetUrl: 'https://meet.google.com/xyz-abcd-efg', openUrl: 'https://www.google.com/calendar/event?eid=x' }),
        e('w3', '1:1 with Priya', at(10, 15), at(10, 45), { attendees: 2, response: 'needsAction' }),
        e('w4', 'Vendor demo', at(10, 30), at(11, 30), { attendees: 5, response: 'declined' }),
        e('w5', 'Lunch with Sam', at(12, 30), at(13, 30), { attendees: 2, location: 'Cafe Azure' }),
        e('w6', 'Sprint planning', at(14, 0), at(15, 0), { attendees: 9, response: 'accepted' }),
        e('w7', 'Release sync', at(14, 30), at(15, 0), { attendees: 4, response: 'tentative' }),
        e('w8', 'Quick call', at(16, 0), at(16, 15), { attendees: 2 }),
      ] },
      { id: 'a6', label: 'Home Calendar', kind: 'personal', events: [
        e('p1', 'Dentist', at(13, 0), at(14, 0), { location: 'Smile Clinic' }),
        e('p2', 'Pick up parcel', at(17, 30), at(18, 0)),
      ] },
    ],
  };
}

/** The one active model, for looking at the chip and the panel: ?am=smart|pin|cloud|localonly|budget|unhealthy|none|missing|assigned */
const amParam = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('am') ?? 'smart' : 'smart';
const amState: { mode: string; pin: { connectionId: string; modelId: string } | null; rev: number } = {
  mode: ({ pin: 'local', cloud: 'paid', localonly: 'paid', budget: 'paid', unhealthy: 'free' } as Record<string, string>)[amParam] ?? 'smart',
  pin: ({ pin: { connectionId: 'c2', modelId: 'qwen3-4b' }, cloud: { connectionId: 'c1', modelId: 'claude-sonnet-5' }, localonly: { connectionId: 'c1', modelId: 'claude-sonnet-5' }, budget: { connectionId: 'c1', modelId: 'claude-sonnet-5' }, unhealthy: { connectionId: 'c3', modelId: 'gemini-2.5-flash' } } as Record<string, { connectionId: string; modelId: string }>)[amParam] ?? null,
  rev: 1,
};
let amLastModel: string | undefined;
let amUnlocked = false;
const AM_ROWS = [
  { mode: 'local', connectionId: 'c2', providerId: 'llamacpp', label: 'Local Qwen3 4B', modelId: 'qwen3-4b', displayName: 'Qwen3 4B', contextWindow: 4096, capabilities: ['text', 'streaming'] },
  { mode: 'local', connectionId: 'c2', providerId: 'llamacpp', label: 'Local Qwen3 4B', modelId: 'gemma-3-4b-it', displayName: 'Gemma 3 4B', contextWindow: 8192, capabilities: ['text', 'streaming'] },
  { mode: 'free', connectionId: 'c3', providerId: 'google-gemini', label: 'Gemini free', modelId: 'gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', contextWindow: 1_000_000, capabilities: ['text', 'streaming', 'vision'] },
  { mode: 'paid', connectionId: 'c1', providerId: 'claude-code', label: 'Claude Code', modelId: 'claude-sonnet-5', displayName: 'Claude Sonnet 5', contextWindow: 200_000, capabilities: ['text', 'streaming', 'vision'] },
  { mode: 'paid', connectionId: 'c1', providerId: 'claude-code', label: 'Claude Code', modelId: 'opus', displayName: 'Opus', contextWindow: 200_000, capabilities: ['text', 'streaming'] },
];
const amModels = (): any[] => (amParam === 'none' ? [] : AM_ROWS.map((r) => ({
  ...r, healthy: !(amParam === 'unhealthy' && r.connectionId === 'c3'), usable: true,
  allowedHere: amParam === 'localonly' && r.mode !== 'local' ? { ok: false, reason: 'local_only' } : { ok: true },
})));
const AM_AUTO: Record<string, string> = { smart: 'Smart', free: 'Free models', paid: 'Paid models', local: 'On this computer' };
function amView(workspaceId?: string): any {
  const row = amState.pin ? AM_ROWS.find((r) => r.connectionId === amState.pin!.connectionId && r.modelId === amState.pin!.modelId) : undefined;
  const label = row ? (row.mode === 'local' ? row.displayName + ' · this computer' : row.displayName) : AM_AUTO[amState.mode]!;
  const state = amParam === 'none' ? 'none' : amParam === 'missing' ? 'missing' : amParam === 'budget' && amState.mode === 'paid' ? 'budget_paused' : amParam === 'unhealthy' && amState.pin?.connectionId === 'c3' ? 'unhealthy' : 'ok';
  const localHere = amParam === 'localonly' && amState.mode !== 'local';
  const local = AM_ROWS[0]!;
  const effective = workspaceId ? (localHere
    ? { mode: 'local', modelId: local.modelId, label: 'Your local model here', here: 'local_only', note: 'Using your local model here' }
    : { mode: amState.mode, modelId: row?.modelId ?? (amState.mode === 'local' ? local.modelId : amState.mode === 'free' ? 'gemini-2.5-flash' : amState.mode === 'paid' ? 'claude-sonnet-5' : 'gemini-2.5-flash'), label, here: null, note: null }) : undefined;
  return {
    mode: amState.mode, pin: amState.pin, rev: amState.rev, state, label, ...(row ? { modelName: row.displayName } : {}), ...(effective ? { effective } : {}),
    assignments: amParam === 'assigned' ? [{ connectionId: 'c3', label: 'Gemini free', purposes: [{ id: 'research', label: 'Research' }, { id: 'memory', label: 'Notes' }], workspaceIds: [] }] : [],
  };
}

const fixtures: Record<string, (args: any[]) => unknown> = {
  calendarDay: () => sampleDay(),
  dueCounts: () => ({ counts: { w1: 2, w2: 3 }, summary: { w1: { open: 2, drafts: 0, due: 2 }, w2: { open: 3, drafts: 3, due: 3 } } }),
  briefPreview: ([b]) => ({ text: ['goal', 'background', 'requirements', 'acceptance'].filter((k) => b?.[k] || k === 'acceptance').map((k) => { const t = k === 'acceptance' ? 'acceptance_criteria' : k; return `<${t}>\n${b?.[k] ?? 'The change is implemented, it has tests, and the project\'s own checks pass.'}\n</${t}>`; }).join('\n\n') }),
  attachments: ([id]) => (id ? [{ id: 'sh1', name: 'before.png', mime: 'image/png', size: 48211, createdAt: iso(0) }] : []),
  attachment: () => ({ id: 'sh1', name: 'before.png', mime: 'image/png', size: 48211, createdAt: iso(0), dataUrl: SHOT }),
  workspaces: () => [{ id: 'w1', name: 'Personal', type: 'personal' }, { id: 'w2', name: 'Work', type: 'company' }],
  aiSettings: () => ({ globalMode: 'paid', localFallbackInFree: false, localEscalation: 'off' }),
  catalog: () => [{ providerId: 'claude-code', displayName: 'Claude Code (your subscription)', adapter: 'claude_code', sameProviderAccountFallback: 'prohibited' }, { providerId: 'anthropic', displayName: 'Anthropic (API)', adapter: 'anthropic', sameProviderAccountFallback: 'prohibited' }, { providerId: 'google-gemini', displayName: 'Google Gemini', adapter: 'gemini', sameProviderAccountFallback: 'prohibited' }, { providerId: 'llamacpp', displayName: 'Local model (llama.cpp)', adapter: 'openai_compat', sameProviderAccountFallback: 'allowed' }],
  connections: () => [
    { id: 'c1', providerId: 'claude-code', label: 'Claude Code 1', connectionType: 'oauth_product', locality: 'cloud_provider', billing: 'paid', enabled: true, healthy: true, quotaExhausted: false, priority: 100, assignment: null, models: [{ modelId: 'opus', capabilities: ['text'], contextWindow: 200000 }, { modelId: 'sonnet', capabilities: ['text'], contextWindow: 200000 }], preferredModelId: 'opus' },
    { id: 'c2', providerId: 'llamacpp', label: 'Local Qwen3 4B', connectionType: 'local_endpoint', locality: 'local_machine', billing: 'self_hosted', enabled: true, healthy: true, quotaExhausted: false, priority: 50, assignment: null, models: [{ modelId: 'qwen3-4b', capabilities: ['text'], contextWindow: 4096 }] },
    { id: 'c3', providerId: 'google-gemini', label: 'Gemini free', connectionType: 'api', locality: 'cloud_provider', billing: 'free', enabled: false, healthy: false, quotaExhausted: true, priority: 80, assignment: null, models: [] },
  ],
  models: () => ({ defaultMode: amState.mode, models: amModels() }),
  activeModel: (a: any[]) => amView(a[0]),
  setActiveModel: async (a: any[]) => { noteModelSwitch(); amState.mode = a[0]; amState.pin = a[1] ?? null; amState.rev += 1; return amView(a[2]); },
  conversation: () => ({ privateChat: new URLSearchParams(location.search).get('chat') === 'private' && !amUnlocked }),
  allowCloud: async () => { amUnlocked = true; return { privateChat: false, workspaceStaysLocal: false }; },
  createConversation: async () => ({ id: 'conv1' }),
  /** One chat turn: answers with the chosen model, says so once when the model changed, or pauses (?chat=pause). */
  sendMessage: async function* (a: any[]) {
    const opts = a[3] ?? {};
    const v = amView('w2');
    await new Promise((r) => setTimeout(r, 120));
    // The chosen model cannot answer (spending limit reached, or not responding) until the owner picks something else for this message or changes the choice.
    if (new URLSearchParams(location.search).get('chat') === 'pause' && !opts.autoOnce && (v.state === 'budget_paused' || v.state === 'unhealthy')) {
      yield { type: 'pause', reason: v.state === 'budget_paused' ? 'budget_exhausted' : 'no_eligible_connection', options: v.state === 'budget_paused' ? ['wait', 'switch_task_to_free', 'switch_task_to_local', 'choose_model'] : ['try_auto_once', 'wait', 'choose_model'], ...(v.state === 'budget_paused' ? { notice: { reason: 'budget_paused', detail: 'Your spending limit was reached.' } } : {}) };
      return;
    }
    const modelId = v.effective?.modelId ?? 'qwen3-4b';
    const name = v.modelName ?? v.effective?.label ?? v.label;
    if (amLastModel && amLastModel !== modelId) yield { type: 'switched', fromModelId: amLastModel, toModelId: modelId, toLabel: name };
    amLastModel = modelId;
    yield { type: 'routing', connectionId: 'c2', providerId: 'llamacpp', modelId, mode: v.effective?.mode === 'smart' ? 'free' : v.effective?.mode ?? 'free' };
    for (const w of ('Sure. Here is a short answer from ' + name + ', continuing exactly where we were.').split(' ')) { await new Promise((r) => setTimeout(r, 25)); yield { type: 'delta', text: w + ' ' }; }
    yield { type: 'done', messageId: 'm' + Date.now(), modelId, connectionId: 'c2', stopReason: 'end_turn' };
  },
  tasks: () => (location.search.includes('manydrafts') ? [...tasks, ...Array.from({ length: 6 }, (_, i) => ({ id: 'md' + i, title: 'Extra draft ' + (i + 1), status: 'open', priority: 'normal', recurrence: 'none', source: 'ai', confirmed: false, sourceRef: 'slack:D9:' + i, notes: 'From Sam Lee in #data-eng (Slack):\n"please look"', createdAt: iso(-3 - i) }))] : tasks),
  confirmTask: (a: any[]) => { const t = tasks.find((x) => x.id === a[0]); if (t) t.confirmed = true; return {}; },
  rejectTask: (a: any[]) => { const i = tasks.findIndex((x) => x.id === a[0]); if (i >= 0) tasks.splice(i, 1); return {}; },
  setSlackScan: () => ({ enabled: true, sources: { slack: true, gmail: true }, everyMinutes: 15, running: false, lastRun: null, filters: { skipChannels: [], vipSenders: [], quietDays: [] } }),
  scanSlackNow: () => ({ accounts: 1, messages: 4, drafts: 1, duplicates: 0, problems: location.search.includes('scanproblem') ? ['Could not look up the names of people, so they show as "someone": missing_scope.'] : [] }),
  resetScan: () => ({}),
  tasksDue: () => ({ overdue: [], soon: tasks.slice(1, 4) }),
  slackScanStatus: () => ({ enabled: true, sources: { slack: true, gmail: true }, everyMinutes: 15, running: false, lastRun: { at: iso(-0.2), messages: 53, drafts: 3, fresh: true, problems: location.search.includes('scanproblem') ? ['Could not look up the names of people, so they show as "someone": missing_scope.'] : [], seen: [
    { app: 'slack', from: 'priya', where: 'DM with priya', text: 'The 1-day BTC market is missing the target price, can you look first thing tomorrow?', outcome: 'draft', title: 'Debug and fix the missing target price', category: 'urgent' },
    { app: 'gmail', from: 'Priya Shah', where: 'Email: Release approval', text: 'Subject: Release approval We are blocked until you approve.', outcome: 'draft', title: 'Approve the release for Priya', category: 'blocker' },
    { app: 'slack', from: 'lee', where: '#eng', text: 'thanks @me, that fixed it!', outcome: 'not a task' },
    { app: 'slack', from: 'sam', where: 'DM with sam', text: 'Let us sync on the migration.', outcome: 'already a task', title: 'Sync with Sam' },
  ] } }),
  devRepos: (a: any[]) => {
    const ws = a?.[0] as string | undefined;
    const seeded = [
      { id: 'r1', name: 'shop', path: 'D:\\Coding\\shop', checks: ['pnpm test'], github: { owner: 'acme', repo: 'shop', accountId: 'a4' }, sourceBranch: 'main', workspaceId: 'w2' },
      { id: 'r2', name: 'tools', path: 'D:\\Coding\\tools', checks: [], sourceBranch: 'develop' },
      { id: 'r3', name: 'diary', path: 'D:\\Coding\\diary', checks: [], sourceBranch: 'main', workspaceId: 'w1' },
    ];
    const withMoves = seeded.map((r: any) => (r.id in repoWs ? (repoWs[r.id] ? { ...r, workspaceId: repoWs[r.id] } : (({ workspaceId: _w, ...rest }) => rest)(r)) : r));
    const all = location.search.includes('norepo') ? added : [...added, ...withMoves];
    return all.filter((r: any) => !ws || !r.workspaceId || r.workspaceId === ws);
  },
  setRepoWorkspace: async (a: any[]) => { repoWs[a[0]] = a[1] ?? null; return { id: a[0], name: 'tools', path: 'D:\\Coding\\tools', checks: [], sourceBranch: 'develop', ...(a[1] ? { workspaceId: a[1] } : {}) }; },
  signInGithubBrowser: async (a: any[]) => {
    const signal: AbortSignal | undefined = a[1];
    const hold = location.search.includes('browserhold');
    await new Promise<void>((res, rej) => {
      const t = setTimeout(res, hold ? 600000 : 1200);
      signal?.addEventListener('abort', () => { clearTimeout(t); rej(new DOMException('aborted', 'AbortError')); }, { once: true });
    });
    if (location.search.includes('browserfail')) throw new Error(JSON.stringify({ error: { code: 'sign_in_error', message: "Sign-in to GitHub wasn't finished in time." } }));
    return { login: 'ancoor-dev' };
  },
  rtkStatus: async () => ({ enabled: !location.search.includes('rtkoff'), version: '1.2.0' }),
  restructureBrief: async (a: any[]) => { await new Promise((r) => setTimeout(r, 600)); if (location.search.includes('restructure=fail')) throw new Error('No AI model is available for this right now. Check Providers, then try again. Your text is unchanged.'); const first = String(a[0]).split('\n').find((l) => l.trim() && !l.startsWith('##')) ?? 'Do the task'; return { text: '## Goal\n' + first.slice(0, 120) + '\n\n## Background\nAsked in the message that created this task.\n\n## Requirements\n- Add an Export button to the reports page\n- One row per invoice, comma separated, UTF-8\n- Keep the existing filters working\n\n## Constraints\nNo new dependencies.\n\n## Acceptance criteria\n- When I click Export a .csv file downloads and opens in a spreadsheet\n- [ ] Open question: which columns must the CSV have?' }; },
  gitBrowserLogin: async (a: any[]) => {
    const signal: AbortSignal | undefined = a[1];
    const hold = location.search.includes('browserhold');
    await new Promise<void>((res, rej) => {
      const t = setTimeout(res, hold ? 600000 : 900);
      signal?.addEventListener('abort', () => { clearTimeout(t); rej(new DOMException('aborted', 'AbortError')); }, { once: true });
    });
    if (location.search.includes('browserfail')) throw new Error(JSON.stringify({ error: { code: 'browser_failed', message: "Sign-in didn't finish. It may have been cancelled or timed out." } }));
    signedIn = true;
    return { ok: true };
  },
  gitLogin: async (a: any[]) => { await new Promise((r) => setTimeout(r, 500)); if (/wrong/i.test(String(a[0]?.password))) throw new Error(JSON.stringify({ error: { code: 'login_rejected', message: String(a[0]?.host) + " didn't accept that login." } })); signedIn = true; return { ok: true }; },
  inspectRepo: async (a: any[]) => { await new Promise((r) => setTimeout(r, 350)); const q = a[0] ?? {}; const text = String(q.url ?? q.path ?? ''); if (/missing/i.test(text)) throw new Error(JSON.stringify({ error: { code: 'bad_request', message: "We can't find that folder." } })); if (/bad/i.test(text) && q.path) throw new Error(JSON.stringify({ error: { code: 'bad_request', message: "This folder isn't a git repository yet. Run git init and make a first commit, then add it again, or paste a repository link instead." } })); if (q.url && !/^https:/i.test(text)) throw new Error(JSON.stringify({ error: { code: 'bad_request', message: "Use an https link." } })); if (/private/i.test(text) && !signedIn) throw new Error(JSON.stringify({ error: { code: 'needs_access', message: 'This repository needs access. Connect GitHub in Connections, or use a public link.', details: { host: (/^https:\/\/([^/]+)/i.exec(text)?.[1] ?? 'github.com').toLowerCase(), helper: !location.search.includes('nohelper') } } })); const name = text.replace(/[\\/]+$/, '').replace(/\.git$/, '').split(/[\\/]/).pop(); const many = /many/i.test(text); return { kind: q.url ? 'url' : 'folder', name, branches: many ? Array.from({ length: 14 }, (_, n) => (n === 0 ? 'main' : 'feature/area-' + n)) : ['main', 'develop', 'release/1.0', 'feature/login'], defaultBranch: 'main', ...(q.url ? { url: text } : { gitRoot: text }) }; },
  addRepoFrom: async (a: any[]) => { await new Promise((r) => setTimeout(r, 600)); const x = a[0]; if (x.sourceBranch === 'nope') throw new Error(JSON.stringify({ error: { code: 'bad_request', message: "The branch \"nope\" is not in this repository." } })); const repo = { id: 'n' + added.length, name: x.name || 'repo', path: x.path ?? 'C:\\Users\\you\\AppData\\Local\\JARVIS\\repos\\' + (x.name || 'repo'), checks: [], source: x.source, ...(x.url ? { url: x.url } : {}), sourceBranch: x.sourceBranch }; added.push(repo); return repo; },
  buildTask: async () => { await new Promise((r) => setTimeout(r, 300)); if (location.search.includes('branchgone')) throw new Error(JSON.stringify({ error: { code: 'dev_error', message: 'The source branch "hotfix" is not in this repository any more. Pick another source branch for it.' } })); return { devTaskId: 'abc123', status: 'working' }; },
  setSourceBranch: async (a: any[]) => ({ id: a[0], name: 'shop', path: 'D:\\Coding\\shop', checks: [], sourceBranch: a[1] }),
  repoMine: async (a: any[]) => {
    await new Promise((r) => setTimeout(r, 1500));
    const text = String(a[0]?.url ?? a[0]?.path ?? '');
    return { mine: /many/i.test(text) ? ['feature/area-3', 'feature/area-7'] : ['feature/login'] };
  },
  repoBranches: async () => ({ branches: ['main', 'develop'], mine: ['develop'], defaultBranch: 'main', sourceBranch: 'main', missing: false }),
  addDevRepo: async (a: any[]) => { await new Promise((r) => setTimeout(r, 250)); const path = String(a[0].path); if (/bad/i.test(path)) throw new Error(path + ' is not inside a git repository.'); const repo = { id: 'n' + added.length, name: a[0].name, path, checks: a[0].checks ?? [] }; added.push(repo); return repo; },
  integrationApps: () => [
    { id: 'gmail', name: 'Gmail', auth: 'google_oauth', blurb: 'Read and search email; drafts and sending always need your approval.' },
    { id: 'google-calendar', name: 'Google Calendar', auth: 'google_oauth', blurb: 'See your schedule; changes need your approval.' },
    { id: 'slack', name: 'Slack', auth: 'slack_oauth', blurb: 'Read channels; posting always needs your approval.' },
    { id: 'github', name: 'GitHub', auth: 'github_device', blurb: 'Choose the repositories JARVIS may work in. It pushes a branch and opens a pull request only after you approve.' },
  ],
  integrationAccounts: () => (location.search.includes('nogithub') ? (all: any[]) => all.filter((x) => x.app !== 'github') : (all: any[]) => all)([
    { id: 'a1', app: 'gmail', label: 'Rikoouu Gmail', kind: 'personal', enabled: true, status: 'connected', workspaceIds: ['w2'], externalAccount: 'ancoor@rikoouu.com' },
    { id: 'a2', app: 'gmail', label: 'Home Gmail', kind: 'personal', enabled: true, status: 'needs_sign_in' },
    { id: 'a3', app: 'slack', label: 'Rikoouu Slack', kind: 'work', enabled: true, status: 'connected', workspaceIds: ['w2'], externalAccount: 'ancoor @ Rikoouu' },
    { id: 'a4', app: 'github', label: 'Work GitHub', kind: 'work', enabled: true, status: 'connected', externalAccount: 'ancoor-dev' },
    { id: 'a6', app: 'github', label: 'Home GitHub', kind: 'personal', enabled: true, status: 'needs_sign_in' },
    { id: 'a5', app: 'google-calendar', label: 'Rikoouu Calendar', kind: 'work', enabled: true, status: 'error' },
  ]),
  googleClient: () => ({ configured: true, clientId: '300188527834-p7m3ssq47humjgajug5q3mmlpq4m0ija.apps.googleusercontent.com' }),
  slackClient: () => ({ configured: false }),
  webSearchStatus: () => webSearchFixture(),
  setWebSearchKey: () => { webKeyOn = true; return webSearchFixture(); },
  removeWebSearchKey: () => { webKeyOn = false; return webSearchFixture(); },
  githubClient: () => ({ configured: false }),
  githubRepos: () => [
    { fullName: 'acme/shop', private: true, defaultBranch: 'main', cloneUrl: '', description: 'The storefront', pushedAt: '', added: true },
    { fullName: 'acme/billing-service', private: true, defaultBranch: 'main', cloneUrl: '', description: 'Invoices and payments', pushedAt: '', added: false },
    { fullName: 'acme/infra', private: false, defaultBranch: 'main', cloneUrl: '', description: '', pushedAt: '', added: false },
  ],
  devTasks: () => devTasks,
  completeTask: (a: any[]) => { const t = tasks.find((x) => x.id === a[0]); if (t) { t.status = 'done'; t.confirmed = true; t.completedAt = new Date().toISOString(); t.completedHow = a[1]?.how ?? 'done_by_me'; } return t ?? {}; },
  deleteTask: (a: any[]) => { const i = tasks.findIndex((x) => x.id === a[0]); if (i >= 0) tasks.splice(i, 1); return {}; },
  updateTask: (a: any[]) => { const t = tasks.find((x) => x.id === a[0]); if (t) Object.assign(t, a[1]); return t ?? {}; },
  setTaskCompletion: (a: any[]) => { const t = tasks.find((x) => x.id === a[0]); if (t) Object.assign(t, { completedHow: a[1].how }); return t ?? {}; },
  reopenTask: (a: any[]) => { const t = tasks.find((x) => x.id === a[0]); if (t) { t.status = 'open'; delete t.completedAt; delete t.completedHow; if (a[1]?.draft) t.confirmed = false; } return {}; },
  setCalendarChanges: async () => ({ ok: true }),
  createTask: async (a: any[]) => ({ id: 'qa' + Date.now(), title: a[0].title, status: 'open', priority: a[0].priority ?? 'normal', recurrence: 'none', source: 'user', confirmed: true, createdAt: iso(0), ...(a[0].dueAt ? { dueAt: a[0].dueAt } : {}) }),
  // Like the real API: a workspace sees its own updates and the ones that belong to no workspace (n0).
  notifications: (a: any[]) => {
    const items = [
      { id: 'n0', kind: 'calendar_change', title: 'Moved: Design review', body: 'Now Fri 27 Nov, 3:00 PM; it was Fri 27 Nov, 2:00 PM. (Work calendar)', screen: 'today', silent: false, createdAt: iso(-0.1) },
      { id: 'n1', kind: 'task_drafts', title: '3 new task drafts from your messages', body: 'Review them in Tasks. Nothing happens until you accept one.', screen: 'tasks', workspaceId: 'w2', silent: false, createdAt: iso(-0.2) },
      { id: 'n2', kind: 'dev_task', title: 'Task #5a6b7c "Add retry to the uploader" is ready for you to review', screen: 'develop', workspaceId: 'w2', silent: false, createdAt: iso(-2) },
      { id: 'n3', kind: 'task_due', title: 'Due soon: Send the Q3 report', screen: 'tasks', workspaceId: 'w1', silent: true, createdAt: iso(-8), readAt: iso(-7) },
      { id: 'n4', kind: 'task_overdue', title: 'Overdue: Renew the passport', screen: 'tasks', workspaceId: 'w1', silent: false, createdAt: iso(-9) },
    ].filter((n) => !n.workspaceId || n.workspaceId === a[0]);
    return { unread: items.filter((n) => !(n as { readAt?: string }).readAt).length, calendarChanges: true, quiet: { enabled: true, start: '22:00', end: '07:00' }, items };
  },
  toolApprovals: () => [{ id: 'ap1', prompt: { action: 'Post to Slack', account: 'Rikoouu Slack', targets: ['#eng'], dataPreview: 'Deploy is done, thanks everyone!', untrustedSources: ['Gmail: Release approval'] } }],
  brief: () => ({ generatedAt: iso(0), tasks: { status: 'ok', data: location.search.includes('empty') ? { overdue: [], soon: [] } : location.search.includes('shot') ? { overdue: [], soon: [{ ...tasks[3], title: 'Make the daily streak missing-close lookup cutover-aware before promoting to production', category: null, priority: 'normal', dueAt: iso(3.5) }] } : { overdue: [{ ...tasks[3], dueAt: iso(-3) }, { ...tasks[1], dueAt: iso(-27) }], soon: [{ ...tasks[0], dueAt: iso(2) }, { ...tasks[4], dueAt: iso(9) }, { ...tasks[5], dueAt: iso(11), recurrence: 'weekly' }] } }, approvals: { status: 'ok', data: 1 }, ...extraBrief }),
  providerUsage: () => ({ days: 30, since: iso(-720), rows: [{ providerId: 'claude-code', modelId: 'opus', requests: 128, errors: 2, inputTokens: 210000, outputTokens: 54000, costUsd: 0, unpriced: 128, avgLatencyMs: 3400 }, { providerId: 'llamacpp', modelId: 'qwen3-4b', requests: 41, errors: 0, inputTokens: 30000, outputTokens: 9000, costUsd: 0, unpriced: 0, avgLatencyMs: 5200 }], perDay: [{ day: '2026-11-22', costUsd: 0, requests: 52 }, { day: '2026-11-21', costUsd: 0, requests: 80 }], totals: { requests: 169, errors: 2, costUsd: 0, unpriced: 128 }, limits: { maxDailyUsd: 5, maxMonthlyUsd: 50, monthSpentUsd: 12.4, todaySpentUsd: 4.7 }, connections: [{ id: 'c1', label: 'Claude Code 1', providerId: 'claude-code', enabled: true, healthy: true, quotaExhausted: false }, { id: 'c3', label: 'Gemini free', providerId: 'google-gemini', enabled: false, healthy: false, quotaExhausted: true }] }),
  backupStatus: () => ({ settings: { destination: 'E:\\JARVIS-backups', automatic: true, lastVerifiedAt: iso(-100) }, backups: [{ name: 'jarvis-20261122-100000.jbk', at: iso(-8), bytes: 4_200_000 }, { name: 'jarvis-20261121-100000.jbk', at: iso(-32), bytes: 4_100_000 }] }),
  remoteStatus: () => ({ enabled: !location.search.includes('remoteoff'), port: 4817, listening: true, webReady: true, devices: location.search.includes('nodevices') ? [] : [{ id: 'd1', name: 'Ancoor’s iPhone', createdAt: iso(-72), lastSeen: iso(-0.5) }, { id: 'd2', name: 'iPad', createdAt: iso(-400), lastSeen: null }] }),
  setRemoteAccess: () => ({ enabled: true, port: 4817, listening: true, webReady: true, devices: [] }),
  newPairingCode: () => ({ code: 'K7QM-3XNP', expiresAt: new Date(Date.now() + 5 * 60_000).toISOString() }),
  revokeDevice: () => undefined,
  researchList: () => ({ canSearch: false, reports: [{ id: 'rp1', question: 'How much is the Pro plan?', createdAt: iso(-24) }] }),
};

// The web search key card (Settings > Models): saving and removing flip the status, so the card can be clicked through in the preview.
let webKeyOn = false;
const webSearchFixture = () => ({ configured: webKeyOn, source: webKeyOn ? 'setting' : 'none', provider: 'brave' });

/** What a feature adds to the preview: its API methods, and the blocks it adds to the brief. */
export interface PreviewExtras { methods?: Record<string, (args: any[]) => unknown>; brief?: Record<string, unknown> }

export function previewApi(extras: PreviewExtras[] = []): Record<string, (...args: any[]) => Promise<unknown>> {
  Object.assign(fixtures, chatFixtures);
  fixtures['sendMessage'] = withCompaction(fixtures['sendMessage'] as never) as never;
  for (const x of extras) { Object.assign(fixtures, x.methods ?? {}); Object.assign(extraBrief, x.brief ?? {}); }
  return new Proxy({}, {
    // A chat turn is a stream (an async generator), not a promise.
    get: (_t, name: string) => (...args: any[]) => (name === 'sendMessage' && fixtures[name] ? fixtures[name]!(args) : Promise.resolve(fixtures[name] ? fixtures[name]!(args) : [])),
  }) as never;
}
