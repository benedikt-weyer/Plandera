# Plandera icon

`plandera-icon.vectorcraft` is the source of the app icon, drawn in VectorCraft on a 440 × 440 artboard; `plandera-icon.svg` is its SVG export.

Colours: calendar `#3d4952`, its bottom edge and the shadows under the rings `#283138`, rings `#6b7985`, page `#ffffff` with a `#d3dbe1` shadow, badge `#009be5`, check `#ffffff` (24.6 pt stroke, round caps and joins). On dark backgrounds: calendar `#7c8b97`, edge `#5c6974`, rings `#b3bfc8`.

Re-export a PNG of N pixels with:

```sh
vectorcraft-cli convert branding/plandera-icon.vectorcraft icon-N.png --scale $(python3 -c "print(N/440)")
```

Exported from it:

- this repo: `apps/frontend/app/icon.png` (512), `apps/frontend/public/icon-512x512.png`, `icon-192x192.png`
- this repo, `apps/frontend/public/`: `icon-maskable-512x512.png` (280 wide on a white 512 square, for Android's icon shapes), `icon-apple-180x180.png` (120 on a white 180 square), `icon-badge-96x96.png` (white silhouette of calendar and check, for Android's status bar)
- plandera-webpage: `src/app/icon.png` (512), `src/app/favicon.ico` (16, 32, 48), `src/app/apple-icon.png` (150 on a white 180 square)
- this repo, `apps/mobile/assets/`: `icon.png` (616 wide on a `#eef2f5` 1024 square), `android-icon-foreground.png` and `android-icon-monochrome.png` (493 wide on 1024), `splash-icon.png` and `splash-icon-dark.png` (660 wide on 1024), `mark.png` and `mark-dark.png` (185 wide on 192), `notification-icon.png` (84 wide on 96)

The badge, monochrome and notification icons are white silhouettes without the badge circle and with a larger check.
