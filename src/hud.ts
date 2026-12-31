// DOM overlay HUD laid out like the iPad game: settings gear + currency bar +
// player name across the top, an ACTIVE-QUESTS column on the left (toggled by the
// bottom-left button), menu buttons on the right, and a farming-tool bar at the
// bottom-center. Resize-safe (fixed positioning).
import type { Language } from "./i18n";
import { msg as trMsg, t as tr } from "./i18n";
import type { FarmLayoutsHooks } from "./ui/panels/farmLayouts";
import { GameState } from "./GameState";
import { CropConfig } from "./Field";
import { PlaceableDef, BoostDef, FarmSizeUpgrade, ClimateUpgrade, type FarmerBodyDef, type FarmerCatalog, type FarmerHeadDef, type PetCatalog, type PetDef } from "./assets";
import type { EpicBossPayment } from "./epicBoss/tokens";
import { AudioManager } from "./audio";
import { applyUiScale } from "./ui/uiScale";
import type { UsernameRefusal } from "./net/serviceStatus";
import { RosterEntry } from "./zombie/types";
import { QuestView, type QuestRewardInfo } from "./quest/types";
import type {
  RaidCardView, RaidPartyView, RaidResultView, RaidLaunchOpts, LootDrop,
} from "./raid/RaidManager";
import type { EndlessBossLoot } from "./raid/endlessLoot";
import type { EndlessBossChoices } from "./ui/panels/endlessBossScreen";
import type { EndlessBossView } from "./net/api";
import type { ProfileIndex } from "./save/profiles";
import type { Friend } from "./social/friends";
import type { SocialBadges } from "./social/badges";
import { isMobile } from "./platform";
import type { FarmerStatMults } from "./zombie/statDisplay";
import type { DayNightMode, FarmBackground, FrameRate, ZombieAppearancePrefs } from "./prefs";
import { fmtCooldown } from "./formatTime";
import type { AlmanacGuideTopic } from "./zombie/almanacGuide";
import type { MutationAlmanacEntry } from "./zombie/mutationAlmanac";
import { BASE } from "./base";
import { compareCropMarketOrder, cropAvailableInMarket } from "./marketOrder";
import type { EndlessLeaderboardEntry, FriendLeaderboardEntry, HollyBoard } from "./net/api";
import type {
  PvpDefenseInfoView, PvpOverviewView, PvpRewardView, PvpScoutView,
} from "./ui/panels/invasions";
import type { PlayMode } from "./playMode";
import type { UpdateCheckResult } from "./updateCheck";
import type {
  BlackMarketCurrency, BlackMarketFulfillmentView, BlackMarketHistoryResponse,
  BlackMarketListResponse, BlackMarketMutationResponse, BlackMarketOrderKind, BlackMarketOrderView,
  ClaimedUnit, GiftReward,
} from "./net/protocol";
// HUD styles live in a real stylesheet (src/ui/hud.css) so they get CSS tooling
// and hot-reload. Vite injects it at module load — no manual <style> element.
import "./ui/hud.css";
import type { ModalHandle } from "./ui/Modal";
import {
  renderLevelUp, renderQuestComplete, renderObjectActions, renderInfoPanel,
} from "./ui/panels/dialogs";
import {
  openSettings as openSettingsPanel, openDevMenu as openDevMenuPanel,
} from "./ui/panels/settings";
import { openStorage as openStoragePanel } from "./ui/panels/storage";
import {
  openZombieInfo as openZombieInfoPanel, openZombiesPanel, type ZombiesPanelTab,
} from "./ui/panels/zombies";
import { openMemorialPanel, type MemorialView } from "./ui/panels/memorial";
import type { TeamAssembleResult, ZombieTeam } from "./zombie/teams";
import type { PeriodicScope, PeriodicScopeView } from "./quest/periodic/types";
import { openFarmersGuide } from "./ui/panels/farmersGuide";
import type { StatSection } from "./statsView";
import { showTimNotice } from "./ui/TimNotice";
import { compactGold } from "./ui/compactNumber";
// View-model types + the grave classifier live in hudTypes so panel modules can
// import them without depending on the whole Hud class. Re-exported below for the
// existing `from "./hud"` importers (main.ts).
import type {
  Mode, ObjCard, MenuCard, EpicBossMarketView, ZombieInfo, ObjectActions,
  AlmanacEntryView, LevelUpView, QuestCompleteView, ReceivedView, ShedAppearanceView,
} from "./ui/hudTypes";
import { UI } from "./ui/hudHelpers";
import * as accountPanel from "./ui/panels/account";
import * as marketPanel from "./ui/panels/market";
import * as plantMenuPanel from "./ui/panels/plantMenu";
import * as friendsPanel from "./ui/panels/friends";
import * as blackMarketPanel from "./ui/panels/blackMarket";
import type { GrowGroup } from "./growAll";
import * as cropInfoPanel from "./ui/panels/cropInfo";
import * as mausoleumPanel from "./ui/panels/mausoleum";
import * as combinerPanel from "./ui/panels/combiner";
import * as raidsPanel from "./ui/panels/raids";
import * as endlessPanel from "./ui/panels/endless";
import * as raidResultPanel from "./ui/panels/raidResult";
import * as questLogPanel from "./ui/panels/questLog";
import * as promptsPanel from "./ui/panels/prompts";
import {
  wireMenuSounds, wireUiToggle, wireFullscreenToggle, wireActionHotkeys, wireRightClickCancel,
  toggleFullscreen,
} from "./ui/hud/inputWiring";
import {
  chip, refreshLifeForceChip, buildTopBar, fitTopBar, refreshAccount, refreshName,
} from "./ui/hud/topBar";
import {
  buildQuests, setQuests, setPeriodicQuests, showPeriodicQuests, questUnlockLine,
} from "./ui/hud/quests";
import { socialBadges, refreshSocialBadges, markInvasionsSeen } from "./ui/hud/socialBadges";
import {
  buildTools, refreshBoostBadge, refreshHeldTool, refreshTools, buildFab, buildTouchCancel,
  collapse, expand,
} from "./ui/hud/toolbar";
import { buildCropHover, showCropHover } from "./ui/hud/cropHover";
export { graveNeededFor } from "./ui/hudTypes";
export type {
  Mode, ObjCard, MenuCard, EpicBossMarketView, ZombieInfo, ObjectActions,
  LevelUpUnlock, LevelUpView, QuestReward, QuestCompleteView, ReceivedView,
  ShedAppearanceOption, ShedAppearanceView,
} from "./ui/hudTypes";


export class Hud {
  mode: Mode = "walk";
  onModeChange: (() => void) | null = null;
  /** Pressing the online sync indicator. Wired by main.ts to send the pending command
   *  batch at once; unset (local farm, visiting) the badge opens the Account menu. */
  onSyncRequested: (() => void) | null = null;
  // Rotate tool tap: main handles it contextually (flip the placement ghost / the
  // carried object / enter the standalone rotate mode). Null falls back to setMode.
  onRotateTool: (() => void) | null = null;
  /** Whether an object is in hand (being placed, or carried by Move). The toolbar's
   *  Store slot turns into "Turn" while it is, so rotating before you drop something
   *  never needed a toolbar button of its own. Main calls refreshHeldTool on change. */
  isHoldingObject: (() => boolean) | null = null;
  /** Saved farm layouts (Storage → Farm Layouts). Unset while visiting. */
  farmLayouts: FarmLayoutsHooks | null = null;
  /** Extra lines for the diagnostics report — the online layer's live state, which is
   *  otherwise invisible in a paste. "Gameplay paused" and "a healthy pause" look
   *  identical without it. Null offline: there is nothing to say. */
  getDiagnosticExtras: (() => Record<string, string>) | null = null;
  // Public (not private) so the extracted panel modules in ui/panels/* can render
  // into the HUD root and read shared services. Treat as internal to the HUD.
  readonly el: HTMLElement;
  writerLock: HTMLElement | null = null;
  writerBanner: HTMLElement | null = null;
  writerTakeover: (() => Promise<boolean>) | null = null;
  tutorialMenuTarget: string | null = null;
  private visitExit: (() => void) | null = null;
  goldEl!: HTMLElement;
  brainsEl!: HTMLElement;
  zombiesEl!: HTMLElement;
  levelEl!: HTMLElement;
  xpFill!: HTMLElement;
  levelChip!: HTMLElement;
  /** Life Force chip: a level badge + progress bar (a ring on portrait phones) whose tap
   *  opens the Life Force panel. Filled in by buildTopBar, refreshed by update(). */
  lfChip!: HTMLElement;
  lfBadge!: HTMLElement;
  lfFill!: HTMLElement;
  xpDetails!: HTMLElement;
  nameEl!: HTMLElement;
  /** Top-bar text that shrinks to fit: the chip values as one row, the nameplate alone. */
  fitChips: HTMLElement | null = null;
  fitVals: HTMLElement[] = [];
  fitKey = "";
  /** Phone portrait: long gold counts abbreviate (100k, 1.2mil). Same query as the
   *  portrait top-bar rules in hud.css. */
  compactMq: MediaQueryList | null = null;
  playStatusEl!: HTMLElement;
  questCol!: HTMLElement;
  questViews: QuestView[] = [];
  questLogModal: ModalHandle | null = null;
  questDetailModal: { id: string; handle: ModalHandle } | null = null;
  periodicViews: PeriodicScopeView[] = [];
  periodicModal: ModalHandle | null = null;
  periodicButton: HTMLButtonElement | null = null;
  /** Set by main.ts. Collecting a finished daily/weekly quest. */
  onPeriodicQuestClaim: ((scope: PeriodicScope, questId: string) => void) | null = null;
  tools: Record<string, HTMLButtonElement> = {};
  menuCol!: HTMLElement;
  toolsBar!: HTMLElement;
  fab!: HTMLButtonElement;
  fabImg!: HTMLImageElement;
  fabCt?: HTMLElement; // count badge on the fab (Insta-Grow uses left)
  touchCancel!: HTMLButtonElement;
  collapsed = false;
  plantCards: MenuCard[] = [];
  zombieCards: MenuCard[] = [];
  blackMarketZombieCards: MenuCard[] = [];
  objectCards: ObjCard[] = []; // shared with panel modules (ui/panels/*)
  farmUpgrades: FarmSizeUpgrade[] = []; // Market Upgrade tab (Farm Size)
  farmer: FarmerCatalog = { heads: [], bodies: [] };
  pets: PetCatalog = { version: 0, pets: [] }; // shared with panel modules
  bossActive = false;
  private plantingCrop: CropConfig | null = null;
  private placingObj: PlaceableDef | null = null;
  private plantLabel!: HTMLElement;
  cropHover!: HTMLElement;
  cropHoverInfo: { name: string; ripe: boolean; remainingMs: number; fertilized: boolean } | null = null;
  cropHoverShownAt = 0;
  cropHoverX = 0;
  cropHoverY = 0;
  private temporaryPanMode: Mode | null = null;
  private battleLoading: HTMLElement | null = null;
  onTemporaryPanChange: (() => void) | null = null;

