// The Tasks screens in Chinese. A player found every objective still in English (2026-12-30):
// the text was translated in the catalog, but the row printed it raw.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import quests from "../../public/assets/quests.json";
import reforged from "../../public/assets/quests_reforged.json";
import type { Hud } from "../hud";
import { objectiveLines } from "../quest/questProgress";
import { questUnlockInfo } from "../quest/types";
import type { QuestDef } from "../quest/types";
import { DAILY_SLOTS, levelBand, WEEKLY_SLOTS } from "../quest/periodic/templates";
import { objectiveRow } from "../ui/panels/questLog";
import { t, useMessages } from "./translate";
import original from "./locales/zh-CN.json";
import extra from "./locales/zh-CN-extra.json";

/** The few DOM members an objective row uses; the suite runs without a browser. */
class FakeElement {
  className = ""; type = ""; title = ""; onclick: unknown = null;
  private own = ""; private children: FakeElement[] = [];
  set textContent(text: string) { this.own = text; }
  get textContent(): string { return this.own + this.children.map((child) => child.textContent).join("\n"); }
  setAttribute() {}
  appendChild(child: FakeElement) { this.children.push(child); return child; }
}

beforeEach(() => {
  vi.stubGlobal("document", { createElement: () => new FakeElement() });
  useMessages("zh-CN", { ...original, ...extra });
});
afterEach(() => { vi.unstubAllGlobals(); useMessages("en", {}); });

const english = /[A-Za-z]{3,}/;
const defs = Object.values({ ...quests, ...reforged }) as unknown as QuestDef[];
const hud = { expandedObjectives: { has: () => true } } as unknown as Hud;

describe("Chinese quest text", () => {
  it("translates every objective row, title, tip and unlock", () => {
    const missed = new Set<string>();
    const check = (text: string | null | undefined) => { if (text && english.test(text)) missed.add(text); };
    for (const def of defs) {
      check(t(def.title));
      check(t(def.tip));
      const unlock = questUnlockInfo(def);
      if (unlock) check(t(unlock.label));
      objectiveLines(def, def.requirements.map(() => 1))
        .forEach((line, i) => check(objectiveRow(hud, def.id, i, line, "qobj").textContent));
    }
    expect([...missed]).toEqual([]);
  });

  it("translates every daily and weekly quest a level can roll", () => {
    const missed = new Set<string>();
    for (let level = 5; level <= 50; level++) {
      for (const template of [...DAILY_SLOTS, ...WEEKLY_SLOTS].flat()) {
        for (let rotation = 0; rotation < 40; rotation++) {
          const quest = template.build({ level, band: levelBand(level), rotation });
          if (quest && english.test(t(quest.text))) missed.add(quest.text);
        }
      }
    }
    expect([...missed]).toEqual([]);
  });
});
