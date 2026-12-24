# The board's look (`.align52/kit.css`)

Link `<link rel="stylesheet" href=".align52/kit.css">` in `<head>` (or `kit.css` / `../.align52/kit.css`). Align52 attaches `kit.css` automatically when you run `align52 show` — do not copy it.

A still shows HTML, inline `<svg>`, and `<img>` using embedded `data:` URLs (PNG, JPEG, GIF, WebP, AVIF, BMP) or files named alongside the page (`align52 show page.html chart.png`). Never use `<img src="data:image/svg+xml,…">` (write inline `<svg>` instead) and never load external URLs.

Classes:
- Layout & reason: `section`, `h2`, `.why` (one-line reason), `.band`
- Options: `.opts`, `.opt`, `.chosen`, `.tag`, `.crit`, `.pip.ok|warn|no`
- Case grid: `.cases`, `th.chosen`, `td.chosen`, `.days`, `.day.on|today`, `.num.warn`
- Flow: `.flow`, `.step`, `.step.loop`, `.arrow`
- Schema: `.schema`, `.entity`, `.link`
- Screens: `.states`, `.phone`, `.sub`, `.row`, `.row.done`, `.meta`, `.chk.on`

Examples are in `forms/`.
