// Render the Tamagotchi scene for a native macOS notification banner as a
// crisp 16x PNG (base64, no data-URL prefix). Mounted in a hidden `.tama`
// host so the app's stylesheet applies, computed styles are copied inline so
// the serialized SVG is standalone, and a 300ms timeout keeps banners from
// ever stalling on canvas rasterization.
import { untracked } from "@preact/signals";
import { h, render } from "preact";
import { wallLabel } from "../chrome/clawdDuty.js";
import { critterById } from "../chrome/critters.js";
import { TamaScene } from "../chrome/Tamagotchi.jsx";
import { codingMood, dayOf, sceneProps } from "../chrome/tamagotchi.js";
import { getClawdDay, getTamaCritter } from "../prefs.js";
import { buildRunning } from "../split/attention.js";
import { alerts, usage, wallSpans, walls, windows } from "../store.js";

export const SNAPSHOT_SCALE = 16;
export const SNAPSHOT_WIDTH = 34 * SNAPSHOT_SCALE;
export const SNAPSHOT_HEIGHT = 24 * SNAPSHOT_SCALE;
export const SNAPSHOT_TIMEOUT_MS = 300;
export const DEFAULT_BG = "#282b30";
export const DEFAULT_MONO = "ui-monospace, Menlo, monospace";
const MAX_CACHE = 48;

// Banner kind -> TamaScene duty pose. `summary` is what burst.js emits for a
// grouped burst.
const POSES = {
  needs_input: { duty: { kind: "bell" }, party: false },
  question: { duty: { kind: "bell" }, party: false },
  summary: { duty: { kind: "bell" }, party: false },
  done: { duty: { kind: "done" }, party: false },
  pr_merged: { duty: { kind: "merged" }, party: true },
  ci_failed: { duty: { kind: "ci" }, party: false },
  usage: { duty: { kind: "api" }, party: false },
};

export function poseForKind(kind) {
  return POSES[kind] || null;
}

export function snapshotCacheKey(props, bg = "") {
  const working = props.working == null ? "" : Math.min(props.working, 4);
  const walled = props.walled ? `${props.walled.day || ""}/${props.walled.time || ""}` : "";
  return JSON.stringify([
    props.critter?.id || "clawd",
    props.activity || "",
    props.dish || "",
    !!props.trick,
    props.season || "",
    props.occasion || "",
    !!props.coffee,
    props.mood || "calm",
    props.duty?.kind || "",
    !!props.party,
    working,
    walled,
    bg,
  ]);
}

const cache = new Map();
const inflight = new Map();

export function clearSnapshotCache() {
  cache.clear();
  inflight.clear();
}

function cacheSet(key, value) {
  if (cache.has(key)) cache.delete(key);
  else if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
  cache.set(key, value);
}

const isTransparent = (c) => !c || c === "transparent" || c === "rgba(0, 0, 0, 0)";

function resolveVarValue(raw, rootStyle) {
  if (!raw?.includes("var(") || !rootStyle) return raw;
  return raw.replace(/var\(\s*(--[^,\s)]+)\s*(?:,\s*([^)]+))?\)/g, (_, name, fallback) => {
    const v = rootStyle.getPropertyValue(name)?.trim();
    return v || (fallback ? fallback.trim() : "");
  });
}

function resolveBackground(doc, win) {
  const existing = doc.querySelector?.(".tama");
  if (existing) {
    const bg = win.getComputedStyle(existing)?.backgroundColor;
    if (!isTransparent(bg)) return bg;
  }
  const rootBg = win.getComputedStyle(doc.documentElement)?.getPropertyValue("--bg-1")?.trim();
  return rootBg || DEFAULT_BG;
}

