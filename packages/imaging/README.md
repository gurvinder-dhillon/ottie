# @taskwright/imaging

PNG helpers for Taskwright drivers (PH1-T07): crop a screenshot to a region and paint masked regions over it.

- **Target coordinates:** regions are in the target's units (CSS pixels for a page, points for a window); `scale` maps them to image pixels, for example 2 on a Retina window.
- **Masks first:** masks are painted before the crop, so a mask across the crop edge still covers its part. Fractional edges are rounded outwards.
- **In the driver:** drivers apply masks before the image leaves them, so a masked region never reaches a trace or a flow.

```ts
import { editPng } from "@taskwright/imaging";

const png = editPng(screenshot, {
  crop: { x: 0, y: 0, w: 400, h: 300 },
  mask: [{ x: 20, y: 40, w: 200, h: 24 }],
  scale: 2,
});
```

Depends on `pngjs` (MIT, no dependencies; the PNG codec Playwright bundles).

Licence: Apache-2.0.