  get planting(): CropConfig | null {
    return this.plantingCrop;
  }
  get placing(): PlaceableDef | null {
    return this.placingObj;
  }

  constructor(readonly state: GameState, readonly audio: AudioManager, playMode: PlayMode = "local") {
    // Styles are injected by the `import "./ui/hud.css"` at the top of this module.
    this.el = document.getElementById("hud")!;
    this.el.innerHTML = "";
    applyUiScale(this.el);
    this.playMode = playMode;
    buildTopBar(this);
    buildQuests(this);
    this.buildMenu();
    buildTools(this);
    buildFab(this);
    buildTouchCancel(this);
    this.buildPlantLabel();
    this.buildInvadeShortcut();
    buildCropHover(this);
    wireMenuSounds(this);
    wireUiToggle(this);
    wireFullscreenToggle(this);
    wireActionHotkeys(this);
    wireRightClickCancel(this);
    state.onChange(() => this.update());
    this.update();
    // Mobile (esp. landscape) starts with the menu + tools tucked into the corner
    // fab. The capped quest rail remains visible on every farm view.
    // Desktop keeps the full chrome on screen.
    if (isMobile()) {
      collapse(this);
    }
  }

  beginTemporaryPan() {
    if (this.temporaryPanMode !== null) return;
    this.temporaryPanMode = this.mode;
    this.mode = "walk";
    refreshTools(this);
    this.onTemporaryPanChange?.();
  }

  endTemporaryPan() {
    if (this.temporaryPanMode === null) return;
    this.mode = this.temporaryPanMode;
    this.temporaryPanMode = null;
    refreshTools(this);
    this.onTemporaryPanChange?.();
  }

  get isTemporaryPanning(): boolean {
    return this.temporaryPanMode !== null;
  }
  toggleFullscreen() { return toggleFullscreen(this); }
  chip(icon: string): [HTMLElement, HTMLElement] { return chip(this, icon); }
  // Push the current active quests into the left rail. Called by the QuestSystem
  // whenever progress changes; actionable quests are sorted first upstream.
  setQuests(views: QuestView[]) { return setQuests(this, views); }

  /** Push authoritative (or locally generated) daily/weekly state into the HUD. */
  setPeriodicQuests(views: PeriodicScopeView[]) { return setPeriodicQuests(this, views); }
  openPeriodicQuests() { return showPeriodicQuests(this); }
  renderQuestLog(panel: HTMLElement) { return questLogPanel.renderQuestLog(this, panel); }
  renderQuestDetail(panel: HTMLElement, q: QuestView) { return questLogPanel.renderQuestDetail(this, panel, q); }

  /** Objective breakdowns the player has opened, as `questId:line`. Kept across the
   *  re-render every quest event triggers, so an open list stays open while it counts. */
  expandedObjectives = new Set<string>();
  /** An extra line under a quest's reward: "Unlocks: …" or "Also: <item>". */
  questUnlockLine(unlock: QuestRewardInfo, cls: string, prefix = "Unlocks"): HTMLElement { return questUnlockLine(this, unlock, cls, prefix); }

  setPlayStatus(
    mode: PlayMode,
    state: "synced" | "saving" | "working" | "reconnecting" | "cached" = "synced",
    pending = 0,
  ) {
    const statusLabel = mode === "local"
      ? "Saved on this device"
      : state === "synced" ? "Everything synced"
      : state === "saving" ? trMsg`${pending || tr("Some")} change${pending === 1 ? "" : tr("s")} waiting to sync`
      : state === "working" ? trMsg`The farmer still has ${pending || tr("some")} job${pending === 1 ? "" : tr("s")} to finish; if you leave now they are done on your next visit`
      : state === "reconnecting" ? "Reconnecting; changes may be waiting to sync"
      : "Offline view; changes may be waiting to sync";
    this.playStatusEl.className = `play-status ${mode} ${state}`;
    this.playStatusEl.textContent = mode === "local"
      ? tr("LOCAL FARM")
      : state === "cached" ? tr("ONLINE · OFFLINE VIEW")
      : state === "reconnecting" ? tr("ONLINE · RECONNECTING")
      : state === "saving" ? trMsg`ONLINE · SAVING${pending ? trMsg` (${pending})` : ""}`
      : state === "working" ? trMsg`ONLINE · WORKING${pending ? trMsg` (${pending})` : ""}`
      : tr("ONLINE · SYNCED");
    const action = mode === "online" && this.onSyncRequested ? tr("Press to sync now.") : tr("Choose Local or Online.");
    this.playStatusEl.setAttribute(
      "aria-label",
      trMsg`${mode === "local" ? tr("Local Farm") : tr("Online Farm")}: ${tr(statusLabel)}. ${action}`
    );
    this.playStatusEl.title = trMsg`${tr(statusLabel)}. ${action}`;
  }

  // Brief top-center banner for quest completion (messageComplete).
  showToast(msg: string, durationMs = 2600) {
    const t = document.createElement("div");
    t.className = "qtoast";
    t.textContent = tr(msg);
    this.el.appendChild(t);
    window.setTimeout(() => t.classList.add("show"), 10);
    window.setTimeout(() => {
      t.classList.remove("show");
      window.setTimeout(() => t.remove(), 400);
    }, durationMs);
  }

  // Turn `el` (holding a friend code) into a click-to-copy control. Clicking
  // highlights the text (the HUD disables selection globally, so the `copyable`
  // class re-enables it here) and copies it to the clipboard, with a brief toast.
  // Falls back to just highlighting if the clipboard API is unavailable/blocked.
  makeCopyable(el: HTMLElement, text: string) {
    el.classList.add("copyable");
    el.title = tr("Click to copy");
    el.onclick = async () => {
      const sel = window.getSelection();
      if (sel) {
        const r = document.createRange();
        r.selectNodeContents(el);
        sel.removeAllRanges();
        sel.addRange(r);
      }
      try {
        await navigator.clipboard.writeText(text);
        this.showToast(tr("Friend code copied! 📋"));
      } catch {
        this.showToast(tr("Highlighted — press Ctrl+C to copy"));
      }
    };
  }
  // ---- Social notification dots ------------------------------------------------
  // The dot the player sees on the dock, and the ones on the Social hub's tiles and
  // the Invasions tabs, are all painted from THIS one read of live state. Nothing
  // caches a badge: `refreshSocialBadges()` re-asks and repaints, and every action
  // that could change the answer (claiming a gift, answering a request, looking at
  // the invasion history) calls it afterwards.

  /** What is currently waiting for this player across the social surfaces. */
  socialBadges(): SocialBadges { return socialBadges(this); }
  /** Repaint every dot that is currently on screen. Cheap and idempotent: safe to
   *  call after anything at all, which is the point — call sites never have to work
   *  out WHICH badge their action cleared. */
  refreshSocialBadges(): void { return refreshSocialBadges(this); }
  /** The player has now LOOKED at their invasion history: stamp the seen-mark forward
   *  to the newest invasion the server has told us about, which puts the dot out.
   *  `newest` lets a caller that holds fresher data (the History tab, which pulls the
   *  full list) stamp past what bootstrap reported. */
  markInvasionsSeen(newest?: number | null): void { return markInvasionsSeen(this, newest); }

