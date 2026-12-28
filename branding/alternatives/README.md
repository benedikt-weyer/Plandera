# Icon alternatives

Twelve ideas for the Plandera icon. Number 10 is in use for now, as `../plandera-icon.vectorcraft`; the others are kept for later. Each comes as a VectorCraft file and its SVG export, on the same 440 × 440 artboard and in the same colours (9 to 11 add darker and lighter shades for their edges, shadows and rings). `overview.png` shows the current icon (top left) and all twelve.

**Favourite: 4, P monogram** (`04-p-monogram`): a P whose round part is the blue done badge, so the name and the check are one mark. It stays clear at small sizes.

| # | File | Idea |
|---|---|---|
| 1 | `01-folded-page` | The first version of the icon with a turned-up corner |
| 2 | `02-day-grid` | A month of days with today ticked off (loses detail at 16 px) |
| 3 | `03-shield` | A check in a shield, for the end-to-end encryption |
| 4 | `04-p-monogram` | A P whose bowl is the done badge |
| 5 | `05-todo-list` | A checklist on the calendar page (loses detail at 16 px) |
| 6 | `06-clock-check` | A clock face with the check as its hands |
| 7 | `07-app-tile` | A white outline calendar on a blue rounded square |
| 8 | `08-line-icon` | An outline calendar with a blue check |
| 9 | `09-raised` | The flat icon (12) as a thick piece: darker bottom edges on calendar and badge, lighter binder rings in front (saved for evaluation) |
| 10 | `10-raised-flat-badge` | 9 without the darker edge under the badge (**the live icon**) |
| 11 | `11-raised-narrow` | 10 with a narrower calendar, 400 wide instead of 440 (saved for evaluation) |
| 12 | `12-flat` | The same calendar without any depth, with a larger badge |

`draw.py` is the script that drew them with `vectorcraft-cli run`; `python3 draw.py 04-p-monogram` redraws one into the current folder. To switch to one, export its PNGs as `../README.md` describes for the live icon.
