/**
 * What the little counts on the navigation say. Zero shows nothing, large numbers are capped so a pill never outgrows its tile, and the
 * words (for a screen reader and for the tooltip) say what each number counts, so a bubble never has to be decoded by colour or icon.
 */
export const MAX_SHOWN = 99;

/** "3", "99", then "99+". */
export const countText = (n: number): string => (n > MAX_SHOWN ? `${MAX_SHOWN}+` : String(Math.max(0, Math.round(n))));

/** Whether a count is worth showing at all: zero (or less, or not a number) is never drawn. */
export const showCount = (n: number): boolean => Number.isFinite(n) && Math.round(n) > 0;

/** "Today, 3 meetings left today, 3 approved tasks open", for the row's accessible name and tooltip. */
export function navAriaLabel(label: string, parts: readonly string[], waiting = 0): string {
  return [label, ...parts, showCount(waiting) ? `${Math.round(waiting)} waiting` : ''].filter((p) => p !== '').join(', ');
}

/** The shortest honest form for a tight tile: "1" to "9", then "9+". The exact number stays in the tooltip and the accessible name. */
export const shortCount = (n: number): string => (n > 9 ? '9+' : String(Math.max(0, Math.round(n))));