  // Compact icon dock: keeps these secondary destinations visually grouped and
  // clears the middle-right playfield that the old stack of wide pills covered.
  private buildMenu() {
    const items = [
      { label: "Zombies", icon: UI("menu_zombies_icon.png"), shortcut: "Z" },
      { label: "Boosts", icon: `${BASE}assets/boosts/insta_grow.png`, shortcut: "B" },
      { label: "Storage", icon: UI("menu_storage_icon.png"), shortcut: "R" },
      { label: "Market", icon: UI("button_market.png"), shortcut: "M" },
      ...(this.playMode === "online"
        ? [{ label: "Social", icon: UI("button_friends.png"), shortcut: "" }]
        : []),
      { label: "Guide", icon: UI("button_menu.png"), shortcut: "" },
    ];
    const col = document.createElement("div");
    col.className = "menucol";
    this.menuCol = col;
    for (const m of items) {
      const btn = document.createElement("button");
      btn.className = "mbtn";
      btn.dataset.menu = m.label; // stable anchor for the tutorial arrow (menuButton())
      btn.title = m.shortcut ? trMsg`${tr(m.label)} (${m.shortcut})` : tr(m.label);
      const icon = document.createElement("img");
      icon.className = "micon";
      icon.src = m.icon;
      icon.alt = "";
      const g = document.createElement("span");
      g.className = "gbtn";
      g.textContent = tr(m.label);
      btn.append(icon, g);
      btn.onclick = () =>
        m.label === "Market"
          ? this.openMarket()
          : m.label === "Storage"
            ? this.openStorage()
            : m.label === "Boosts"
              ? this.openStorage("Boosts") // the boost inventory (Storage's Boosts tab)
              : m.label === "Zombies"
                ? this.openZombieList()
                : m.label === "Invade"
                  ? this.openRaids()
                  : m.label === "Social"
                    ? this.openSocial()
                    : m.label === "Guide"
                      ? openFarmersGuide(this.el)
                    : this.openPanel(m.label, "Coming soon.");
      col.appendChild(btn);
    }
    this.el.appendChild(col);
    // Paint whatever is already waiting. Boot order is not guaranteed: the inbox and
    // request pulls may land before or after the dock is built, so both ends refresh.
    refreshSocialBadges(this);
  }

  /** Confirm a Market purchase that COMMITS on the tap. Crops and Items deliberately
   *  do not use this: buying one only arms a planting/placement step the player still
   *  has to finish (or cancel with a right-click), so the commitment is already
   *  explicit and a prompt there is pure friction. Everything else — farm size,
   *  ground, farmer parts, pets, an in-place shed/Mausoleum upgrade — spends the
   *  moment the card is tapped, so it asks first (boosts get the quantity dialog
   *  below instead). A free item needs no prompt. */
  confirmPurchase(name: string, cost: number, brains = false): Promise<boolean> {
    if (cost <= 0) return Promise.resolve(true);
    return this.confirmInGame(
      trMsg`Buy ${name}?`,
      trMsg`This costs ${cost.toLocaleString()} ${brains ? tr("brains") : tr("gold")}.`,
      tr("Buy")
    );
  }
  confirmBoostQuantity(b: BoostDef): Promise<number> { return promptsPanel.confirmBoostQuantity(this, b); }
  confirmInGame(title: string, message: string, confirmLabel = "Confirm"): Promise<boolean> { return promptsPanel.confirmInGame(this, title, message, confirmLabel); }
  offerNight(title: string, message: string, nightLabel: string): Promise<boolean> { return promptsPanel.offerNight(this, title, message, nightLabel); }

  /** Whether an invasion result panel is on screen. */
  raidResultOpen(): boolean {
    return !!this.el.querySelector(".raid-res-bg");
  }

  /** Close an open result panel exactly as its Finish button does, running the caller's
   *  onClose (the battle teardown). No-op when none is open. */
  closeRaidResult(): void {
    this.el.querySelector<HTMLButtonElement>(".raid-res-panel .rr-go")?.click();
  }

  /** One-off guidance in Tim Buckwheat's voice, outside the first-run tutorial.
   *  Resolves once the player acknowledges it, so a caller can await it before
   *  moving on. See ui/TimNotice.ts. */
  timSays(message: string, buttonLabel = "OK"): Promise<void> {
    return showTimNotice(this.el, tr(message), buttonLabel);
  }
  showWriterLock(onTakeover: () => Promise<boolean>): void { return promptsPanel.showWriterLock(this, onTakeover); }

  hideWriterLock(): void {
    this.writerLock?.remove();
    this.writerBanner?.remove();
    this.writerLock = null;
    this.writerBanner = null;
    this.writerTakeover = null;
  }

  setBossShortcut(active: boolean, label = "Boss") {
    this.bossActive = active;
    const invade = this.el.querySelector<HTMLButtonElement>(".invade-shortcut");
    if (invade) {
      if (active) invade.dataset.bossTitle = trMsg`${label} active — open raids for details (I)`;
      else delete invade.dataset.bossTitle;
      invade.title = tr(invade.dataset.bossTitle ?? "Invade (I)");
    }
  }
  /** Re-read isHoldingObject (an object was picked up, dropped or armed). */
  refreshHeldTool() { return refreshHeldTool(this); }
  // Hide the right menu + bottom tools into the single bottom-right fab.
  // `chrome-expanded` on #hud lets the stylesheet move the remaining corner chrome
  // out of the way of the two bars — on a portrait phone the bottom-left invasion
  // shortcut sits underneath the tool bar, so it steps aside while they are out.
  collapse() { return collapse(this); }
  expand() { return expand(this); }

  /** Close the topmost closeable overlay (a panel, picker or dialog). Returns whether
   *  one was open; a mandatory screen (no close button) counts as open and stays. */
  closeTopOverlay(): boolean {
    const overlays = Array.from(this.el.querySelectorAll<HTMLElement>(
      ".panelbg, .mkt-bg, .info-bg, .st-bg, .pm-bg, .raid-res-bg, .revive-bg"
    )).filter((el) => el.isConnected && getComputedStyle(el).display !== "none");
    if (!overlays.length) return false;
    const top = overlays.reduce((best, el) => {
      const z = Number.parseInt(getComputedStyle(el).zIndex, 10) || 0;
      const bz = Number.parseInt(getComputedStyle(best).zIndex, 10) || 0;
      return z > bz || (z === bz && (best.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING))
        ? el : best;
    });
    const close = top.querySelector<HTMLElement>(
      ".panelclose, .mkt-close, .info-close, .st-close, .pm-close"
    );
    if (!close) return true; // mandatory result/writer-lock screens stay mandatory
    close.click();
    return true;
  }

  /** The desktop cancel reflex. A right-click closes the topmost panel, or, with none
   *  open, drops whatever is in hand (a tool, a crop, a placement, a carried object)
   *  back to Select. Shared by the farm canvas (main.ts) and the HUD's own surfaces. */
  cancelFromRightClick(): void {
    if (this.closeTopOverlay()) return;
    this.endTemporaryPan();
    if (this.mode !== "walk") this.setMode("walk");
  }

  /** Consume one mobile Back action. The topmost closeable overlay wins, followed
   * by the expanded chrome and then the active farm tool. Returns false only when
   * the browser should perform its normal navigation. */
  handleMobileBack(): boolean {
    if (this.el.classList.contains("tutorial")) return true;
    if (this.el.classList.contains("visiting") && this.visitExit) {
      this.visitExit();
      return true;
    }
    if (this.closeTopOverlay()) return true;
    if (this.el.classList.contains("raiding")) return true;
    if (!this.collapsed) {
      collapse(this);
      return true;
    }
    if (this.mode !== "walk") {
      this.setMode("walk");
      return true;
    }
    return false;
  }

  // Catalog for the plant/zombie picker (built by main from the market data).
  setCatalog(plants: MenuCard[], zombies: MenuCard[]) {
    // This ONE list feeds Market → Crops → Plants and the picker opened from tilled
    // soil. The complete crop-config map in main still restores planted event crops.
    this.plantCards = plants.filter(cropAvailableInMarket).sort(compareCropMarketOrder);
    this.zombieCards = [...zombies].sort((a, b) => a.level - b.level);
  }

  /** Full zombie type catalog for player-to-player trading. Unlike the ordinary
   * crop market, this includes hidden and reward-only types. */
  setBlackMarketCatalog(zombies: MenuCard[]) {
    this.blackMarketZombieCards = [...zombies].sort((a, b) => a.name.localeCompare(b.name));
  }

  // Catalog for the object buy menu (trees / decor).
  setPlaceables(objects: ObjCard[]) {
    this.objectCards = objects;
  }

  // Farm Size upgrade catalog (Market Upgrade tab).
  setUpgrades(mapSize: FarmSizeUpgrade[]) {
    this.farmUpgrades = [...mapSize].sort((a, b) => a.size - b.size);
  }

  // Ground/climate skin catalog (Market Upgrade → Ground).
  climates: ClimateUpgrade[] = [];
  setClimates(climate: ClimateUpgrade[]) {
    this.climates = [...climate];
  }
  /** The farm's currently-applied ground terrain key (e.g. "grass"). */
  getClimate: (() => string) | null = null;
  /** Whether a ground skin (by terrain key) has already been purchased. */
  ownsClimate: ((terrain: string) => boolean) | null = null;
  /** Buy a ground skin (charges gold, applies it). Returns true if it went through. */
  onBuyClimate: ((c: ClimateUpgrade) => boolean | Promise<boolean>) | null = null;
  /** Re-apply an already-owned ground skin for free. */
  onApplyClimate: ((c: ClimateUpgrade) => void) | null = null;

