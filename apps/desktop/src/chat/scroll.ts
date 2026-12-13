/** The arithmetic of keeping the transcript where the owner is looking. Pure numbers so it can be tested without a browser. */

/** Distance from the bottom edge of the content to the bottom of the viewport. */
export const distanceFromBottom = (scrollHeight: number, scrollTop: number, clientHeight: number): number => scrollHeight - scrollTop - clientHeight;

/** Remember how far the viewport top is from the content bottom, before older rows are added above. */
export const anchorOf = (scrollHeight: number, scrollTop: number): number => scrollHeight - scrollTop;

/** The scrollTop that puts the same row back under the owner's eyes after rows were added above. */
export const topAfterPrepend = (anchor: number, scrollHeight: number): number => scrollHeight - anchor;

/** New content follows along only when the owner was already (nearly) at the bottom. */
export const STICK_PX = 80;
export const isStuck = (distance: number): boolean => distance <= STICK_PX;

/** Far enough above the bottom that a "jump to the newest" pill is worth showing. */
export const AWAY_PX = 240;
export const isAway = (distance: number): boolean => distance > AWAY_PX;
