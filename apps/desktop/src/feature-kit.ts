/**
 * Helpers a feature uses to describe itself (see features.ts). A leaf module: it imports nothing from the app, so a feature can load
 * it while the feature list is still being built.
 */
import { lazy, type ComponentType, type LazyExoticComponent } from 'react';

/** A screen that is loaded the first time it is shown (its code is not part of the first load, and nothing imports it until then). */
export function lazyScreen<P>(load: () => Promise<ComponentType<P>>): LazyExoticComponent<ComponentType<P>> {
  return lazy(async () => ({ default: await load() }));
}
