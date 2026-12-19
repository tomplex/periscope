// The Settings title row names the running server's release and commit
// (THI-483). The restart-pending state is the one a user acts on: the checkout
// moved past what runs, and only the line says so.

import render from "preact-render-to-string";
import { describe, expect, it } from "vitest";
import { VersionLine, versionCopy } from "../VersionLine.jsx";

const RELEASE = { running: { release: "v0.5.1", ahead: 0, sha: "7b431b67" }, checkout: null };
const AHEAD = { running: { release: "v0.5.1", ahead: 2, sha: "a1b2c3d4" }, checkout: null };
const RESTART = {
  running: { release: "v0.5.0", ahead: 1, sha: "deec049a" },
  checkout: { release: "v0.5.1", ahead: 0, sha: "7b431b67" },
};
const UNTAGGED = { running: { release: null, ahead: 0, sha: "7b431b67" }, checkout: null };
const UNKNOWN = { running: { release: null, ahead: 0, sha: null }, checkout: null };

// The visible words, in order, without the hidden description.
const words = (html) => html.replace(/<span id="settings-version-why"[\s\S]*$/, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const refs = (html) => [...html.matchAll(/class="settings-version-ref">([^<]+)</g)].map((m) => m[1]);

describe("<VersionLine>", () => {
  it("renders nothing until /api/settings answers", () => {
    expect(render(<VersionLine version={null} />)).toBe("");
  });

  it("names the release and the commit, both as refs", () => {
    const html = render(<VersionLine version={RELEASE} />);
    expect(words(html)).toBe("periscope v0.5.1 · 7b431b67");
    expect(refs(html)).toEqual(["v0.5.1", "7b431b67"]);
    expect(html).not.toContain("aria-describedby");
  });

  it("counts the commits after the release", () => {
    expect(words(render(<VersionLine version={AHEAD} />))).toBe("periscope v0.5.1 + 2 commits · a1b2c3d4");
    const one = { running: { ...AHEAD.running, ahead: 1 }, checkout: null };
    expect(words(render(<VersionLine version={one} />))).toBe("periscope v0.5.1 + 1 commit · a1b2c3d4");
  });

  it("flags a pending restart and says where the checkout is", () => {
    const html = render(<VersionLine version={RESTART} />);
    expect(words(html)).toBe("periscope v0.5.0 + 1 commit · deec049a · restart pending");
    const why = "The checkout is at v0.5.1 (7b431b67). Run bin/periscope restart to load it.";
    expect(html).toContain(`title="${why} Click to copy."`);
    // The tooltip is mouse-only; the description reaches keyboard and screen-reader users.
    expect(html).toContain('aria-describedby="settings-version-why"');
    expect(html).toContain(`<span id="settings-version-why" hidden>${why}</span>`);
    expect(html).toContain('class="settings-version-restart"');
    expect(html).toContain(">Restart</button>");
  });

  it("omits the restart button when the running server matches the checkout", () => {
    expect(render(<VersionLine version={RELEASE} />)).not.toContain("settings-version-restart");
  });

  it("shows the commit alone before the first release", () => {
    const html = render(<VersionLine version={UNTAGGED} />);
    expect(words(html)).toBe("periscope · 7b431b67");
    expect(refs(html)).toEqual(["7b431b67"]);
  });

  it("says the version is unknown when git can't answer", () => {
    const html = render(<VersionLine version={UNKNOWN} />);
    expect(words(html)).toBe("periscope · version unknown");
    expect(html).toContain('<span id="settings-version-why" hidden>periscope cannot read its commit: git is not on the server\'s PATH');
  });
});

describe("versionCopy", () => {
  it("copies the ticket's format in every state", () => {
    expect(versionCopy(RELEASE)).toBe("periscope v0.5.1 (7b431b67)");
    expect(versionCopy(AHEAD)).toBe("periscope v0.5.1 + 2 commits (a1b2c3d4)");
    expect(versionCopy(RESTART)).toBe("periscope v0.5.0 + 1 commit (deec049a), checkout at 7b431b67");
    expect(versionCopy(UNTAGGED)).toBe("periscope 7b431b67");
    expect(versionCopy(UNKNOWN)).toBe("periscope (version unknown)");
  });
});
