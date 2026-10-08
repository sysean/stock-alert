# Dashboard design spec

Applying **High-performance HMI** (ISA-101 style exception-first monitoring) in **contemporary revival** mode, via the `aesthetic-application` skill (aesthetic-frontend-skills @ 2ac538a). Platform: local web page, light + dark, desktop first, usable at phone width.

Why this aesthetic: the product is a monitor. The page should stay calm and grey, and spend colour only on state. The core module is the HMI "setpoint / actual / deviation" triple: alert level / current price / distance to the level, drawn as a ruler per stock.

## Tokens

| Role | Light | Dark |
| --- | --- | --- |
| `--bg-console` | `#E4E8EB` | `#12171B` |
| `--surface-panel` | `#F3F5F6` | `#1A2128` |
| `--surface-muted` | `#D5DBE0` | `#232C34` |
| `--text-primary` | `#161D23` | `#E6EBEF` |
| `--text-secondary` | `#46525D` | `#B4BFC9` |
| `--text-tertiary` | `#5B6772` | `#8D99A5` |
| `--rule` / `--rule-soft` | `#B8C0C7` / `#CDD3D8` | `#333F49` / `#283139` |
| `--state-critical` (fired, error) | `#B8232A` | `#FF6B66` |
| `--state-warning` (near trigger, stale) | `#965200` | `#F0A93B` |
| `--state-selected` (focus, open row) | `#1D5BBF` | `#6FA3FF` |
| `--state-normal` (ok lamp) | `#226A40` | `#4CC38A` |
| `--price-up` / `--price-down` | `#BC2B25` / `#17703F` | `#FF6B63` / `#3DC98A` |

- Type: system CJK sans (PingFang SC / Hiragino / YaHei) with `tabular-nums`; values 600 weight and larger than labels; labels 12-13px; no expressive display type.
- Shape: 2px radius, 1px rules, compact rectangular controls (no pills).
- Motion: linear 300-400ms for value changes only (needle, price tint); nothing decorative; all disabled under `prefers-reduced-motion`.
- Spacing: 4px unit; dense, overview-first.

## Semantics

- "Near trigger" = nearest live level within 1% of the price (amber rail + label).
- "Fired" is a count, not an alarm state: rows show a neutral "今日触发 N 次" (events since local midnight) with no colour rail; the alarm rail's "今日触发" counter carries the red accent. Errors also show in the alarm rail.
- Colour is never the only signal: every state also has a text label.
- Up/down price colours follow the A-share convention (red up, green down) and always come with a sign; they are not alarm colours.

## Cultural markers

Include: alarm rail with counters, setpoint/actual/deviation per row, ruled table rows, status lamps, persistent status bar with refresh time.
Avoid: glow/glass/sci-fi chrome, decorative status colours, pill-shaped SaaS components.

## Flags

- WCAG AA: all text pairs above are >= 4.5:1 on `--bg-console` and `--surface-panel` (checked). Price-down green on light is 4.97:1 on the console background.
- Red up / red alarm share a hue by market convention; they are separated by labels and by position (rail vs. number).
- Reduced motion: no information depends on animation.
