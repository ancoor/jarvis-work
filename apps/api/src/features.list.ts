/**
 * The work edition's features list: no optional features. The export copies this file over features.list.ts.
 * It is typechecked and tested in the private repo (see scripts/work-variant-check.mjs) so it cannot rot.
 */
import type { Feature } from './features.ts';

export const FEATURES: readonly Feature[] = [];

/** The fields features add to Services, and the purposes they add to the model router. */
export type FeatureServices = Record<never, never>;
export type FeaturePurpose = never;
