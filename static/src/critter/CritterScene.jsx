// The critter of the open session, live: one canvas, 30 frames a second. The browser stops the
// frames of a hidden page, and a frame that shows nothing new is not drawn.
import { effect, signal } from "@preact/signals";
import { useEffect, useRef } from "preact/hooks";
import { drawParts, viewOf } from "./draw.js";
import { nextArrival } from "./engine/arrivals";
import { playedBy } from "./engine/critter";
import { FRAME_MS } from "./engine/motion";
import { paneLook, startPaneLooks } from "./paneWork.js";
import { openSession } from "./session.js";

export const critterWords = signal({ text: "", time: "" });
export const hasMinis = signal(false);

// It outlives the canvas, so it goes on when the critter moves from the rail to the header.
let session = null;
let arrival;
let view = null;

function hearsLook(look) {
  if (!look) return;
  if (session?.key === look.key) session.hears(look);
  else {
    session?.close();
    arrival = nextArrival(arrival);
    session = openSession(look, arrival);
  }
  critterWords.value = session.words();
}

// A click on the critter or on one of its minis; without an event, or from the keyboard, on the critter.
export function petCritter(e) {
  if (!session || !view) return;
  const box = e?.detail > 0 && e.currentTarget.querySelector("canvas").getBoundingClientRect();
  session.pet(view, box && [(e.clientX - box.left - view.left) / view.unit, (e.clientY - box.top - view.top) / view.unit]);
}

export function CritterScene({ critter }) {
  const ref = useRef(null);
  const picked = useRef(critter);
  picked.current = critter;

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas.getContext("2d");
    const still = matchMedia("(prefers-reduced-motion: reduce)");
    let n = 0;
    let last = 0;
    let drawn = "";
    let raf = 0;
    const draw = () => {
      const { clientWidth: w, clientHeight: h } = canvas;
      if (!session || !w) return;
      const px = devicePixelRatio;
      if (canvas.width !== Math.round(w * px) || canvas.height !== Math.round(h * px)) {
        canvas.width = Math.round(w * px);
        canvas.height = Math.round(h * px);
        drawn = "";
      }
      view = { ...viewOf(w, h), isStill: still.matches, now: Date.now() };
      playedBy(picked.current);
      n += 1;
      const isNew = session.plays(n, view);
      hasMinis.value = session.hasMinis();
      if (!isNew && drawn) return;
      const parts = session.parts(view);
      const all = JSON.stringify(parts);
      if (all === drawn) return;
      drawn = all;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      drawParts(ctx, parts, { unit: view.unit * px, left: view.left * px, top: view.top * px });
    };
    const frame = (t) => {
      raf = requestAnimationFrame(frame);
      if (t - last < FRAME_MS - 4) return;
      last = t;
      tries(draw);
    };
    const stops = [startPaneLooks(), () => cancelAnimationFrame(raf)];
    const stopAll = () => { for (const stop of stops.splice(0)) stop(); };
    // An error of the engine leaves its last picture there.
    function tries(what) {
      try {
        what();
      } catch (e) {
        console.error("[critter]", e);
        stopAll();
      }
    }
    raf = requestAnimationFrame(frame);
    stops.push(effect(() => {
      const look = paneLook.value;
      tries(() => hearsLook(look));
    }));
    return stopAll;
  }, []);

  return <canvas ref={ref} class="tama-scene" />;
}