  // Consumable-boost catalog (Market Boosts tab + Storage Boosts inventory).
  boosts: BoostDef[] = []; // shared with panel modules
  setBoosts(boosts: BoostDef[]) {
    this.boosts = boosts;
  }
  setFarmerCatalog(catalog: FarmerCatalog) { this.farmer = catalog; }
  /** Catalog row for a head id reported by the server, for the friends list and the
   *  leaderboard panel. Returns null for an unknown or absent id — a head this build
   *  has no art for must draw nothing rather than silently show a different player's
   *  face. */
  friendHeadPart(headId: number | undefined): FarmerHeadDef | null {
    if (headId === undefined) return null;
    return this.farmer.heads.find((head) => head.id === headId) ?? null;
  }
  setPetCatalog(catalog: PetCatalog) { this.pets = catalog; }
  onBuyFarmerHead: ((head: FarmerHeadDef) => boolean) | null = null;
  onEquipFarmerHead: ((head: FarmerHeadDef) => void) | null = null;
  onEquipFarmerBody: ((body: FarmerBodyDef) => void) | null = null;
  /** Pin the head supplying bonuses, or null to follow the worn one. */
  onEquipFarmerBonusHead: ((headId: number | null) => void) | null = null;
  onBuyPet: ((pet: PetDef) => boolean) | null = null;
  onEquipPet: ((pet: PetDef | null) => void) | null = null;
  /** Every pen's slots at once (petPens.ts): "" is an empty slot. */
  onSetPenPets: ((slots: string[]) => void) | null = null;
  // Buy `qty` packs of a boost into inventory (default 1). Returns how many packs
  // were actually paid for — each pack re-checks funds, so a background spend or
  // harvest between confirm and buy shortens the run instead of overdrafting.
  onBuyBoost: ((def: BoostDef, qty?: number) => number) | null = null;
  onUseBoost: ((def: BoostDef) => void) | null = null;
  /** Whether a farm boost currently has a valid target. Used to prevent no-op uses. */
  canUseBoost: ((def: BoostDef) => boolean) | null = null;

  // Entering placement mode for a bought object (set by main).
  onBuy: ((def: PlaceableDef) => void) | null = null;
  /** Whether the total owned count (placed + stored) reached this item's limit. */
  objectLimitReached: ((def: PlaceableDef) => boolean) | null = null;
  // Storage slots of the currently-placed shed (0 = none). Drives which single
  // shed the Market offers: only the NEXT upgrade above the current tier.
  getShedSlots: (() => number) | null = null;
  /** Every look the placed shed may wear and the one it is wearing, or null when no
   *  shed is placed. Read on every render: an upgrade adds a card to it. */
  getShedAppearance: (() => ShedAppearanceView | null) | null = null;
  /** Dress the placed shed in the appearance `key` (its own key = back to its own
   *  art). Loads the art, applies it and saves. */
  onPickShedAppearance: ((key: string) => void | Promise<void>) | null = null;
  /** Whether a colored grave is placed (gates planting that zombie class). */
  hasGrave: ((color: "Blue" | "Red" | "Silver" | "Obsidian") => boolean) | null = null;
  /** Whether the Plowing Monolith is placed — it moves the plow XP onto harvests,
   *  so the per-harvest XP quoted on crop cards has to account for it. */
  hasPlowFree: (() => boolean) | null = null;
  /** Whether a gift voucher has hit its "1 per farm" limit — you already own that
   *  zombie, or hold an (unused) voucher for it (set by main; spans both Cupid
   *  vouchers, which grant the same zombie). Keyed by the boost key. */
  giftLimitReached: ((boostKey: string) => boolean) | null = null;

  // ---- Market Upgrade tab: Farm Size (set by main) ----
  /** The farm's current NxN dimension (drives owned/next/locked card states). */
  getMapSize: (() => number) | null = null;
  /** The Insta-Grow icon with a red X through it: "Insta-Grow can't touch this". Shown on
   *  a no-Insta-Grow crop's Market card, its plot-menu card and its growing-crop popup. */
  noInstaGrowMark(size: "card" | "popup"): HTMLSpanElement {
    const mark = document.createElement("span");
    mark.className = `no-insta no-insta-${size}`;
    mark.title = tr("Insta-Grow can't speed this up: it takes its full grow time");
    mark.setAttribute("aria-label", tr("Can't be Insta-Grown"));
    const icon = document.createElement("img");
    icon.src = `${BASE}assets/boosts/insta_grow.png`;
    icon.alt = "";
    mark.appendChild(icon);
    return mark;
  }

  /** Tickets of a boost key not yet claimed by a queued plant (main → JobSystem). A
   *  ticket zombie (the Green Flower) is listed only while this is above zero. */
  ticketsFree: ((ticket: string) => number) | null = null;
  /** Zombie cards to offer right now: a ticket zombie only while a ticket is free. */
  plantableZombieCards(): MenuCard[] {
    return this.zombieCards.filter((c) => !c.cfg.ticket || (this.ticketsFree?.(c.cfg.ticket) ?? 0) > 0);
  }
  /** Has the account completed this quest? Gates quest-unlocked farm sizes. */
  isQuestComplete: ((questId: string) => boolean) | null = null;
  /** A quest's display title, for "🔒 Complete <title>". */
  questTitle: ((questId: string) => string | undefined) | null = null;
  /** Buy the farm-size expansion to `size`, paying in the given currency. Returns
   *  true if the purchase went through (charged + field grown); false if gated
   *  (level/funds/out of order). Buying either currency's card grows the farm, which
   *  makes BOTH currency cards for that tier read as owned. */
  onBuyUpgrade: ((size: number, currency: "gold" | "brains") => boolean | Promise<boolean>) | null = null;

  // ---- zombie management + storage hooks (set by main) ----
  /** The current owned-zombie roster (deployed + stored). */
  getRoster: (() => RosterEntry[]) | null = null;
  /** The Zombie Almanac's entry list (every obtainable species + discovery counts). */
  getAlmanac: (() => AlmanacEntryView[]) | null = null;
  /** The Almanac's field notes: the systems a one-line obtain hint cannot explain
   *  (the Zombie Pot, Brain Tickets, the Epic Boss events). Catalog prices and the
   *  event lineup are folded in by main, so the panel just renders what it gets. */
  getAlmanacGuide: (() => AlmanacGuideTopic[]) | null = null;
  /** The Mutation Almanac's entry list: every mutation + its discovery count. */
  getMutationAlmanac: (() => MutationAlmanacEntry[]) | null = null;
  /** The Statistics panel's rows, already resolved and formatted by main.ts (it owns
   *  the catalogs a crop key has to be read through). Null while the game is still
   *  booting, which is the one state in which the Account menu can be opened without
   *  a farm behind it. */
  getStats: (() => StatSection[]) | null = null;
  /** Portrait image URL for a zombie type key (per-type composite). */
  zombiePortraitOf: ((key: string) => string) | null = null;
  /** Set by main: whether a Mutant Monolith stands on this farm (it scales mutation
   *  stat bonuses by 1.1, like a Dino head). */
  hasMutantMonolith: (() => boolean) | null = null;

