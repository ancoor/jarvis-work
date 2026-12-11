/**
 * The work edition's features list: no optional features. The export copies this file over features.list.ts.
 * It is typechecked, built and checked in a browser in the private repo (see scripts/work-variant-check.mjs) so it cannot rot.
 */
import type { Feature } from './features.ts';

export const FEATURES: readonly Feature[] = [];

/** The icon names features add to the shared set. */
export type FeatureIconName = never;
