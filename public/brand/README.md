# Haulspan web mark provenance

`haulspan-mark.png` is the supplied approved raster reference, preserved byte-for-byte
at SHA-256 `4fa25c88108ca6ddf513a388445b664adfb856e3f91651cf0eafaa4152515f57`.
Its visible alpha bounds are `334×48` at source offset `+89,+40` within the original
`512×128` canvas.

The SVG files are faithful raster-backed web exports. They embed that exact source and
crop it through the measured view box; they do not redraw or approximate the four-slot
geometry. The inverse file uses the same alpha geometry as a one-color mask. The favicon
centers the same cropped mark on Midnight.

These files are not a final owned vector master or a trademark-clearance opinion. The
handoff gate for a professionally owned vector, one-color/inverse masters, trademark
clearance, and legal approval remains open.

Regenerate and verify the SVG wrappers with:

```bash
npm run generate:brand-assets
npm run check:brand-assets
```

`src/app/favicon.ico` is the 32/16px file-convention export of the same approved crop.
Its committed hash and directory sizes are pinned in `src/theme/brand-assets.test.ts`.
