/**
 * Integration accounts (Phase 5, P5-02): the owner's connections to apps like
 * Gmail and Slack, several per app, each tagged work or personal. This module
 * validates and stores the account records; signing in (OAuth, P5-03) and
 * credentials are separate. Pairing and eligibility live in gateway.ts.
 */
import type { AccountKind, AccountStatus, IntegrationAccount } from './gateway.ts';

export interface IntegrationApp {
  id: string;
  name: string;
  /** How the owner signs in. */
  auth: 'google_oauth' | 'slack_oauth' | 'github_device';
  /** What it can do, for the Connections screen. */
  blurb: string;
}

export const INTEGRATION_APPS: readonly IntegrationApp[] = [
  { id: 'gmail', name: 'Gmail', auth: 'google_oauth', blurb: 'Read and search email; drafts and sending always need your approval.' },
  { id: 'google-calendar', name: 'Google Calendar', auth: 'google_oauth', blurb: 'See your schedule; changes need your approval.' },
  { id: 'slack', name: 'Slack', auth: 'slack_oauth', blurb: 'Read channels; posting always needs your approval.' },
  { id: 'github', name: 'GitHub', auth: 'github_device', blurb: 'Choose the repositories JARVIS may work in. It pushes a branch and opens a pull request only after you approve.' },
];

export interface AccountPatch {
  label?: string;
  enabled?: boolean;
  kind?: AccountKind;
  /** null = back to the default work/personal pairing. */
  workspaceIds?: string[] | null;
  status?: AccountStatus;
  externalAccount?: string | null;
}

export interface AccountRepo {
  list(userId: string): Promise<IntegrationAccount[]>;
  insert(userId: string, account: Omit<IntegrationAccount, 'id'>): Promise<string>;
  update(userId: string, id: string, patch: AccountPatch): Promise<boolean>;
  remove(userId: string, id: string): Promise<boolean>;
}

export class AccountError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'AccountError';
    this.status = status;
  }
}

const KINDS: readonly AccountKind[] = ['work', 'personal'];
const MAX_LABEL = 80;

function checkLabel(label: unknown): string {
  if (typeof label !== 'string' || !label.trim()) throw new AccountError(400, 'Give the account a name, like "Work Gmail".');
  if (label.trim().length > MAX_LABEL) throw new AccountError(400, `The name is too long (max ${MAX_LABEL} characters).`);
  return label.trim();
}
function checkKind(kind: unknown): AccountKind {
  if (!KINDS.includes(kind as AccountKind)) throw new AccountError(400, 'Choose work or personal.');
  return kind as AccountKind;
}
function checkWorkspaces(v: unknown): string[] | null | undefined {
  if (v === undefined || v === null) return v;
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !x)) throw new AccountError(400, 'workspaceIds must be a list of workspace ids.');
  return v as string[];
}

export class AccountService {
  readonly #repo: AccountRepo;
  constructor(repo: AccountRepo) {
    this.#repo = repo;
  }

  list(userId: string): Promise<IntegrationAccount[]> {
    return this.#repo.list(userId);
  }

  async create(userId: string, input: { app: string; label: string; kind: AccountKind; workspaceIds?: string[] }): Promise<{ id: string }> {
    if (!INTEGRATION_APPS.some((a) => a.id === input.app)) throw new AccountError(400, `Unknown app "${input.app}".`);
    const label = checkLabel(input.label);
    const kind = checkKind(input.kind);
    const workspaceIds = checkWorkspaces(input.workspaceIds);
    const existing = await this.#repo.list(userId);
    if (existing.some((a) => a.app === input.app && a.label.toLowerCase() === label.toLowerCase())) {
      throw new AccountError(409, `You already have a ${input.app} account called "${label}". Use a different name so work and personal stay distinct.`);
    }
    const id = await this.#repo.insert(userId, {
      app: input.app, label, kind, enabled: true, status: 'needs_sign_in', ...(workspaceIds ? { workspaceIds } : {}),
    });
    return { id };
  }

  async update(userId: string, id: string, patch: { label?: string; enabled?: boolean; kind?: AccountKind; workspaceIds?: string[] | null }): Promise<void> {
    const clean: AccountPatch = {};
    if (patch.label !== undefined) clean.label = checkLabel(patch.label);
    if (patch.enabled !== undefined) {
      if (typeof patch.enabled !== 'boolean') throw new AccountError(400, 'enabled must be true or false.');
      clean.enabled = patch.enabled;
    }
    if (patch.kind !== undefined) clean.kind = checkKind(patch.kind);
    if (patch.workspaceIds !== undefined) clean.workspaceIds = checkWorkspaces(patch.workspaceIds) ?? null;
    if (!(await this.#repo.update(userId, id, clean))) throw new AccountError(404, 'No such account.');
  }

  /** Used by the sign-in flow, not by the owner directly. */
  async setStatus(userId: string, id: string, status: AccountStatus): Promise<void> {
    if (!(await this.#repo.update(userId, id, { status }))) throw new AccountError(404, 'No such account.');
  }

  async remove(userId: string, id: string): Promise<void> {
    if (!(await this.#repo.remove(userId, id))) throw new AccountError(404, 'No such account.');
  }
}