  /** The farm's always-on stat multipliers, as raids apply them, for stat cards. */
  farmerStatMults(): FarmerStatMults {
    return {
      str: this.state.farmerZombieStrengthMult(),
      dex: this.state.farmerZombieDexMult(),
      con: this.state.farmerZombieLifeMult(),
      mutation: this.state.farmerMutationStrengthMult() * (this.hasMutantMonolith?.() ? 1.1 : 1),
    };
  }
  /** Render one owned zombie with its complete individual mutation mask. `wanted`
   *  reports whether the tile that asked still needs it: each render blocks the main
   *  thread on a GPU readback, and they are queued one per frame, so a panel the
   *  player closes mid-burst must not keep paying for portraits nobody can see. */
  zombieMutationPortraitOf: ((
    key: string,
    mutation: number,
    color?: [number, number, number],
    wanted?: () => boolean,
    /** Draw the mask even when the player has mutations hidden — the Mutation
     *  Almanac only, where suppressing them would empty the catalog. */
    forceMutation?: boolean,
  ) => Promise<string>) | null = null;
  /** One zombie's look changed on this device (its card hid or restored a
   *  mutation). Nothing about the unit itself moved, so the host only has to
   *  reassemble the rigs that are already on screen. */
  onZombieAppearanceChanged: ((id: string) => void) | null = null;
  /** Take a deployed zombie off the farm (into the Mausoleum). */
  onZombieStore: ((id: string) => void | Promise<void>) | null = null;
  /** Change an owned zombie's individual display name. */
  /** Whether the player starred this zombie, and the star's own toggle (false = no such zombie). */
  isZombieFavorite: ((id: string) => boolean) | null = null;
  onZombieFavorite: ((id: string, favorite: boolean) => boolean) | null = null;
  onZombieRename: ((id: string, name: string) => string | null) | null = null;
  /** Put a stored zombie back on the farm. */
  onZombieDeploy: ((id: string) => void | Promise<void>) | null = null;
  /** Whether a Mausoleum exists to store zombies in (gates the Store action). */
  canStoreZombies: (() => boolean) | null = null;
  /** Mausoleum storage-slot capacity (shown as fixed slots). The placed building's
   *  tier decides it, so it is read on every render, not cached. 0 = none placed. */
  getMausoleumCap: (() => number) | null = null;
  /** The placed Mausoleum's own tier slots (no perk bonus): the upgrade ladder's rung. */
  getMausoleumTierSlots: (() => number) | null = null;
  /** The next Mausoleum tier the placed building can be upgraded to, or null when
   *  none is placed / it is already the top tier. */
  getMausoleumUpgrade: (() => { name: string; cost: number; brains: boolean; slots: number } | null) | null = null;
  /** Pay for and apply that upgrade (charges, swaps the building in place). */
  onMausoleumUpgrade: (() => void | Promise<void>) | null = null;
  /** Whether the farm has a free army slot (gates the Deploy action). */
  canDeployZombie: (() => boolean) | null = null;
  // ---- saved line-ups ("Zombie Teams", opened from the Mausoleum) ----
  /** The saved teams, newest last. Read on every render — never cached. */
  getTeams: (() => ZombieTeam[]) | null = null;
  /** Persist an edited team list (create / rename / re-pick / delete). */
  onTeamsChange: ((teams: ZombieTeam[]) => void) | null = null;
  /** Put exactly these zombies on the farm and everyone else in the Mausoleum.
   *  Returns what actually moved, or null when the move was refused outright
   *  (offline gameplay gate) — in which case main.ts has already explained why. */
  onTeamAssemble: ((memberIds: string[]) => Promise<TeamAssembleResult | null>) | null = null;
  /** How many zombies the farm can field at once (the team picker's cap). */
  getArmyCap: (() => number) | null = null;
  /** Whether an incoming zombie has anywhere to land — a free army slot, or a free
   *  slot in a Mausoleum that is actually placed. Advisory only: the server decides
   *  for real when the delivery is claimed. */
  canTakeZombieDelivery: (() => boolean) | null = null;
  /** Select a deployed zombie and center the camera on it. */
  onZombieLocate: ((id: string) => void) | null = null;
  /** Permanently sell an owned zombie for gold (after confirmation). */
  onZombieSell: ((id: string) => void | Promise<void>) | null = null;
  /** Market pricing of a zombie type — drives the gold sell payout shown on the
   *  detail card (brain prices convert at 1,000 gold per brain). */
  zombieBaseCost: ((key: string) => number) | null = null;
  zombieCostsBrains: ((key: string) => boolean) | null = null;
  getBlackMarketOrders: ((query: {
    kind: BlackMarketOrderKind; zombieClass?: string; zombieGroup?: string;
    currency?: BlackMarketCurrency;
    sort?: "newest" | "price_asc" | "price_desc"; mine?: boolean;
  }) => Promise<BlackMarketListResponse>) | null = null;
  onCreateBlackMarketOrder: ((input:
    | { kind: "SELL_ZOMBIE"; unitId: string; price: number; currency: BlackMarketCurrency }
    | { kind: "BUY_ZOMBIE"; zombieKey: string; mutated: boolean; mutationRequired?: number; mutationAny?: boolean;
        price: number; currency: BlackMarketCurrency }
  ) => Promise<BlackMarketMutationResponse>) | null = null;
  onCancelBlackMarketOrder: ((orderId: string) => Promise<BlackMarketMutationResponse>) | null = null;
  /** Bump one of the player's own open posts back to the top of "newest" and restart
   *  its three-day life. Rejects with `repost_cooldown` when it is bumped too soon. */
  onRepostBlackMarketOrder: ((orderId: string) => Promise<BlackMarketMutationResponse>) | null = null;
  onFulfillBlackMarketOrder: ((order: BlackMarketOrderView, unitId?: string) => Promise<BlackMarketMutationResponse>) | null = null;
  /** The caller's settled-but-uncollected trades (both sides). */
  getBlackMarketFulfillments: (() => Promise<BlackMarketFulfillmentView[]>) | null = null;
  /** Collect one settled trade: takes delivery of the zombie it owes (returning the
   *  unit that landed) and the payment the market held for it, and acknowledges it.
   *  `paid` is that payment, in the post's own currency (0 when there was none).
   *  Rejects with `no_room` when a delivery has nowhere to go. */
  onCollectBlackMarketOrder:
    ((orderId: string, awaitingClaim: boolean) =>
      Promise<{ claimed: ClaimedUnit | null; paid: number }>) | null = null;
  /** Completed-trade ledger (both roles) + lifetime aggregates. */
  getBlackMarketHistory: (() => Promise<BlackMarketHistoryResponse>) | null = null;
  /** The speed-grow (Insta-Grow) boost + a live owned-count getter, for the
   *  growing-crop info window. Null when no grow boost exists in the catalog. */
  getSpeedGrowBoost: (() => { name: string; icon: string; count: () => number } | null) | null = null;
  /** Grow Many (game/growMany.ts): the crop types still growing, and Insta-Growing a chosen
   *  number of each. */
  growAll: { groups: () => GrowGroup[]; grow: (amounts: ReadonlyMap<string, number>) => number } | null = null;
  /** Take a stored item back out of the shed to place it (free). */
  onRetrieveItem: ((key: string) => void) | null = null;
  /** Permanently sell one stored placeable without placing it first. */
  onSellStoredItem: ((key: string) => Promise<boolean> | boolean) | null = null;
  /** Permanently sell several stored placeables in one go. Takes one entry per
   *  selected slot, so a key repeats to sell that many copies of it. Returns the
   *  gold paid, or null when the player backed out or nothing could be sold. */
  onSellStoredItems: ((keys: string[]) => Promise<number | null>) | null = null;
  /** What that same selection would pay, priced copy by copy (two Hedges can be
   *  worth different gold). Drives the live total on the multi-select bar. */
  getStoredSellTotal: ((keys: string[]) => number) | null = null;

  // ---- Received rewards (raid loot / quest items) hooks (set by main) ----
  /** Resolve the current Received bucket into displayable reward cards. */
  getReceived: (() => ReceivedView[]) | null = null;
  /** Claim a boost/currency reward at `index` (adds it to inventory/currency). */
  onClaimReceived: ((index: number) => void) | null = null;
  /** Place a decoration reward at `index` on the farm (enters placement mode). */
  onPlaceReceived: ((index: number) => void) | null = null;
  /** Put a decoration reward at `index` straight into the shed, without placing it
   *  on the farm first. Returns false when the shed has no room for it. */
  onStoreReceived: ((index: number) => Promise<boolean> | boolean) | null = null;
  /** Permanently sell a sellable decoration directly from Received. */
  onSellReceived: ((index: number) => Promise<boolean> | boolean) | null = null;
  /** Sell several Received decorations in one go (Received -> Sell Multiple), by
   *  Received index. Returns the gold paid, or null when the player backed out or
   *  nothing could be sold. */
  onSellReceivedMany: ((indices: number[]) => Promise<number | null>) | null = null;
  /** What that same selection would pay, for the live total on the select bar. */
  getReceivedSellTotal: ((indices: number[]) => number) | null = null;

  // ---- Zombie Pot (combiner) hooks (set by main) ----
  /** Current combine status for the combiner panel. */
  getPotStatus:
    | (() => {
        busy: boolean;
        ready: boolean;
        remainingMs: number;
        totalMs: number;
        monolith: boolean;
        canCollect: boolean;
        /** Is there a placed Mausoleum with a free slot to collect the child into? */
        canStore: boolean;
        pending: {
          keyA: string; keyB: string; maskA: number; maskB: number;
          colorA?: [number, number, number]; colorB?: [number, number, number];
        } | null;
        /** The finished zombie, set only once the combine is ready to collect. */
        result: {
          key: string; name: string; mutation: number;
          color?: [number, number, number];
        } | null;
      })
    | null = null;
  /** Start combining two owned zombies by id. */
  onCombine: ((idA: string, idB: string) => boolean | Promise<boolean>) | null = null;
  /** Is this species a Special? The Pot asks before using one up in slot 2. */
  isSpecialZombie: ((key: string) => boolean) | null = null;
  /** Collect a finished combine; returns the new zombie's name (or null).
   *  `stored` sends the child straight to the Mausoleum instead of the farm. */
  onCollectCombine: ((stored?: boolean) => string | null | Promise<string | null>) | null = null;
  /** Spend one Insta-Grow on the open pot's running combine. The tool has always been
   *  able to do this by tapping the pot; this is the same action offered from the panel
   *  the player is already looking at. Returns false when nothing was spent. */
  onPotInstaGrow: (() => boolean) | null = null;
  /** Open the ordinary Move / Rotate / Store sheet for the Pot this panel belongs to.
   *  A tapped Pot opens THIS panel instead of that sheet, so without a way through
   *  the building itself would be unmovable and unstorable — the same trap the
   *  Memorial Statue was in (see memorial.ts onObjectOptions). */
  onPotObjectOptions: (() => void) | null = null;
  /** Tears down the open combiner's countdown ticker. Held on the instance because
   *  openCombiner can replace a panel it did not build, and dropping that panel's
   *  DOM does not stop the interval its closure owns. */
  combinerStop: (() => void) | null = null;
  /** Same contract as combinerStop, for the raid-select panel's cooldown ticker. */
  raidSelectStop: (() => void) | null = null;

  // ---- raid hooks (set by main) ----
  /** All invasions as cards (unlock/lock state resolved against player level). */
  getRaidCards: (() => RaidCardView[]) | null = null;
  /** Eligible army + default selection for the Army screen. */
  getRaidParty: (() => RaidPartyView) | null = null;
  /** Live cooldown (ms left, 0 = ready) + Invasion Voucher and Brain Ticket counts. */
  getRaidStatus: (() => {
    cooldownMs: number;
    voucherCount: number;
    brainTicketCount: number;
  }) | null = null;
  /** Battle-consumable stock for a raid: owned Concentration + Golden Dice, the most
   *  dice worth spending on this raid (its rare-tier depth), and owned Brain Tickets. */
  getRaidBoosts: ((raidId: number) => {
    concentration: number;
    dice: number;
    maxDice: number;
    brainTickets: number;
  }) | null = null;
  /** Launch the live battle scene for the chosen party. Returns true if it took over
   *  (it will show the result itself on finish); false means it declined (cooldown /
   *  a raid already running). There is no instant/auto-resolve fallback. `opts` carries
   *  the voucher/concentration/dice choices. */
  onLaunchRaid: ((raidId: number, partyIds: string[], opts: RaidLaunchOpts) => boolean | Promise<boolean>) | null = null;
  onOpenEndless: (() => void) | null = null;
  /** Whether Endless Mode is launched (the Worker's bootstrap `endlessEnabled`). The
   *  Invade list shows its card only while this says yes. */
  endlessAvailable: (() => boolean) | null = null;
  /** A local farm's Endless: played on the device and never ranked, so no Leaderboard. */
  endlessLocal = false;
  // ---- limited Epic Boss hooks ----
  getEpicBossView: (() => EpicBossMarketView[]) | null = null;
  onActivateEpicBoss: ((bossId: string) => boolean | Promise<boolean>) | null = null;
  onEndEpicBoss: (() => boolean | Promise<boolean>) | null = null;
  onLaunchEpicBoss: ((
    partyIds: string[], payment: EpicBossPayment, concentration?: boolean,
  ) => boolean | Promise<boolean>) | null = null;
  /** How many Concentration the player owns, for the Epic Boss picker's toggle. The
   *  raid picker reads its whole boost stock through getRaidBoosts, but an epic fight
   *  takes no voucher, dice or ticket -- only this one. */
  getEpicBossConcentration: (() => number) | null = null;

