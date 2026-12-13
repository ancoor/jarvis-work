# JARVIS design standard

JARVIS is not a normal app. It is a personal operating system the owner lives in all day, and it should feel like the interface of
something intelligent, calm and exact: **a cockpit, not a form**. Everything below is a requirement for any design, design review or
UI change. A design that meets the spec but fails this standard is not finished.

## The bar

Judge every screen against the best in class, not against "fine":

- **Linear, Raycast, Arc, Superhuman** for speed, density, keyboard-first, and the feeling that every pixel was decided.
- **Fantastical, Cron/Notion Calendar, Sunsama, Motion** for calendar and day-planning: time as the organising idea, never a spreadsheet.
- **Things 3, Todoist, Linear issues** for tasks: a task is an object you can feel, not a line of text.
- **Apple visionOS / Vision Pro, Tesla UI, sci-fi HUDs done with restraint** for the futuristic part: depth, soft light, glass, live state.
- **Vercel / Stripe dashboards** for typography, spacing and quiet confidence.

If a screen would look out of place next to these, it is not done.

## What "futuristic and modern" means here (and what it does not)

It is **restraint plus intelligence**, not decoration.

1. **Ambient awareness.** The screen knows what time it is, what matters next, and says so: "Next: Dev Sync in 25 min", a calm "now" marker, a quiet "all done". Information is already interpreted, not dumped.
2. **One glance, one idea per area.** Each region answers a single question ("what is my day?", "what is overdue?"). If you must read to understand, redesign.
3. **Depth and light, sparingly.** Layered surfaces (background < card < raised), a soft accent glow only on what is live or primary (the current event, the focused control, the primary action). Never glow everything.
4. **Precision.** A strict 4/8 px grid, consistent radii, optical alignment, tabular numerals for times and counts. Controls on one row share a baseline and a height.
5. **Motion with meaning.** Short (120-200 ms), eased, purposeful: state changes, arrivals, completion. Always honour `prefers-reduced-motion`. No idle animation for its own sake.
6. **Keyboard and command first.** Every frequent action has a shortcut and appears in a command surface; the mouse is optional.
7. **Adaptive, not just responsive.** Layout follows the width of the content area (container queries), density follows the amount of content, and the most important thing moves up when it matters (overdue first).
8. **Honest states.** Loading, empty, error, offline, partial: each is designed, calm, and says what to do next.

## Hard rules

- **One control, one place.** Never two buttons that do almost the same thing (for example two "Refresh"). If two things refresh, there is one refresh and it says what it refreshes, or it is automatic.
- **A header row is one row.** Controls in a toolbar share a height (44 px touch target, 36 px visual minimum on dense desktop rows), a baseline and a gap; groups are separated by space, not by wrapping. A toolbar that wraps into a staircase is a defect.
- **Objects look like objects.** A task, an event, a person, a repository is a bounded thing with a clear affordance (a checkbox, a chip, an icon), never a bare line of text.
- **Show only what has content.** No empty hours, empty columns, empty sections or "None" headings. Collapse emptiness; summarise it in one quiet line.
- **Hierarchy has three levels at most** on one screen: the thing you came for, supporting detail, and chrome. If everything is bold, nothing is.
- **Colour is never the only signal.** Pair it with an icon, a word, or a shape. Contrast meets WCAG 2.2 AA on the real surface (text 4.5:1, UI 3:1); tinted fills are checked, not assumed.
- **Touch targets 44 px**, visible focus ring (`--ring`), logical tab order, real buttons and labels, correct roles, no keyboard traps.
- **Tokens only.** Colours, radii, spacing, type sizes come from `tokens.css`. A new value is added as a token first.
- **No collisions in names.** A CSS class must not reuse another component's class name (a chip called `today` once collapsed itself because the Today screen's `.today` is a size container). Prefix by component.
- **Copy is plain, short and human.** Say what happened and what to do, no jargon, no "N/A".

## Process (mandatory)

1. **Look at pixels.** A designer or reviewer must be given real screenshots of the current state (the preview harness in `apps/desktop/src/preview.tsx`, `?screen=...`, rendered with headless Edge) and must read them. A spec written from a description alone is a draft, not a design.
2. **Critique before proposing.** List what is wrong in the screenshot against this standard (alignment, duplication, hierarchy, density, states), then design.
3. **Design for the real window.** The owner's window is about 1105 px wide with a 230 px sidebar, so the content area is about 840 px. Design that width first, then wide and phone.
4. **Specify exactly.** Sizes, spacing, token names, states (default, hover, focus, active, disabled, loading, empty, error), copy text, keyboard behaviour, and motion.
5. **Review the rendered result, not the spec.** After building, render again and have an independent critic score it against the checklist below with the new screenshots. Fix, re-render, repeat until nothing at "must fix".
6. **Record what was not seen.** Anything not verified on the real app goes in `docs/roadmap/PENDING-VERIFICATION.md`.

## Review checklist (score each: pass / fix)

- Alignment: shared baselines, edges, gaps; nothing floats; no wrapping staircase.
- Duplication: no repeated or near-identical controls or labels.
- Hierarchy: the main thing is obvious in two seconds; at most three levels.
- Density: nothing empty takes space; nothing important is hidden; fits one glance at 840 px.
- Objects: every entity reads as an object with an affordance.
- States: loading, empty, error, partial, offline are designed.
- Colour and contrast: AA on real surfaces; colour never alone; accents used sparingly.
- Motion: purposeful, short, reduced-motion safe.
- Keyboard and screen reader: reachable, named, ordered.
- Futuristic feel: depth, restraint, ambient awareness, precision; looks at home next to the references above.

## Known failures to never repeat

- Continuous 24-hour calendar grid with empty hours (fixed: compressed timeline).
- A task drawn as a line of plain muted text (fixed: task row with checkbox and chips).
- Two "Refresh" buttons on different baselines in the Today header (fixed by the design review in this standard's first use).
- A class name reused across components that collapsed a chip to zero width.
- Approving a design from a description, without anyone looking at the rendered screen.

## Interaction testing (required)
Looking at a still screenshot is not enough for anything that opens, expands, moves or reacts (menus, popovers, toasts, drawers, dialogs). Every component that is added or changed gets its interactions run in a real browser with `node apps/desktop/scripts/ui-check.mjs` (preview server up): it clicks like a person and checks that what opens is visible, not clipped by a parent (`overflow: hidden` is the usual cause), not covered, inside the window, closes on Escape, and does not push the page sideways at 840 and 390 px. Add a check to that script for each new interactive component, and prove the check fails on the broken version before relying on it. A feature is not done until this passes.
