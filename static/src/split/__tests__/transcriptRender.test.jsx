import { render } from "preact-render-to-string";
import { afterEach, describe, expect, it } from "vitest";
import { paneTranscript } from "../../store.js";
import { TranscriptView } from "../Transcript.jsx";

const view = (count) => {
  const messages = Array.from({ length: count }, (_, i) => ({ role: "user", uuid: `u${i}`, text: `message-${i}.` }));
  paneTranscript.value = { p1: { messages, sessionId: "s1", readTo: 1 } };
  return render(<TranscriptView target="main:0" pid="p1" />);
};

describe("<TranscriptView>", () => {
  afterEach(() => { paneTranscript.value = {}; });

  it("builds the last messages, and offers the earlier ones", () => {
    const html = view(152);
    expect(html).toContain("Show 2 earlier messages");
    expect(html).not.toContain("message-1.");
    expect(html).toContain("message-2.");
    expect(html).toContain("message-151.");
  });

  it("offers nothing when it builds them all", () => {
    expect(view(150)).not.toContain("earlier message");
  });

  it("says that it loads until the first reply is in", () => {
    expect(render(<TranscriptView target="main:0" pid="p1" />)).toContain("Loading…");
    expect(view(0)).toContain("No transcript yet.");
  });
});
