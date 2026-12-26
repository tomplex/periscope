// Cohesive 16x16 inline SVG stroke icons for UI controls. Inherits text color
// via currentColor so hover/active/muted states follow DESIGN.md tokens
// without per-platform emoji glyph drift.
const GLYPHS = {
  history: (
    <>
      <path d="M2.5 8a5.5 5.5 0 1 0 1.6-3.9L2.5 5.7" />
      <path d="M2.5 2.7v3h3" />
      <path d="M8 5v3l2 1.2" />
    </>
  ),
  cleanup: (
    <>
      <path d="M13.5 2.5L8 8" />
      <path d="M6 6l4 4" />
      <path d="M6 6L2.5 10.5l3 3L10 10" />
      <path d="M4 12l2-2" />
    </>
  ),
  settings: (
    <>
      <circle cx="8" cy="8" r="2" />
      <path d="M6.5 3.6L7 1.8h2l.5 1.8 1.9 1.1 1.8-.4 1 1.7-1.6 1.2v1.6l1.6 1.2-1 1.7-1.8-.4-1.9 1.1-.5 1.8H7l-.5-1.8-1.9-1.1-1.8.4-1-1.7 1.6-1.2V7.2L1.8 6l1-1.7 1.8.4z" />
    </>
  ),
  commands: (
    <>
      <rect x="2" y="3" width="12" height="10" rx="1.75" />
      <path d="M5 6.5L7.25 8.5L5 10.5M8.75 10.5H11" />
    </>
  ),
  shortcuts: (
    <>
      <rect x="1.75" y="3.5" width="12.5" height="9" rx="1.75" />
      <path d="M4.75 6.5h.01M8 6.5h.01M11.25 6.5h.01M5.25 9.5h5.5" />
    </>
  ),
  bolt: <path d="M9 1.75L3.5 9h4.25L7 14.25L12.5 7H8.25L9 1.75z" />,
  eye: (
    <>
      <path d="M1.75 8s2.25-4 6.25-4 6.25 4 6.25 4-2.25 4-6.25 4-6.25-4-6.25-4z" />
      <circle cx="8" cy="8" r="1.75" />
    </>
  ),
  bellOff: (
    <>
      <path d="M6.4 13a1.8 1.8 0 0 0 3.2 0" />
      <path d="M11.6 11H3.2a1 1 0 0 1-.8-1.6l.9-1.2V6.5a4.7 4.7 0 0 1 .4-2" />
      <path d="M5.7 2.8A4.7 4.7 0 0 1 12.7 6.5v1.7l.7.9" />
      <path d="M2 2l12 12" />
    </>
  ),
};

export function Icon({ name, size = 14 }) {
  const glyph = GLYPHS[name];
  if (!glyph) throw new Error(`Unknown icon: ${name}`);
  return (
    <svg
      class="ps-icon"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      focusable="false"
      data-icon={name}
    >
      {glyph}
    </svg>
  );
}