// Copy resolved styles from the live mounted SVG tree onto its clone so the
// serialized SVG has zero external CSS or var(--*) dependencies. SVG
// `transform` attributes stay untouched (they already use view-box coordinates
// and avoid fill-box pivot drift on scaled critters).
export function inlineStyles(srcSvg, dstSvg, getComputedStyle, rootStyle) {
  dstSvg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  dstSvg.setAttribute("width", String(SNAPSHOT_WIDTH));
  dstSvg.setAttribute("height", String(SNAPSHOT_HEIGHT));
  if (!dstSvg.getAttribute("viewBox")) dstSvg.setAttribute("viewBox", "0 0 34 24");

  const srcEls = [srcSvg, ...srcSvg.querySelectorAll("*")];
  const dstEls = [dstSvg, ...dstSvg.querySelectorAll("*")];
  for (let i = 0; i < srcEls.length && i < dstEls.length; i++) {
    const src = srcEls[i];
    const dst = dstEls[i];
    const cs = getComputedStyle(src) || {};

    // Blinking lids (Nox) rely on keyframe 0% scaleY(0) to stay open; without
    // animations they would cover the eyes.
    if (dst.getAttribute("data-role") === "lid" || cs.display === "none") {
      dst.setAttribute("display", "none");
    }
    if (cs.visibility && cs.visibility !== "visible") {
      dst.setAttribute("visibility", cs.visibility);
    }
    if (cs.opacity && cs.opacity !== "1") {
      dst.setAttribute("opacity", cs.opacity);
    }

    const rawFill = dst.getAttribute("fill");
    if (cs.fill && !cs.fill.includes("var(")) {
      dst.setAttribute("fill", cs.fill);
    } else if (rawFill?.includes("var(")) {
      const resolved = resolveVarValue(rawFill, rootStyle);
      if (resolved) dst.setAttribute("fill", resolved);
    }

    const rawStroke = dst.getAttribute("stroke");
    const hasStroke = (cs.stroke && cs.stroke !== "none") || (rawStroke && rawStroke !== "none");
    if (cs.stroke && !cs.stroke.includes("var(") && (cs.stroke !== "none" || rawStroke != null)) {
      dst.setAttribute("stroke", cs.stroke);
    } else if (rawStroke?.includes("var(")) {
      const resolved = resolveVarValue(rawStroke, rootStyle);
      if (resolved) dst.setAttribute("stroke", resolved);
    }
    if (hasStroke && cs.strokeWidth && !cs.strokeWidth.includes("var(")) {
      dst.setAttribute("stroke-width", cs.strokeWidth);
    }

    const tag = (dst.tagName || "").toLowerCase();
    const rawFont = dst.getAttribute("font-family");
    if (tag === "text" || rawFont != null) {
      if (cs.fontFamily && !cs.fontFamily.includes("var(")) {
        dst.setAttribute("font-family", cs.fontFamily);
      } else if (rawFont?.includes("var(")) {
        dst.setAttribute("font-family", resolveVarValue(rawFont, rootStyle) || DEFAULT_MONO);
      }
    }
    if (tag === "text") {
      if (!dst.getAttribute("font-size") && cs.fontSize) dst.setAttribute("font-size", cs.fontSize);
      if (!dst.getAttribute("font-weight") && cs.fontWeight) dst.setAttribute("font-weight", cs.fontWeight);
    }

    if (!dst.hasAttribute("transform") && cs.transform && cs.transform !== "none" && dst.style) {
      dst.style.transform = cs.transform;
      if (cs.transformOrigin) dst.style.transformOrigin = cs.transformOrigin;
      if (cs.transformBox) dst.style.transformBox = cs.transformBox;
    }
  }
  return dstSvg;
}

