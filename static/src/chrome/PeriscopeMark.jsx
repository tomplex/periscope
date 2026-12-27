// Isometric surfacing periscope brand mark rendered beside the `periscope`
// wordmark. Opaque color-mix fills let painter's order occlude the back ring
// cleanly with zero translucent bleed-through.
import { MARK_GEOMETRY, MARK_VIEWBOX } from "./periscopeMarkGeometry.js";

export function PeriscopeMark() {
  return (
    <svg
      class="brand-mark"
      width="16"
      height="16"
      viewBox={MARK_VIEWBOX}
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <polygon points={MARK_GEOMETRY.ringLeftRim} fill="color-mix(in srgb, var(--accent) 34%, var(--bg-0))" />
      <polygon points={MARK_GEOMETRY.ringRightRim} fill="color-mix(in srgb, var(--accent) 22%, var(--bg-0))" />
      <path
        fill-rule="evenodd"
        d={MARK_GEOMETRY.ringTopPath}
        fill="color-mix(in srgb, var(--accent) 54%, var(--bg-0))"
      />
      <polygon points={MARK_GEOMETRY.shaftRight} fill="color-mix(in oklch, currentColor 42%, var(--bg-0))" />
      <polygon points={MARK_GEOMETRY.leftGamma} fill="color-mix(in oklch, currentColor 76%, var(--bg-0))" />
      <polygon points={MARK_GEOMETRY.topFace} fill="currentColor" />
      <polygon points={MARK_GEOMETRY.lensFace} fill="var(--accent)" />
    </svg>
  );
}
