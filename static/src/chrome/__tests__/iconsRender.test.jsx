// Render-path tests for the unified stroke icon set (<Icon>) and the UI
// controls migrated off platform emoji glyphs (Header, BlipColumn, modals,
// OpenOmnibox, HistoryView, ArchivedSessionDetail, Inspector).
import render from "preact-render-to-string";
import { afterEach, describe, expect, it } from "vitest";
import { ArchivedSessionDetail } from "../../history/ArchivedSessionDetail.jsx";
import { HistoryView } from "../../history/HistoryView.jsx";
import { Inspector } from "../../inspector/Inspector.jsx";
import { classify } from "../../open/classify.js";
import { CleanupModal, closeCleanupModal, openCleanupModal } from "../../overlays/CleanupModal.jsx";
import {
  closeOmnibox,
  emptyCatalogHint,
  KIND_META,
  OpenOmnibox,
  openOmnibox,
  Palette,
} from "../../overlays/OpenOmnibox.jsx";
import { closeSettingsModal, openSettingsModal, SettingsModal } from "../../overlays/SettingsModal.jsx";
import { BlipColumn } from "../../split/BlipColumn.jsx";
import { closedPanes, paneTranscript, transcriptSeen } from "../../store.js";
import { Header } from "../Header.jsx";
import { Icon } from "../Icons.jsx";

const CONTROL_EMOJI_RE = /[🔍🧹🛠⚙⌨⚡👁]/u;
const USED_ICONS = ["history", "cleanup", "settings", "commands", "shortcuts", "bolt", "eye"];

// Extracts a full `<button ...>...</button>` matched by an attribute fragment.
function buttonHtml(html, attrNeedle) {
  const escaped = attrNeedle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = html.match(new RegExp(`<button[^>]*${escaped}[^>]*>[\\s\\S]*?<\\/button>`));
  return m ? m[0] : null;
}

afterEach(() => {
  closeCleanupModal();
  closeSettingsModal();
  closeOmnibox();
  closedPanes.value = null;
  paneTranscript.value = {};
  transcriptSeen.value = {};
});

describe("<Icon>", () => {
  it("renders every icon with consistent 16x16 currentColor stroke attributes", () => {
    for (const name of USED_ICONS) {
      const html = render(<Icon name={name} />);
      expect(html).toContain('class="ps-icon"');
      expect(html).toContain('viewBox="0 0 16 16"');
      expect(html).toContain('fill="none"');
      expect(html).toContain('stroke="currentColor"');
      expect(html).toContain('stroke-width="1.5"');
      expect(html).toContain('stroke-linecap="round"');
      expect(html).toContain('stroke-linejoin="round"');
      expect(html).toContain('aria-hidden="true"');
      expect(html).toContain(`data-icon="${name}"`);
    }
  });

  it("supports custom size and throws on unknown names", () => {
    const html = render(<Icon name="settings" size={16} />);
    expect(html).toContain('class="ps-icon"');
    expect(html).toContain('width="16"');
    expect(html).toContain('height="16"');
    expect(() => render(<Icon name="nonexistent" />)).toThrow("Unknown icon: nonexistent");
  });
});