function rasterizeSvg(xml, bg, env) {
  const { document: doc, Image: ImgCtor } = env;
  return new Promise((resolve) => {
    try {
      const img = new ImgCtor();
      img.onload = () => {
        try {
          const canvas = doc.createElement("canvas");
          canvas.width = SNAPSHOT_WIDTH;
          canvas.height = SNAPSHOT_HEIGHT;
          const ctx = canvas.getContext("2d");
          if (!ctx) {
            console.warn("[notify] snapshot 2d context unavailable");
            resolve(null);
            return;
          }
          ctx.imageSmoothingEnabled = false;
          ctx.fillStyle = bg;
          ctx.fillRect(0, 0, SNAPSHOT_WIDTH, SNAPSHOT_HEIGHT);
          ctx.drawImage(img, 0, 0, SNAPSHOT_WIDTH, SNAPSHOT_HEIGHT);
          const dataUrl = canvas.toDataURL("image/png");
          const comma = typeof dataUrl === "string" ? dataUrl.indexOf(",") : -1;
          resolve(comma >= 0 ? dataUrl.slice(comma + 1) : null);
        } catch (e) {
          console.warn("[notify] snapshot canvas export failed", e);
          resolve(null);
        }
      };
      img.onerror = (e) => {
        console.warn("[notify] snapshot svg load failed", e);
        resolve(null);
      };
      img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`;
    } catch (e) {
      console.warn("[notify] snapshot image init failed", e);
      resolve(null);
    }
  });
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => {
      console.warn(`[notify] snapshot timed out after ${ms}ms`);
      resolve(null);
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function defaultEnv() {
  if (typeof document === "undefined" || typeof window === "undefined") return null;
  return {
    document,
    window,
    Image: globalThis.Image,
    XMLSerializer: globalThis.XMLSerializer,
    mount: (props, host) => render(h(TamaScene, props), host),
    unmount: (host) => render(null, host),
    timeoutMs: SNAPSHOT_TIMEOUT_MS,
  };
}

// Capture `<TamaScene {...props} />` to a raw base64 PNG string, or `null` if
// unavailable, failed, or slower than `timeoutMs`.
export async function snapshotScene(props, envOverride = null) {
  const env = envOverride ? { ...defaultEnv(), ...envOverride } : defaultEnv();
  if (!env?.document?.body || !env.window || !env.Image || !env.XMLSerializer) return null;

  const { document: doc, window: win } = env;
  const bg = resolveBackground(doc, win);
  const key = snapshotCacheKey(props, bg);
  if (cache.has(key)) return cache.get(key);
  if (inflight.has(key)) return inflight.get(key);

  const task = (async () => {
    let xml = null;
    const host = doc.createElement("div");
    host.className = "tama tama-snapshot";
    // Offscreen + opacity:0 rather than visibility:hidden (visibility inherits
    // into every SVG child and would serialize them all hidden).
    host.style.cssText =
      "position:fixed;left:-9999px;top:-9999px;width:34px;height:24px;opacity:0;pointer-events:none;overflow:hidden;";
    try {
      doc.body.appendChild(host);
      env.mount(props, host);
      const svg = host.querySelector("svg");
      if (!svg) {
        console.warn("[notify] snapshot missing svg element");
        return null;
      }
      const rootStyle = win.getComputedStyle(doc.documentElement);
      const clone = svg.cloneNode(true);
      inlineStyles(svg, clone, (el) => win.getComputedStyle(el), rootStyle);
      xml = new env.XMLSerializer().serializeToString(clone);
    } catch (e) {
      console.warn("[notify] snapshot render failed", e);
      return null;
    } finally {
      try {
        env.unmount(host);
      } catch {
        // Ignore teardown errors; removing host still cleans the DOM.
      }
      host.remove?.();
    }
    if (!xml) return null;
    const png = await withTimeout(rasterizeSvg(xml, bg, env), env.timeoutMs ?? SNAPSHOT_TIMEOUT_MS);
    if (png) cacheSet(key, png);
    return png;
  })();

  inflight.set(key, task);
  try {
    return await task;
  } finally {
    inflight.delete(key);
  }
}

// Live scene props for a banner kind right now, reading signals without
// subscribing any reactive effect.
export function currentSceneProps(kind, now = new Date()) {
  const pose = poseForKind(kind);
  if (!pose) return null;
  return untracked(() => {
    const nowSec = now.getTime() / 1000;
    const { mood } = codingMood(usage.peek()?.plan, nowSec);
    const w = walls.peek();
    const walled = w && wallLabel(w.until, nowSec);
    const working = alerts.peek() === null ? null : buildRunning(windows.peek() || []).length;
    return sceneProps(now, {
      day: dayOf(now, getClawdDay(), wallSpans.peek()),
      critter: critterById(getTamaCritter()),
      mood,
      duty: pose.duty,
      party: pose.party,
      working,
      walled,
    });
  });
}

export async function snapshotForKind(kind, { now = new Date(), env = null } = {}) {
  const props = currentSceneProps(kind, now);
  if (!props) return null;
  return snapshotScene(props, env);
}
