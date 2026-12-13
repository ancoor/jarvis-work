/**
 * Feature plug-ins: the one way an optional part of JARVIS joins the API. A feature is an object with optional parts; the shared
 * code never names a feature, it only asks the list (features.list.ts, the single file that does) what each part contributes.
 * Removing a feature from that list removes it from the API: no routes, services, purposes, nudges, brief sections,
 * export tables, capability rows, memory categories or settings are left behind.
 */
import type { MasterKeyProvider } from '@jarvis/secrets';
import type { Database } from '@jarvis/database';
import type { ExportExtra, ExportOptions } from '@jarvis/backup';
import type { ExtraFeatureDef } from '@jarvis/capability';
import type { MemoryCategoryDef } from '@jarvis/memory';
import type { NudgeSource } from '@jarvis/notifications';
import type { App } from './http.ts';
import type { AiCaller, GenerateFor, GenerateInput, PurposeDef, PurposeTable, Purpose, Who } from './ai-call.ts';
import type { Services, Store } from './services.ts';
import type { WebSearchKey } from './web-search-key.ts';
import { CORE_PURPOSES } from './ai-call.ts';
import { FEATURES } from './features.list.ts';
import type { FeatureServices } from './features.list.ts';

/** What a feature may use from the core while it is built (server.ts creates all of these before any feature). */
export interface FeatureContext {
  env: NodeJS.ProcessEnv;
  db: Database;
  store: Store;
  master: MasterKeyProvider;
  ai: AiCaller;
  generateFor: GenerateFor;
  /** Background callers want text or nothing: no answer means the feature simply does not run. */
  textFor: (purpose: Purpose, who: Who, gen: GenerateInput) => Promise<{ text: string; modelId: string } | undefined>;
  webSearchKey: WebSearchKey;
  /** The owner's time zone for this user (falls back to the server's). */
  ownerTimeZone: (userId: string) => Promise<string>;
}

/** One block of the morning brief a feature adds; it appears under `key` and fails on its own. */
export interface BriefSection {
  key: string;
  load(s: Services, userId: string): Promise<unknown>;
}

/** What building a feature gives back. */
export interface FeatureBuild {
  /** Fields added to Services. */
  services: Partial<FeatureServices>;
  /** Checks the nudge scheduler runs every minute. */
  nudges?: readonly NudgeSource[];
}

export interface Feature {
  id: string;
  /** Creates the feature's services from the core ones. */
  build?(ctx: FeatureContext): FeatureBuild;
  /** Registers the feature's HTTP routes (reads its services from `s`). */
  routes?(app: App, s: Services): void;
  /** Model purposes the feature calls (see ai-call.ts). */
  purposes?: Readonly<Record<string, PurposeDef>>;
  /** Rows the feature adds to capability coverage. */
  capabilityRows?: readonly ExtraFeatureDef[];
  /** Runtime facts the feature needs for its capability rows (the 'ready' requirement), read from the environment. */
  ready?(env: NodeJS.ProcessEnv): Record<string, boolean>;
  /** Blocks added to the morning brief. */
  briefSections?: readonly BriefSection[];
  /** Tables added to the full data export, and folders the feature writes from them. */
  exportTables?: readonly string[];
  exportExtras?: readonly ExportExtra[];
  /** Workspace kinds the feature adds (the core ones are personal, company, research and custom). */
  workspaceTypes?: readonly string[];
  /** Categories added to what memory keeps. */
  memoryCategories?: readonly MemoryCategoryDef[];
  /** Fills the feature's own reference data after migrations (nothing needs to run when the feature is absent). */
  seed?(client: { query(sql: string, params?: unknown[]): Promise<unknown> }): Promise<void>;
}

/** Every purpose this process knows: the core ones and each feature's. */
export function purposeTable(features: readonly Feature[] = FEATURES): PurposeTable {
  return Object.assign({}, CORE_PURPOSES, ...features.map((f) => f.purposes ?? {})) as PurposeTable;
}

export const strictPurposes = (table: PurposeTable): string[] => Object.entries(table).filter(([, p]) => p.strict).map(([id]) => id);

export function capabilityRows(features: readonly Feature[] = FEATURES): ExtraFeatureDef[] {
  return features.flatMap((f) => [...(f.capabilityRows ?? [])]);
}

export function readyFacts(env: NodeJS.ProcessEnv, features: readonly Feature[] = FEATURES): Record<string, boolean> {
  return Object.assign({}, ...features.map((f) => f.ready?.(env) ?? {})) as Record<string, boolean>;
}

/** The kinds of workspace that can be created, in the order they are listed in errors. */
export function workspaceTypes(features: readonly Feature[] = FEATURES): string[] {
  return ['personal', 'company', ...features.flatMap((f) => [...(f.workspaceTypes ?? [])]), 'research', 'custom'];
}

export function briefSections(features: readonly Feature[] = FEATURES): BriefSection[] {
  return features.flatMap((f) => [...(f.briefSections ?? [])]);
}

export function exportOptions(features: readonly Feature[] = FEATURES): ExportOptions {
  return { tables: features.flatMap((f) => [...(f.exportTables ?? [])]), extras: features.flatMap((f) => [...(f.exportExtras ?? [])]) };
}

export function memoryCategories(features: readonly Feature[] = FEATURES): MemoryCategoryDef[] {
  return features.flatMap((f) => [...(f.memoryCategories ?? [])]);
}

export function registerFeatureRoutes(app: App, s: Services, features: readonly Feature[] = FEATURES): void {
  for (const f of features) f.routes?.(app, s);
}

/** Builds every feature, in list order. A feature may read the services of the ones before it only through Services. */
export function buildFeatures(ctx: FeatureContext, features: readonly Feature[] = FEATURES): { services: Partial<FeatureServices>; nudges: NudgeSource[] } {
  const services: Partial<FeatureServices> = {};
  const nudges: NudgeSource[] = [];
  for (const f of features) {
    const built = f.build?.(ctx);
    if (!built) continue;
    Object.assign(services, built.services);
    nudges.push(...(built.nudges ?? []));
  }
  return { services, nudges };
}
