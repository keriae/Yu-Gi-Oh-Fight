# Native fullscreen geometry

`mac-client.css` uses the logical coordinates in
`clients/unity/Assets/Scripts/YuGiOhFight/Client/UI/Client/FightClient.cs` and the Home,
Decks, Settings/SettingsViewport, Collection, and Academy partial classes.
The browser drawable always uses the native fullscreen layout. Entering the
browser's Fullscreen API changes the physical drawable, not the layout mode.

For physical drawable width `vw` and height `vh`:

```text
effective = min(vw, vh * 16 / 9)
template = effective < 1600 ? 1280 : effective >= 2400 ? 2560 : 1920
W = max(template, template * 9 / 16 * vw / vh)
H = W * vh / vw
scale = min(vw / W, vh / H)
compact = W < 1600
large = W >= 2400
```

`fitClientStage` supplies `--cw`, `--ch`, `--stage-scale`, and `data-density`.
CSS derives header/footer/gap/body geometry. Native density values are:

| Density | Header | Footer | Gap | Home body top | Other body top |
|---|---:|---:|---:|---:|---:|
| compact | 88 | 32 | 16 | 99 | 104 |
| normal | 120 | 48 | 24 | 136 | 144 |
| large | 104 | 36 | 24 | 120 | 128 |

```text
BodyWidth = W - 2 * Gap
BodyHeight = H - BodyTop - Footer - Gap
```

## Home

```text
side = compact ? 340 : 504
main = BodyWidth - side - Gap
cardW = (main - 2 * Gap) / 3
caption = compact ? 78 : 94
naturalCardH = min(cardW * 9 / 16 + caption + 1, BodyHeight * .45)
heroH = min(large ? 780 : compact ? 330 : 600,
            main / (2736 / 1040), BodyHeight - 3 * Gap - naturalCardH)
cardH = max(naturalCardH,
            min(BodyHeight - heroH - 3 * Gap, cardW * .75 + caption + 1))
homeY = min(2 * Gap, max(0, (BodyHeight - heroH - Gap - cardH) / 2))
sidebarH = heroH + Gap + cardH
```

The sidebar owns a scroll area. Its lower shortcuts may require scrolling at
720p, as in the native client. The feature, three exploration tiles, and their
caption boxes fit above the footer.

## Decks and Academy

Decks: groups `150/200`, preview `294/360`, grid starts at body y=124.
Academy: preview `300/368`, directory starts at body y=64, preview at y=56.
Both use `3/4/6` columns for compact/normal/large and 16-pixel gaps:

```text
cellW = (gridWidth - 16 * (columns - 1)) / columns
coverH = cellW * .75
cellH = coverH + 148
```

`grid-auto-rows`, tile height, and minimum tile height all use `cellH`.
The cover and caption have explicit positions. Image loading and the HTML
button's zero intrinsic minimum therefore cannot collapse the grid into strips.
Native workspaces use their inner scrollers; the outer page has no scrollbar
gutter, which would otherwise subtract width from authored columns.

Academy preview reserves 132 pixels beneath its reader (an 8-pixel gap and
124-pixel action surface). Native code moves a heading plus fixed-hand cards
below the initial viewport when the viewport edge would cut through that group;
the corresponding browser measurement belongs in `fitClientStage`.

## Settings

Sidebar `196/232`, heading `80/92`, outer inset `24/32`, actions 80 pixels.
Workspace form width is capped at 1080 pixels (1480 for advanced AI panes).
Standard reader width is at most 904; AI connection reader at most 944.
The reader begins at heading+12 and ends 12 pixels before the action surface.
Reset/cancel/save widths are 170/180/208, with 48-pixel button heights.

## Collection

Tabs start at y=12. Mate directory starts at y=76 with:

```text
browserW = BodyWidth * .48
previewW = BodyWidth - browserW - Gap
panelH = BodyHeight - 76
```

Appearance scope starts at y=76, directory at y=136:

```text
categoryW = compact ? 152 : 180
previewW = min(880, BodyWidth * .31)
browserW = BodyWidth - categoryW - previewW - 2 * Gap
panelH = BodyHeight - 136 - 84
```

The 68-pixel apply bar starts at `BodyHeight-68`, leaving 16 pixels between
directory and bar. Cancel/apply are 140/160 pixels wide and 44 pixels high.
The directory heading starts at 10, search at 56, grid at 110. JS supplies
`--collection-columns` to the `data-category` workspace:

```text
gap = mate ? 12 : 10
columns = max(2, round((browserW - 32 + gap) / (168 + gap)),
                 ceil((browserW - 32 + gap) / (190 + gap)))
cellW = (browserW - 32 - gap * (columns - 1)) / columns
artH = mate ? cellW
            : min(protector ? cellW * 1.43 : cellW, max(84, panelH - 190))
cellH = artH + 60
```

## Browser verification, 2026-11-14

Chrome extension browser viewport control was used against the temporary QA
server at `127.0.0.1:8091`, with guest catalog data. It did not write deck,
account, appearance, or AI settings. Home, deck directory, and settings were
measured at these four viewport sizes:

| Physical viewport | Logical viewport | Scale | Home hero | Home tile | Deck columns |
|---|---|---:|---:|---:|---:|
| 1280×720 | 1280×720 | 1 | 284.75 | 240.25 | 3 |
| 1920×1080 | 1920×1080 | 1 | 462 | 338 | 4 |
| 2560×1440 | 2560×1440 | 1 | 730 | 458 | 6 |
| 3840×2160 | 2560×1440 | 1.5 | 1095 | 687 | 6 |

The Home values above are physical pixels and match the native formula.
All settings action buttons remain inside the page bounds at every size.
Academy 720p directory uses 300-pixel logical cells with 373-pixel rows and a
300-pixel preview column; its fixed-hand placement is checked separately.

The new Collection DOM was also measured at all four sizes: appearance columns
are 4/6/8/8, mate columns 3/5/7/7. At 720p, the appearance columns measure
152/677.125/386.875; mate columns measure 599.039/632.961. The mate stage heights
are 314/610/620 logical pixels at 720p/1080p/1440p. Protector tiles have explicit
218/293.961/310.836 logical row heights; their complete images and 52-pixel
caption boxes fit inside those rows. All apply-bar buttons fit above the shell
footer. The four deck group actions are separate 44/40/40/40-pixel controls and
remain inside the sidebar at 720p. The browser's temporary viewport override was
reset after verification.

The collection preview uses the exported native models and images. AI settings
retain request headers, extra JSON and context/output budgets. HTML font wrapping
and overlay scrollbars can produce small differences from Unity text rendering.