describe("Control icon migration", () => {
  it("renders the matching stroke SVG icon inside each <Header> control button with no emoji", () => {
    const html = render(<Header />);
    expect(html).not.toMatch(CONTROL_EMOJI_RE);
    expect(html).toContain('id="more-dd-toggle"');
    expect(html).toContain('aria-label="More actions"');

    const historyBtn = buttonHtml(html, 'id="history-btn"');
    expect(historyBtn).toContain('data-icon="history"');
    expect(historyBtn).not.toContain("▣");

    const historyLink = buttonHtml(html, 'id="history-link"');
    expect(historyLink).toContain('data-icon="history"');
    expect(historyLink).toContain('title="Search conversation history (⌘/)"');
    expect(historyLink).not.toContain("▣");

    const cleanupBtn = buttonHtml(html, 'id="cleanup-btn"');
    expect(cleanupBtn).toContain('data-icon="cleanup"');
    expect(cleanupBtn).toContain('title="Archive worktrees with merged PRs, deleted branches, or idle activity"');

    const settingsBtn = buttonHtml(html, 'id="settings-btn"');
    expect(settingsBtn).toContain('data-icon="settings"');
    expect(settingsBtn).toContain('title="Preferences and configuration"');

    const commandsBtn = buttonHtml(html, 'id="open-commands"');
    expect(commandsBtn).toContain('data-icon="commands"');
    expect(commandsBtn).toContain('title="Edit custom shell and agent commands offered in New tab"');

    const shortcutsBtn = buttonHtml(html, 'title="Show keyboard shortcuts (?)"');
    expect(shortcutsBtn).toContain('data-icon="shortcuts"');
  });

  it("renders matching stroke SVG icons inside each <BlipColumn> footer action", () => {
    const html = render(<BlipColumn />);
    expect(html).not.toMatch(CONTROL_EMOJI_RE);

    const historyBtn = buttonHtml(html, 'title="past sessions and idle-closed panes (⌘/)"');
    expect(historyBtn).toContain('data-icon="history"');
    expect(historyBtn).not.toContain("▣");

    expect(buttonHtml(html, 'id="cleanup-btn"')).toContain('data-icon="cleanup"');
    expect(buttonHtml(html, 'id="settings-btn"')).toContain('data-icon="settings"');
    expect(buttonHtml(html, 'id="open-commands"')).toContain('data-icon="commands"');
    expect(buttonHtml(html, 'title="Keyboard shortcuts (?)"')).toContain('data-icon="shortcuts"');
  });

  it("uses the unified history stroke icon in <HistoryView> and <ArchivedSessionDetail>", () => {
    closedPanes.value = [];
    const viewHtml = render(<HistoryView tab="closed" />);
    expect(viewHtml).toContain('data-icon="history"');
    expect(viewHtml).not.toContain("▣");

    const backHtml = render(<ArchivedSessionDetail sessionId="s1" fromTab="closed" />);
    const backBtn = buttonHtml(backHtml, 'class="hist-back-btn"');
    expect(backBtn).toContain('data-icon="history"');
    expect(backBtn).toContain('title="Back to History › closed"');
    expect(backBtn).not.toContain("▣");
  });

  it("renders stroke icons in <CleanupModal> and <SettingsModal> headings", () => {
    openCleanupModal();
    const cleanupHtml = render(<CleanupModal />);
    expect(cleanupHtml).not.toMatch(CONTROL_EMOJI_RE);
    expect(cleanupHtml).toMatch(/id="cleanup-modal-title">.*data-icon="cleanup".*cleanup<\/h2>/);
    expect(cleanupHtml).toContain('aria-label="Close cleanup"');

    openSettingsModal();
    const settingsHtml = render(<SettingsModal />);
    expect(settingsHtml).not.toMatch(CONTROL_EMOJI_RE);
    expect(settingsHtml).toMatch(/id="settings-modal-title">.*data-icon="settings".*settings<\/h2>/);
    expect(settingsHtml).toContain('aria-label="Close settings"');
  });

  it("renders VNode icons and empty hint slots through <Palette> without emoji", () => {
    openOmnibox();
    const omniboxHtml = render(<OpenOmnibox />);
    expect(omniboxHtml).not.toMatch(CONTROL_EMOJI_RE);
    expect(omniboxHtml).toContain('aria-label="Jump to pane or open"');

    const mapItems = (cards) =>
      cards.map((c) => ({ ...c, group: c.group || KIND_META[c.kind].group, icon: KIND_META[c.kind].icon }));

    const cmdItems = mapItems(classify("deploy", { repos: [], worktrees: [] }));
    const cmdHtml = render(<Palette value="deploy" items={cmdItems} empty="no matches" />);
    expect(cmdHtml).toMatch(/class="open-omnibox-icon">[\s\S]*data-icon="bolt"[\s\S]*<\/span>/);
    expect(cmdHtml).toContain('<span class="open-omnibox-label">run: deploy</span>');
    expect(cmdHtml).not.toMatch(CONTROL_EMOJI_RE);

    const histItems = mapItems(classify("his", { repos: [], worktrees: [] }));
    const histHtml = render(<Palette value="his" items={histItems} empty="no matches" />);
    expect(histHtml).toMatch(/class="open-omnibox-icon">[\s\S]*data-icon="history"[\s\S]*<\/span>/);
    expect(histHtml).toContain('<span class="open-omnibox-sub">History › all</span>');
    expect(histHtml).not.toContain("▣");

    const emptyHtml = render(
      <Palette value="" items={[]} empty={emptyCatalogHint("", { roots: ["~/dev"], repos: [] })} />,
    );
    expect(emptyHtml).toMatch(/class="open-omnibox-empty">[\s\S]*data-icon="settings"[\s\S]*<\/div>/);
    expect(emptyHtml).toContain("add roots in");
    expect(emptyHtml).not.toMatch(CONTROL_EMOJI_RE);

    expect(emptyCatalogHint("foo", { roots: ["~/dev"], repos: [] })).toBe("no matches");
    expect(emptyCatalogHint("", { roots: ["~/dev"], repos: [{ repo: "/dev/a" }] })).toBe(
      "type a pane name, repo, path, or #PR…",
    );
  });

  it("renders an accessible stroke eye icon instead of emoji for Read operations in <Inspector>", () => {
    transcriptSeen.value = { p1: true };
    paneTranscript.value = {
      p1: {
        messages: [
          { role: "assistant", tool_uses: [{ name: "Read", input: { file_path: "/repo/src/app.js" } }] },
        ],
      },
    };
    const html = render(
      <Inspector
        data={{ pid: "p1", name: "pane", cwd: "/repo" }}
        containerId="detail-side"
        containerClass="detail-side"
        idPrefix="detail"
      />,
    );
    expect(html).toMatch(
      /class="files-op" role="img" aria-label="Read" title="Read"><svg[^>]*data-icon="eye"/,
    );
    expect(html).not.toMatch(CONTROL_EMOJI_RE);
  });
});
