// Full-size view for a walkthrough diagram or image (THI-443 D4). One host,
// mounted at the app root by Overlays.jsx, and one signal: a zoomable diagram
// or image calls openLightbox, and the host draws it at natural size over a
// backdrop that scrolls both ways.
import { signal } from "@preact/signals";
import { useEffect, useRef } from "preact/hooks";
import { useEscape } from "../hooks/useEscape.js";
import { useModalFocus } from "../hooks/useModalFocus.js";
import { renderDiagram } from "../split/mermaidRender.js";

// { kind: "svg", code } | { kind: "img", src, alt }.
// A diagram carries its source, not its drawn SVG: copying the host's
// innerHTML duplicated the SVG's ids, so the copy's arrowheads bound to the
// original's <marker>s and vanished once that host was hidden.
export const lightbox = signal(null);

export function openLightbox(item) {
  lightbox.value = item;
}

export function closeLightbox() {
  lightbox.value = null;
}

// Pure: closing on a backdrop click needs the whole gesture on the backdrop
// — mousedown, mouseup and the click itself — or a drag starting in the
// content (mouseup over the padding) or starting on the backdrop and ending
// in the content (mousedown over the padding) would close the lightbox.
export function isBackdropClose(mouseDown, mouseUp, click) {
  return mouseDown && mouseUp && click;
}

export function LightboxHost() {
  const item = lightbox.value;
  const card = useRef(null);
  const body = useRef(null);
  const svgHost = useRef(null);
  const down = useRef(false); // mousedown landed on the backdrop itself, not a drag out of the content
  const up = useRef(false); // mouseup landed on the backdrop itself, not a drag in from the content
  useEscape(closeLightbox, !!item);
  // The scroller, not ✕: arrow keys and Page Down then scroll a big diagram.
  useModalFocus(card, !!item, body);
  useEffect(() => {
    if (item?.kind !== "svg") return;
    let alive = true;
    renderDiagram(item.code)
      .then(({ svg: markup }) => {
        if (!alive || !svgHost.current) return;
        // Only ever mermaid's own sanitized SVG (strict mode runs DOMPurify)
        // — the convention #8 exception, as in Mermaid.jsx.
        svgHost.current.innerHTML = markup;
        const svg = svgHost.current.querySelector("svg");
        const vb = svg?.viewBox?.baseVal;
        if (svg && vb?.width) {
          // Natural size: mermaid's inline max-width and width="100%" would refit it.
          svg.style.maxWidth = "none";
          svg.setAttribute("width", String(Math.round(vb.width)));
          svg.setAttribute("height", String(Math.round(vb.height)));
        }
      })
      .catch(() => {}); // it already drew once on the page; a re-render failure here is inert
    return () => { alive = false; };
  }, [item]);
  if (!item) return null;
  // Close only on a plain click of the backdrop: the mousedown and mouseup
  // that bracket it must both have landed there too (see isBackdropClose).
  const onMouseDown = (e) => { down.current = e.target === e.currentTarget; };
  const onMouseUp = (e) => { up.current = e.target === e.currentTarget; };
  const onBackdrop = (e) => {
    if (isBackdropClose(down.current, up.current, e.target === e.currentTarget)) closeLightbox();
  };
  return (
    <div class="lightbox" role="dialog" aria-modal="true" aria-label={item.kind === "img" ? "image, full size" : "diagram, full size"} ref={card}>
      <button type="button" class="lightbox-close" aria-label="close" onClick={closeLightbox}>✕</button>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable region needs keyboard focus */}
      <div class="lightbox-body" ref={body} tabIndex={0} onMouseDown={onMouseDown} onMouseUp={onMouseUp} onClick={onBackdrop}>
        {item.kind === "img" ? <img src={item.src} alt={item.alt} /> : <div class="lightbox-svg" ref={svgHost} />}
      </div>
    </div>
  );
}
