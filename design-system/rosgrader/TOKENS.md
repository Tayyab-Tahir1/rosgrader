# ROSGrader design tokens — implemented system

`MASTER.md` in this folder is the raw `/ui-ux-pro-max --design-system --persist` output (dials: density 8,
motion 3, variance 4). It was treated as input, not gospel. This file records what the app actually implements
(`apps/web/src/app/globals.css`) and where it deliberately departs from MASTER.md.

## Direction
**Precision engineering console** — Swiss/International, grid-aligned, dense but calm. Light theme first, with a
real dark theme (both designed, both AA). Neutral graphite/paper surfaces and one confident accent. Boldness is
spent in one place: the segmented auto-check meter and status system; everything else stays quiet.

## Three layers (CSS custom properties)
| Layer | Prefix / examples | Rule |
|---|---|---|
| 1. Primitive | `--p-graphite-*`, `--p-ultramarine-*`, `--p-green-*` … `--p-radius-*`, `--p-duration-*` | Raw values. Never referenced by components. |
| 2. Semantic | `--bg --surface --sunken --raised --ink --ink-2 --ink-3 --rule --rule-strong --accent --focus --danger`, `--status-<name>` + `--status-<name>-bg`, `--code-*` | Meaning. Re-mapped under `.dark`. |
| 3. Component | `--row-h --row-h-dense --bar-h --nav-w --chip-h --chip-radius --control-h --control-radius --panel-radius --dialog-radius --meter-*` | Per-component knobs. |

Tailwind 4 utilities are generated from the semantic layer via `@theme inline` (`bg-surface`, `text-ink-2`,
`bg-pass-bg text-pass`, …). shadcn/ui's names (`background`, `primary`, `muted`, `ring`, …) are aliased onto the
same semantic tokens so vendored components pick up the theme.

## Status tokens (used everywhere)
`pass` · `fail` · `warn` · `needs-human` · `late` · `extension` · `submitted` · `missing` · `graded` ·
`in-progress`. Each has a foreground + tinted background in both themes and is always paired with an icon and a
text label (`<StatusChip/>`), never colour alone. Contrast of every fg/bg pair was checked ≥ 4.5:1 (light and dark).

## Type
IBM Plex Sans (400/500/600) + IBM Plex Mono (400/500) via `next/font`. Base UI text 14px, dense table text 13px,
page titles 20px, tabular numerals in tables, mono for codes, paths, counts.

## Deviations from MASTER.md (and why)
| MASTER.md | Implemented | Why |
|---|---|---|
| Inter / Inter | IBM Plex Sans + Plex Mono | Brief asks for a sans+mono pairing with character; Plex reads as engineering tooling and has a true mono for code/paths. |
| Blue `#2563EB` primary + orange `#F97316` CTA | One ultramarine accent (`#2A3FD1` light / `#8C9BFF` dark) | One confident accent; orange would collide with the `late` status. |
| Slate `#F8FAFC` background | Graphite/paper neutrals (`#F4F5F6`, white surfaces, `#16191D` ink) | Neutral, cooler, calmer for long grading sessions. |
| Page pattern "Hero + Features + CTA" | App shell: top bar, role nav, dense tables, 3-pane review workspace | MASTER matched a marketing template; this is an internal console. |
| Cards with shadow-md and hover lift | Hairline rules, 3–8px radii, no hover lifts | Grid-aligned Swiss structure; layout-shifting hovers are an anti-pattern in MASTER's own list. |
| Spacing tokens (density 8) | Kept in spirit: 32–36px rows, 8/12/16/20px paddings | Dense dashboard, as dialled. |
| Checklist (focus rings, reduced motion, no emoji, cursor-pointer, AA) | Implemented globally in `globals.css` base layer | — |

## Logo
Hand-authored SVG (`apps/web/src/components/brand/Logo.tsx`): a wheel with a check inside and a dashed odometry
arc ending at the robot's pose. The logo/icon/CIP generators were not run (they need a Gemini key).