  // ---- save profiles (set by main) ----
  /** Current profile index (active id + all profiles). */
  getProfiles: (() => ProfileIndex) | null = null;
  /** Switch to a profile: flush the current game, point the index, reload. */
  onSwitchProfile: ((id: string) => void) | null = null;
  /** Create a new (fresh-game) profile and switch to it. */
  onCreateProfile: ((name: string) => void) | null = null;
  /** Rename a profile in place (no reload). */
  onRenameProfile: ((id: string, name: string) => void) | null = null;
  /** Delete a non-active profile and its save (no reload). */
  onDeleteProfile: ((id: string) => void) | null = null;
  /** Current independent farm mode and direct switch to the other farm. */
  playMode: PlayMode = "local";
  onSwitchFarm: ((mode: PlayMode) => void) | null = null;
  /** Cap how many frames are drawn each second. */
  onSetFrameRate: ((rate: FrameRate) => void) | null = null;
  /** Save the chosen language on this device and reload into it. */
  onSetLanguage: ((language: Language) => Promise<void>) | null = null;
  /** Download this farm's progress as a file. Set in BOTH modes: the file is a plain
   *  SaveGame either way, and Local Farm's Import is the only thing that reads one. */
  onExportSave: (() => void) | null = null;
  /** Settings' "Announcements → Read": reopen the posted announcements. Null in an offline
   *  build, where there is no service to post any (see main.ts). */
  onOpenAnnouncements: (() => void) | null = null;
  onImportLocal: ((raw: string) => boolean) | null = null;
  onResetLocal: (() => void) | null = null;
  /** Settings' "Check for Updates": poll the service worker on demand. Null where
   *  no service worker can exist (see main.ts / pwa.ts). */
  onCheckForUpdate: (() => Promise<UpdateCheckResult>) | null = null;
  // ---- friends (offline stub; set by main) ----
  /** The current friends list. */
  getFriends: (() => Friend[]) | null = null;
  /** Add a local friend by name (no reload). */
  onAddFriend: ((name: string) => void) | null = null;
  /** Remove a friend by id (no reload). */
  onRemoveFriend: ((id: string) => void | Promise<void>) | null = null;
  /** Gift one brain to a friend. Returns true if the gift was sent (false if
   *  gated — e.g. once the daily limit lands). */
  onGiftBrain: ((id: string) => boolean) | null = null;

  // ---- online social layer (set by main; all null = offline-only) ----
  /** Whether a game server is configured at all (enables the sign-in UI). */
  onlineAvailable: (() => boolean) | null = null;
  /** Whether the player is signed in to the server (online friends + gifts). */
  socialOnline: (() => boolean) | null = null;
  /** The signed-in player's name + shareable friend code (null when signed out). */
  myAccount: (() => { name: string; friendCode: string } | null) | null = null;
  /** Render Google's sign-in button into the given element. */
  renderAuthButton: ((el: HTMLElement) => void) | null = null;
  /** Sign out (flushes + reloads into offline mode). */
  onSignOut: (() => void) | null = null;
  /** Permanently delete this farm — the online account and all its rows, or the
   *  local save. Resolves to an error code, or null once the farm is gone (at
   *  which point the implementation reloads, so nothing after it runs). */
  onDeleteAccount: (() => Promise<string | null>) | null = null;
  /** Change the signed-in player's display name. Resolves to a refusal, or null.
   *  Carries the server's `reason` alongside the code because the two refusals need
   *  opposite advice — see `usernameRefusalMessage`, which both name-picking
   *  surfaces render through. */
  onSetUsername: ((name: string) => Promise<UsernameRefusal | null>) | null = null;
  /** Pull the latest friends list from the server into the cache. */
  refreshFriends: (() => Promise<void>) | null = null;
  /** Add a friend by their shared code. Resolves to an error code, or null on success. */
  onAddFriendCode: ((code: string) => Promise<string | null>) | null = null;
  /** Send a brain via the server. Resolves to an error code, or null on success. */
  onGiftBrainOnline: ((friendId: string) => Promise<string | null>) | null = null;
  /** Open a read-only view of this friend's farm (by account id + display name). */
  onVisitFriend: ((friendId: string, name: string) => void) | null = null;
  /** Launch a friend invasion against this friend (online only): opens the PvP army
   *  picker, then the battle. Nobody risks anything; the winner takes boosts. */
  onInvadeFriend: ((friendId: string, name: string) => void) | null = null;
  /** You + your accepted friends with the numbers the friend leaderboard ranks
   *  (Social → Leaderboard, ui/panels/leaderboard.ts). One server round trip. */
  getFriendLeaderboard: (() => Promise<FriendLeaderboardEntry[]>) | null = null;
  getHollyBoard: (() => Promise<HollyBoard>) | null = null;
  getEndlessLeaderboard: ((mode: "endless" | "nightmare", board: "all-time" | "weekly") => Promise<EndlessLeaderboardEntry[]>) | null = null;
  // ---- Invasions panel hooks (online only; see ui/panels/invasions.ts) ----
  /** Whether the deployed Worker accepts friend invasions (bootstrap capability).
   *  The Social hub shows the Invasions entry only when this is true, so the whole
   *  feature launches (and parks) with the Worker's PVP_ENABLED var alone. */
  pvpAvailable: (() => boolean) | null = null;
  /** When the newest settled invasion against this farm finished, on the SERVER clock
   *  (bootstrap `social.lastInvadedAt`), or null for "never". Compared against the
   *  device's own seen-mark to decide the Invasions dot — see social/badges.ts. */
  getLastInvadedAt: (() => number | null) | null = null;
  /** The player's current level, for the invasion level gate's client-side face. */
  getPlayerLevel: (() => number) | null = null;
  /** History + stats + claim backlog, in one server round trip. */
  getPvpOverview: (() => Promise<PvpOverviewView | null>) | null = null;
  /** Scout one friend's defense before attacking (score, tier, line-up). */
  onScoutPvpDefense: ((friendId: string) => Promise<PvpScoutView | null>) | null = null;
  /** The player's own defense loadout + how attackers would meet it. */
  getPvpDefense: (() => Promise<PvpDefenseInfoView | null>) | null = null;
  /** Save (or clear, with []) the authored defense order. Error code or null. */
  onSavePvpDefense: ((unitIds: string[]) => Promise<string | null>) | null = null;
  /** Fight your own defense, to see whether it holds. Opens the army picker and then
   *  the ordinary PvP battle against your own snapshot — no session, no rewards, no
   *  daily cap, and no row in anyone's history. */
  onTestPvpDefense: (() => void) | null = null;
  /** Claim every outstanding defense reward. Null = nothing granted. */
  onClaimAllPvpDefense:
    | (() => Promise<{ claimed: number; rewards: PvpRewardView[] } | null>)
    | null = null;
  /** Open the replay viewer for one recorded fight. */
  onWatchPvpReplay: ((sessionId: string) => void) | null = null;
  /** Pull the gift inbox from the server into the cache. */
  refreshInbox: (() => Promise<void>) | null = null;
  /** Cached unclaimed gifts addressed to me. */
  getInbox: (() => { id: string; fromName: string }[]) | null = null;
  /** Claim a gift (credited server-side). Resolves to what it paid out, to null if
   *  it had already been opened (nothing credited, nothing to reveal), or to an
   *  error message to show the player. Contents are rolled when the gift is SENT, so
   *  they are unknown here until the claim comes back. `refreshInbox: false` skips
   *  the post-claim inbox pull so "Open all" costs one refresh, not one per gift. */
  onClaimGift:
    | ((id: string, opts?: { refreshInbox?: boolean }) => Promise<GiftReward | null | string>)
    | null = null;
  /** Pull pending incoming friend requests into the cache. */
  refreshRequests: (() => Promise<void>) | null = null;
  /** Cached pending incoming friend requests (people asking to befriend me). */
  getRequests: (() => { fromAccountId: string; name: string }[]) | null = null;
  /** Accept a pending request. Resolves to an error code, or null on success. */
  onAcceptRequest: ((fromAccountId: string) => Promise<string | null>) | null = null;
  /** Reject / withdraw a pending request. */
  onRejectRequest: ((accountId: string) => Promise<void>) | null = null;
  /** Block an account (tears down any edge + request). */
  onBlockFriend: ((accountId: string) => Promise<void>) | null = null;
  /** Rotate my friend code. Resolves to the new code, or null on failure. */
  onRotateCode: (() => Promise<string | null>) | null = null;
  /** List this account's live devices/sessions for the Account menu. */
  onListSessions:
    | (() => Promise<{ id: string; label: string | null; lastUsedAt: number; current: boolean }[]>)
    | null = null;
  /** Revoke one other device by id. Resolves true on success. */
  onRevokeSession: ((id: string) => Promise<boolean>) | null = null;

