/**
 * Feature plug-ins: the one way an optional part of JARVIS joins the desktop app. A feature is an object with optional parts; the shared
 * code never names a feature, it only asks the list (features.list.ts, the single file that does) what each part contributes.
 * Removing a feature from that list removes it from the app: no navigation row, screen, route, Today pill, icon, API method or style is
 * left behind (the feature's folder under src/features/ can then be deleted).
 */
import type { ComponentType } from 'react';
import type { Api, Brief } from './api.ts';
import type { NavItem } from './nav.ts';
import type { PreviewExtras } from './preview-fixtures.ts';
import { FEATURES } from './features.list.ts';

export type { FeatureIconName } from './features.list.ts';

/** What every screen a feature adds receives from the shell. */
export interface FeatureScreenProps {
  api: Api;
  /** The tab inside the screen, when it has tabs. */
  tab: string | undefined;
  onTab(tab: string): void;
  /** Go to any screen or old id (see resolveScreen). */
  go(screen: string): void;
}

/** A count that waits for the owner on Today, next to Approvals. */
export interface TodayPill {
  key: string;
  label: string;
  /** What is shown in bold after the label ("3 due"). */
  value: string;
  /** Where it leads (a screen or an old id). */
  screen: string;
  /** Not offered in a Work workspace. */
  hideInWork?: boolean;
}

export interface Feature {
  id: string;
  /** Rows added to the navigation. */
  nav?: readonly NavItem[];
  /** The screens, by navigation id. */
  screens?: Readonly<Record<string, ComponentType<FeatureScreenProps>>>;
  /** Old ids (from notifications and links) and where they live now. */
  redirects?: Readonly<Record<string, { screen: string; tab?: string }>>;
  /** Line icons the feature adds (24x24 path data), by name. */
  icons?: Readonly<Record<string, string>>;
  /** Counts on Today, read from the blocks the feature adds to the brief. */
  todayPills?(brief: Brief): TodayPill[];
  /** Runs once before the first screen is drawn: loads the feature's styles and installs its API methods. */
  load?(): Promise<unknown>;
  /** Design preview only (preview.html): sample data and screens. */
  preview?: {
    fixtures?(): Promise<PreviewExtras>;
    /** Opens the preview on one of the feature's own places (from the query string). */
    place?(q: URLSearchParams): { screen: string; tab?: string } | undefined;
    /** Replaces a screen in the preview (for sample-data modes). */
    screens?: Readonly<Record<string, ComponentType<FeatureScreenProps & { query: URLSearchParams }>>>;
  };
}

export const featureNav = (features: readonly Feature[] = FEATURES): NavItem[] => features.flatMap((f) => [...(f.nav ?? [])]);

export const featureRedirects = (features: readonly Feature[] = FEATURES): Record<string, { screen: string; tab?: string }> =>
  Object.assign({}, ...features.map((f) => f.redirects ?? {})) as Record<string, { screen: string; tab?: string }>;

/** The screen a feature supplies for a navigation id, if any. */
export const featureScreen = (id: string, features: readonly Feature[] = FEATURES): ComponentType<FeatureScreenProps> | undefined => {
  for (const f of features) { const s = f.screens?.[id]; if (s) return s; }
  return undefined;
};

export const featureIcons = (features: readonly Feature[] = FEATURES): Record<string, string> =>
  Object.assign({}, ...features.map((f) => f.icons ?? {})) as Record<string, string>;

export function todayPills(brief: Brief | null, features: readonly Feature[] = FEATURES): TodayPill[] {
  return brief ? features.flatMap((f) => f.todayPills?.(brief) ?? []) : [];
}

/** Runs every feature's load step (the app entry points wait for it before drawing). */
export const loadFeatures = (features: readonly Feature[] = FEATURES): Promise<unknown[]> => Promise.all(features.map((f) => f.load?.()));

/** Design preview: the sample data features add (their API methods and brief blocks). */
export const previewExtras = async (features: readonly Feature[] = FEATURES): Promise<PreviewExtras[]> =>
  (await Promise.all(features.map((f) => f.preview?.fixtures?.()))).filter((x): x is PreviewExtras => x !== undefined);

/** Design preview: the place a feature's own query (?screen=...) opens, if it is one. */
export const previewPlace = (q: URLSearchParams, features: readonly Feature[] = FEATURES): { screen: string; tab?: string } | undefined => {
  for (const f of features) { const p = f.preview?.place?.(q); if (p) return p; }
  return undefined;
};

/** Design preview: the screen to draw for a navigation id a feature owns (its preview version first). */
export const previewScreen = (id: string, features: readonly Feature[] = FEATURES): ComponentType<FeatureScreenProps & { query: URLSearchParams }> | undefined => {
  for (const f of features) { const s = (f.preview?.screens?.[id] ?? f.screens?.[id]) as ComponentType<FeatureScreenProps & { query: URLSearchParams }> | undefined; if (s) return s; }
  return undefined;
};
