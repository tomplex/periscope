import { BRAND_MARKS } from "./brandMarks.js";

// A brand's logo, named by its title. `decorative` hides it from screen
// readers, for a logo next to text that already names the brand.
export function BrandMark({ brand, class: cls, decorative = false }) {
  const mark = BRAND_MARKS[brand];
  const path = <path d={mark.path} />;
  return decorative ? (
    <svg class={cls} viewBox="0 0 24 24" fill={mark.color} aria-hidden="true">{path}</svg>
  ) : (
    <svg class={cls} viewBox="0 0 24 24" fill={mark.color} role="img" aria-label={mark.title}>{path}</svg>
  );
}