  /** Current night-lighting state (set by main; null = feature absent). */
  getNight: (() => boolean) | null = null;
  /** Toggle the night lighting layer (dev-only). */
  onSetNight: ((on: boolean) => void) | null = null;
  /** Player-facing lighting mode. Auto follows the device's local clock. */
  getDayNightMode: (() => DayNightMode) | null = null;
  onSetDayNightMode: ((mode: DayNightMode) => void) | null = null;
  /** The farmer's night lantern. Also toggled by tapping him after dark. */
  getFarmerLantern: (() => boolean) | null = null;
  onSetFarmerLantern: ((on: boolean) => void) | null = null;
  /** Whether tapping the farmer toggles that lantern at all. Off leaves the Settings
   *  row as the only switch, so the tap falls through to the ground under him. */
  getFarmerLanternTap: (() => boolean) | null = null;
  onSetFarmerLanternTap: ((on: boolean) => void) | null = null;
  /** Current farm-background (foliage density) choice. */
  getFarmBackground: (() => FarmBackground) | null = null;
  /** Change the farm background — rebuilds the foliage ring live. */
  onSetFarmBackground: ((bg: FarmBackground) => void) | null = null;
  /** How zombies are drawn on this device (body tint source + whether mutations show).
   *  Applies live, everywhere a zombie is visible: farm, raids, cards and menus. */
  getZombieAppearance: (() => ZombieAppearancePrefs) | null = null;
  onSetZombieAppearance: ((prefs: ZombieAppearancePrefs) => void) | null = null;

  /** Hide/show the farm chrome (top bar, tools, menus) so the live battle scene
   *  can take over the screen. Raid panels stay visible. */
  setRaiding(on: boolean) {
    this.el.classList.toggle("raiding", on);
    if (!on) this.setBattleLoading(false);
  }

  /** The screen between "the farm went away" and "the battle is on screen".
   *
   *  Entering a battle hides the farm and every piece of farm chrome, and the battle's
   *  own HUD — bars, timer, Retreat — is drawn INSIDE the scene. So for as long as the
   *  scene is loading there is nothing on screen at all: just the stage's clear colour,
   *  which is the farm's grass green. Reported as an Epic Boss "not loading" and taking
   *  the player to a green screen, and it was reported as a crash rather than as a wait
   *  because a blank screen does not look like loading. It says so now. */
  setBattleLoading(on: boolean, label = "Loading battle…") {
    if (!on) {
      this.battleLoading?.remove();
      this.battleLoading = null;
      return;
    }
    if (!this.battleLoading) {
      this.battleLoading = document.createElement("div");
      this.battleLoading.className = "battle-loading";
      const spinner = document.createElement("div");
      spinner.className = "battle-loading-spinner";
      const text = document.createElement("div");
      text.className = "battle-loading-label";
      text.setAttribute("aria-live", "polite");
      this.battleLoading.append(spinner, text);
      this.el.appendChild(this.battleLoading);
    }
    const text = this.battleLoading.querySelector(".battle-loading-label");
    if (text) text.textContent = tr(label);
  }

  // ---- Tim Buckwheat guided tutorial seams (used by TutorialController) ----
  /** Mount the tutorial's DOM layer into the HUD (above all panels). */
  mountTutorial(el: HTMLElement) {
    this.el.appendChild(el);
  }
  /** Toggle the input-gating `.tutorial` class on #hud (enables the tap blocker). */
  setTutorialGating(on: boolean) {
    this.el.classList.toggle("tutorial", on);
    if (!on) {
      this.setTutorialMenuTarget(null);
      // The tutorial's menu beats expand the chrome, and nothing during the run can
      // collapse it again (the fab is pointer-events-gated). Return mobile to its
      // collapsed baseline so the player is not left with the tool bar out and — on
      // portrait — the invade shortcut the tutorial just taught hidden beneath it.
      if (isMobile()) collapse(this);
    }
  }
  /** Select the sole menu control allowed by the current tutorial beat. Invade
   *  uses the bottom-left shortcut — the portrait chrome-expanded hide rule is
   *  scoped to `:not(.tutorial)` so that beat's one allowed control stays visible. */
  setTutorialMenuTarget(label: string | null) {
    this.el.querySelectorAll(".tut-highlight").forEach((el) => el.classList.remove("tut-highlight"));
    this.tutorialMenuTarget = label;
    this.tutorialTarget(label)?.classList.add("tut-highlight");
  }
  tutorialTarget(label: string | null): HTMLElement | null {
    if (!label) return null;
    if (label === "Invade") return this.el.querySelector<HTMLElement>(".invade-shortcut");
    // The tools live in the bottom-right corner button while collapsed, in the bar once out.
    if (label === "Tools") return this.collapsed ? this.fab : this.toolsBar;
    if (label === "LifeForce") return this.lfChip ?? null;
    return this.menuCol?.querySelector<HTMLElement>(`[data-menu="${label}"]`) ?? null;
  }
  /** Whether the mobile FAB currently hides the menu column (arrow needs expand). */
  get isCollapsed(): boolean {
    return this.collapsed;
  }

  // Enter/leave the read-only "visiting a friend's farm" view. Hides all
  // farm-editing chrome (via the .visiting class) and shows a banner naming whose
  // farm this is with an Exit button (onExit returns to the player's own farm).
  setVisiting(on: boolean, name?: string, onExit?: () => void) {
    this.el.classList.toggle("visiting", on);
    this.visitExit = on ? (onExit ?? null) : null;
    this.el.querySelector(".visit-banner")?.remove();
    if (!on) return;
    const banner = document.createElement("div");
    banner.className = "visit-banner";
    const eye = document.createElement("span");
    eye.className = "vb-eye";
    eye.textContent = tr("👁 Visiting");
    const who = document.createElement("span");
    who.className = "vb-name";
    who.textContent = name ? trMsg`${name}'s farm` : tr("a friend's farm");
    const exit = document.createElement("button");
    exit.className = "vb-exit";
    exit.textContent = tr("Exit");
    exit.onclick = () => onExit?.();
    banner.append(eye, who, exit);
    this.el.appendChild(banner);
  }

  // The Market: authentic parchment panel with category tabs + real cards.
  // Picking a crop/zombie enters planting mode; picking an object enters
  // placement mode. Cards show cost, sell value, level locks, and affordability.
  closeMarket() {
    document.querySelector("#hud .mkt-bg")?.remove();
  }
  openMarket(initialTab?: string) { return marketPanel.openMarket(this, initialTab); }
  refreshEpicBossArmy() { return marketPanel.refreshEpicBossArmy(this); }

  // The tool-shed Storage menu: parchment/wood panel, a red STORAGE banner with
  // grass/flower flanks, and tabs Items / Pets / Boosts / Received. Item capacity
  // comes from the placed shed's tier; pets and received are unlimited.
  // Opened by clicking the shed, Pet Pen, or the Storage button.
  // Storage panel (Items/Pets/Boosts/Received) lives in ui/panels/storage.ts.
  // `managePen`: the index of the Pet Pen being managed (Field.petPens order).
  openStorage(initialTab?: string, managePen: number | false = false) {
    openStoragePanel(this, initialTab, managePen);
  }
  openPlantMenu(onPick: (cfg: CropConfig) => void, opts?: { onlyKey?: string }) { return plantMenuPanel.openPlantMenu(this, onPick, opts); }

  // Settings + Developer menus live in ui/panels/settings.ts; these forward the
  // Hud instance. buildAccountBlock/buildDevicesBlock are called by openProfiles.
  openSettings() { openSettingsPanel(this); }
  openDevMenu() { openDevMenuPanel(this); }
  openProfiles() { return accountPanel.openProfiles(this); }
  private openSocial() { return friendsPanel.openSocial(this); }
  openBlackMarket(initialKind: BlackMarketOrderKind = "BUY_ZOMBIE", selectedUnitId?: string) { return blackMarketPanel.openBlackMarket(this, initialKind, selectedUnitId); }

  /** Single-zombie inspect modal (used by main.ts taps and the Mausoleum). */
  openZombieInfo(info: ZombieInfo, refresh?: () => void) {
    openZombieInfoPanel(this, info, refresh);
  }

  /** A tapped Memorial Statue: its occupant's read-only card, or the graveyard to
   *  pick one from. */
  openMemorial(view: MemorialView) {
    openMemorialPanel(this, view);
  }
  openCropInfo(getInfo: () => { name: string; isZombie: boolean; ripe: boolean; remainingMs: number; noInstaGrow?: boolean } | null, opts: { readOnly?: boolean } = {}) { return cropInfoPanel.openCropInfo(this, getInfo, opts); }

  // The "Zombies" tab (right bar): the My Zombies roster + the Zombie Almanac
  // collection, both rendered by ui/panels/zombies.ts.
  openZombieList(tab?: ZombiesPanelTab) {
    openZombiesPanel(this, tab);
  }
  openMausoleum() { return mausoleumPanel.openMausoleum(this); }
  openCombiner() { return combinerPanel.openCombiner(this); }
  openRaids() { return raidsPanel.openRaids(this); }
  openRaidArmy(raid: RaidCardView, useVoucher = false, armElite = false) { return raidsPanel.openRaidArmy(this, raid, useVoucher, armElite); }
  openPvpArmy(friendName: string, onLaunch: (orderedIds: string[]) => void) { return raidsPanel.openPvpArmy(this, friendName, onLaunch); }

