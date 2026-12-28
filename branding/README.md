# Plandera icon

`plandera-icon.vectorcraft` is the source of the app icon, drawn in VectorCraft on a 440 × 440 artboard; `plandera-icon.svg` is its SVG export.

Colours: calendar `#3d4952`, page `#ffffff`, badge `#009be5`, check `#ffffff` (28 pt stroke, round caps and joins).

Re-export a PNG of N pixels with:

```sh
vectorcraft-cli convert branding/plandera-icon.vectorcraft icon-N.png --scale $(python3 -c "print(N/440)")
```

Exported from it:

- this repo: `apps/frontend/app/icon.png` (512), `apps/frontend/public/icon-512x512.png`, `icon-192x192.png`
- this repo, `apps/frontend/public/`: `icon-maskable-512x512.png` (280 wide on a white 512 square, for Android's icon shapes), `icon-apple-180x180.png` (120 on a white 180 square), `icon-badge-96x96.png` (white silhouette of calendar and check, for Android's status bar)
- plandera-webpage: `src/app/icon.png` (512), `src/app/favicon.ico` (16, 32, 48), `src/app/apple-icon.png` (150 on a white 180 square)