  /** Endless hub (owner, 2026-11-08: every Endless screen is a rehash of an existing one).
   *  Endless is a card in the Invade list like any invasion: this stores what the server said
   *  about the account's run and shows it in the Invade screen's detail pane. */
  /** The day's free normal Endless run is still unused (set before openEndlessHub). */
  endlessFreeRun = false;
  /** Dr. Groundhog's portrait, for the Endless card (set by main). */
  endlessPortrait = "";
  /** A loot item's picture for the Endless tallies (set by main). */
  endlessLootIcon: ((item: { name: string; key?: string; kind?: string }) => string) | null = null;
  endlessHub: {
    active: { sessionId: string; mode: "endless" | "nightmare"; wave: number; stage: "battle" | "boss-choice"; loot?: EndlessBossLoot[]; stopLabel?: string } | null;
    onStart: (mode: "endless" | "nightmare", orderedIds: string[], startTier: number, concentration: boolean) => void;
    onResume: () => void;
    onEnd: () => void;
  } | null = null;
  /** Set while the Invade screen is open: selects the Endless card and draws its detail. */
  showEndlessDetail: (() => void) | null = null;
  openEndlessHub(active: { sessionId: string; mode: "endless" | "nightmare"; wave: number; stage: "battle" | "boss-choice"; loot?: EndlessBossLoot[]; stopLabel?: string } | null, onStart: (mode: "endless" | "nightmare", orderedIds: string[], startTier: number, concentration: boolean) => void, onResume: () => void, onEnd: () => void) { return endlessPanel.openEndlessHub(this, active, onStart, onResume, onEnd); }
  openEndlessOrder(units: readonly { id: string; name: string; key?: string }[], current: readonly string[], onDone: (order: string[]) => void) { return endlessPanel.openEndlessOrder(this, units, current, onDone); }
  openEndlessTally(opts: {
    title: string; win: boolean; rows: readonly (readonly [string, string])[]; loot: readonly LootDrop[];
    lootLabel?: string; body?: HTMLElement;
    actions: readonly { label: string; onClick: () => void | boolean | Promise<void | boolean>; ref?: (button: HTMLButtonElement) => void }[];
  }): () => void { return endlessPanel.openEndlessTally(this, opts); }
  openEndlessBossChoice(view: EndlessBossView, onChoose: (choices: EndlessBossChoices) => void, onEnd: () => void, onHome: () => void) { return endlessPanel.openEndlessBossChoice(this, view, onChoose, onEnd, onHome); }
  openRaidResult(view: RaidResultView, onClose?: () => void) { return raidResultPanel.openRaidResult(this, view, onClose); }
  openZombieRevival(zombies: {
      id: string;
      key: string;
      name: string;
      typeName: string;
      portrait: string;
      mutation: number;
      color?: [number, number, number];
    }[], brains: number, onResolve: (reviveIds: string[]) => Promise<boolean> | boolean) { return raidResultPanel.openZombieRevival(this, zombies, brains, onResolve); }
  setRaidResultLoot(loot: LootDrop[], gold: number) { return raidResultPanel.setRaidResultLoot(this, loot, gold); }
  setRaidResultNotice(message: string) { return raidResultPanel.setRaidResultNotice(this, message); }
  setRaidResultCropUnlocks(names: string[]) { return raidResultPanel.setRaidResultCropUnlocks(this, names); }
  setRaidResultBrains(brains: number) { return raidResultPanel.setRaidResultBrains(this, brains); }

  /** Celebratory "LEVEL UP" popup listing what the new level unlocked (invasions,
   *  market items, boosts). Fired from GameState.onLevelUpCb via main.ts.
   *  `onClose` fires when the celebration is dismissed (see renderLevelUp). */
  openLevelUp(view: LevelUpView, onClose?: () => void) {
    renderLevelUp(this.el, view, onClose);
  }

  /** Celebratory "QUEST COMPLETE" popup showing the finished quest + its reward,
   *  styled like the level-up popup. Fired from the QuestSystem via main.ts. Only
   *  one shows at a time; a queued list (main.ts) feeds them in one after another. */
  openQuestComplete(view: QuestCompleteView) {
    renderQuestComplete(this.el, view, () => this.onQuestCompleteClosed?.());
  }

  /** Called when a quest-complete popup is dismissed, so main can show the next
   *  queued one (quests can complete in bursts — e.g. several on a raid return). */
  onQuestCompleteClosed: (() => void) | null = null;

  // A compact Move / Store / Sell action popup for a placed farm object, shown
  // when it's tapped in Select mode.
  openObjectActions(o: ObjectActions) {
    renderObjectActions(this.el, o);
  }

  private openPanel(title: string, body: string) {
    renderInfoPanel(this.el, title, body);
  }

  private buildInvadeShortcut() {
    const btn = document.createElement("button");
    btn.className = "invade-shortcut";
    const img = document.createElement("img");
    img.src = UI("button_invade.png");
    const label = document.createElement("span");
    label.className = "invade-label";
    label.textContent = tr("Invade");
    const timer = document.createElement("span");
    timer.className = "invade-timer";
    const refresh = () => {
      const ms = this.getRaidStatus?.().cooldownMs ?? 0;
      timer.hidden = ms <= 0;
      timer.textContent = ms > 0 ? tr(fmtCooldown(ms)) : "";
      btn.title = tr(btn.dataset.bossTitle
        ?? (ms > 0 ? `Next invasion in ${tr(fmtCooldown(ms))} (I)` : "Invade now (I)"));
    };
    refresh();
    window.setInterval(refresh, 1000);
    btn.append(timer, img, label);
    btn.onclick = () => this.openRaids();
    this.el.appendChild(btn);
  }
  showCropHover(info: { name: string; ripe: boolean; remainingMs: number; fertilized: boolean } | null, x = 0, y = 0) { return showCropHover(this, info, x, y); }

  setMode(m: Mode) {
    this.plantingCrop = null; // switching tools exits crop-planting mode
    this.placingObj = null; // ...and object-placement mode
    this.plantLabel.style.display = "none";
    this.mode = this.mode === m ? "walk" : m;
    refreshTools(this);
    if (this.onModeChange) this.onModeChange();
  }

  private buildPlantLabel() {
    this.plantLabel = document.createElement("div");
    this.plantLabel.className = "plant-label";
    this.el.appendChild(this.plantLabel);
  }

  // Enter (def) or leave (null) "placing an object" mode: a label says what's
  // being placed; persists across taps so you can place several, until cleared.
  setPlacing(def: PlaceableDef | null) {
    this.placingObj = def;
    if (def) {
      this.plantingCrop = null;
      this.mode = "place";
      this.plantLabel.textContent = trMsg`Placing: ${tr(def.name)}`;
      this.plantLabel.style.display = "flex";
    } else {
      if (this.mode === "place") this.mode = "walk";
      this.plantLabel.style.display = "none";
    }
    refreshTools(this);
    if (this.onModeChange) this.onModeChange();
  }

  // Enter (cfg) or leave (null) "planting a specific crop" mode: the Plant tool
  // shows as active and a label says what's being planted. Persists across taps on
  // tilled plots until the caller clears it (e.g. tapping non-tilled ground).
  setPlanting(cfg: CropConfig | null) {
    // Defense: refuse a zombie crop whose colored grave isn't owned (cards are
    // already locked in the picker/market, so this only guards stray callers).
    if (cfg?.unlockGrave && this.hasGrave && !this.hasGrave(cfg.unlockGrave)) return;
    this.plantingCrop = cfg;
    if (cfg) {
      this.mode = "plant";
      this.plantLabel.textContent = trMsg`Planting: ${tr(cfg.name)}`;
      this.plantLabel.style.display = "flex";
    } else {
      if (this.mode === "plant") this.mode = "walk";
      this.plantLabel.style.display = "none";
    }
    refreshTools(this);
    if (this.onModeChange) this.onModeChange();
  }

  update() {
    const compact = this.compactMq?.matches && this.state.gold >= 100_000;
    this.goldEl.textContent = compact ? tr(compactGold(this.state.gold)) : tr(String(this.state.gold));
    if (this.goldEl.parentElement) this.goldEl.parentElement.title = compact ? tr(this.state.gold.toLocaleString()) : "";
    this.brainsEl.textContent = tr(String(this.state.brains));
    this.zombiesEl.textContent = trMsg`${this.state.zombieCount}/${this.state.zombieMax}`;
    this.levelEl.textContent = tr(String(this.state.level));
    fitTopBar(this);
    this.xpFill.style.width = `${Math.round(this.state.levelProgress * 100)}%`;
    this.levelChip.style.setProperty("--xp", `${Math.round(this.state.levelProgress * 100)}%`);
    refreshLifeForceChip(this);
    const levelXp = this.state.levelXp;
    const xpText = levelXp
      ? trMsg`${levelXp.current.toLocaleString()} / ${levelXp.required.toLocaleString()} XP`
      : tr("Max level");
    this.xpDetails.textContent = tr(xpText);
    this.levelChip.setAttribute("aria-label", trMsg`Level ${this.state.level}: ${xpText}`);
    refreshBoostBadge(this); // keep the equipped-boost uses badge in sync
    refreshName(this);
  }
  /** Re-read the signed-in account name into the nameplate. Called by main once the
   *  account wiring (myAccount) is in place, since the nameplate is otherwise only
   *  refreshed on the next HUD update tick — so right after sign-in it would briefly
   *  show the default name. The nameplate is the entry point to the Profile menu, so
   *  it should show the real name immediately. */
  refreshAccount() { return refreshAccount(this); }
}
