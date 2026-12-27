import {
  type PluginClientContext,
  type PluginScreenProps,
  type PluginSidebarItemProps,
  usePaseo,
  useRpc,
  useSettings,
  useTranslation,
} from "@getpaseo/plugin/client";
import { Icon, SidebarRow, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { type ComponentType, useEffect, useMemo, useRef, useState } from "react";
import { Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { archiveSettings, withArchivedMany } from "../shared/archive";
import type { DesignKind } from "../shared/design";
import { homeLayoutSettings, type HomeSection, sectionOpen } from "../shared/home-layout";
import { getCover, type HomeDesign, type HomeProject, importDesign, initCanvas, listHome } from "../shared/rpc";
import { canPickFiles, designCardNativeId, fileToBase64, parseDesignCardNativeId, pickZip, watchFileDrops, watchMarqueeSelect, watchScreenContextMenu } from "./files";
import { messages } from "./i18n";
import { PLUGIN_ICON_SVG } from "./icons";
import { createDesign, openDesign } from "./open";
import { startCanvas } from "./pills";
import { Thumbnail } from "./thumbnail";

export const HOME_SCREEN_ID = "home";

type Tab = "prototype" | "other";
type Fidelity = "wireframe" | "high";
const TABS: Tab[] = ["prototype", "other"];
const CARD_MIN = 230;
const GAP = 20;
const THUMB_RATIO = 10 / 16;

type Colors = PluginScreenProps["theme"]["colors"];

export function HomeSidebarItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return (
    <SidebarRow
      icon={{ svg: PLUGIN_ICON_SVG }}
      active={currentScreen?.screenId === HOME_SCREEN_ID}
      onPress={() => openScreen({ screenId: HOME_SCREEN_ID })}
    />
  );
}

interface Card extends HomeDesign {
  workspaceId: string;
  directory: string;
  project: string;
  where: string;
}

function dedupeCards(cards: Card[], filter: string | null): Card[] {
  const scoped = filter ? cards.filter((card) => card.workspaceId === filter) : cards;
  const best = new Map<string, Card>();
  for (const card of scoped) {
    const key = `${card.project}\0${card.slug}`;
    const previous = best.get(key);
    if (!previous || card.updatedAt > previous.updatedAt) best.set(key, card);
  }
  return [...best.values()].sort((a, b) => b.updatedAt - a.updatedAt);
}

function projectLabel(project: HomeProject): string {
  return project.workspace && project.workspace !== project.project ? `${project.project} · ${project.workspace}` : project.project;
}

function cardKey(card: { project: string; slug: string }): string {
  return `${card.project}\0${card.slug}`;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function relativeTime(at: number, now: number, locale: string): string {
  const seconds = Math.round((at - now) / 1000);
  const steps: [Intl.RelativeTimeFormatUnit, number][] = [
    ["year", 31_536_000],
    ["month", 2_592_000],
    ["week", 604_800],
    ["day", 86_400],
    ["hour", 3_600],
    ["minute", 60],
  ];
  try {
    const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
    for (const [unit, size] of steps) {
      if (Math.abs(seconds) >= size) return format.format(Math.round(seconds / size), unit);
    }
    return format.format(0, "minute");
  } catch {
    return new Date(at).toLocaleDateString();
  }
}

/** Pressable's web-only hover state. */
type PressState = { pressed: boolean; hovered?: boolean };

export function homeScreen(client: PluginClientContext): ComponentType<PluginScreenProps> {
  return function HomeScreen(props) {
    return <Home {...props} client={client} />;
  };
}

function Home({ theme, layout, navigation, client }: PluginScreenProps & { client: PluginClientContext }) {
  const colors = theme.colors;
  const compact = layout.compact;
  const paseo = usePaseo();
  const { t, locale } = useTranslation(messages);
  const callListHome = useRpc(listHome);
  const callInitCanvas = useRpc(initCanvas);
  const callImportDesign = useRpc(importDesign);
  const toast = useToast();
  const archive = useSettings(archiveSettings);
  const layoutPrefs = useSettings(homeLayoutSettings);

  const home = useQuery({
    queryKey: ["home"],
    queryFn: () => callListHome({}),
    refetchInterval: 8000,
  });
  const projects = home.data?.projects ?? [];

  const cards = useMemo<Card[]>(
    () =>
      projects
        .flatMap((project) =>
          project.designs.map((design) => ({
            ...design,
            workspaceId: project.workspaceId,
            directory: project.directory,
            project: project.project,
            where: projectLabel(project),
          })),
        )
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [projects],
  );

  const [tab, setTab] = useState<Tab>("prototype");
  const [fidelity, setFidelity] = useState<Fidelity>("high");
  const kind: DesignKind = tab === "prototype" ? (fidelity === "wireframe" ? "wireframe" : "prototype") : tab;
  const [brief, setBrief] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [dropping, setDropping] = useState(false);
  const menuOpen = picking || adding;
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ card: Card; x: number; y: number } | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [marquee, setMarquee] = useState<{ x: number; y: number; width: number; height: number } | null>(null);
  const [sections, setSections] = useState({ recent: true, earlier: true, archived: true });
  const marqueeAt = useRef(0);

  // New designs go where the user last designed, else to the most recently active workspace.
  const recentCards = cards.filter((card) => !card.archived && !card.inherited);
  const target = projects.find((project) => project.workspaceId === picked) ?? projects.find((project) => project.workspaceId === recentCards[0]?.workspaceId) ?? projects[0] ?? null;
  const designed = projects.filter((project) => project.designs.some((design) => !design.archived && !design.inherited));
  const recentShown = useMemo(() => dedupeCards(cards.filter((card) => !card.archived && !card.inherited), filter), [cards, filter]);
  const earlierShown = useMemo(() => dedupeCards(cards.filter((card) => card.inherited && !card.archived), filter), [cards, filter]);
  const archivedShown = useMemo(() => dedupeCards(cards.filter((card) => card.archived), filter), [cards, filter]);
  const menuCards = useMemo(() => [...recentShown, ...earlierShown, ...archivedShown], [recentShown, earlierShown, archivedShown]);
  const selectedCards = useMemo(() => menuCards.filter((card) => selected.has(cardKey(card))), [menuCards, selected]);
  const layoutReady = layoutPrefs.status === "ready" ? layoutPrefs.values : null;

  async function run(key: string, task: () => Promise<void>) {
    if (busy) return;
    setBusy(key);
    setError(null);
    try {
      await task();
    } catch (failure) {
      setError(t("error", { error: describe(failure) }));
    } finally {
      setBusy(null);
    }
  }

  function create() {
    const text = brief.trim();
    if (!text || !target) return;
    void run("create", async () => {
      await createDesign({
        client,
        paseo,
        navigation,
        initCanvas: () => startCanvas(target.workspaceId, () => callInitCanvas({ workspaceId: target.workspaceId })),
        workspaceId: target.workspaceId,
        known: target.designs.map((design) => design.slug),
        kind,
        brief: text,
      });
      setBrief("");
      void home.refetch();
    });
  }

  async function importZip(dropped?: File | null) {
    if (!target || busy) return;
    if (dropped === null) {
      setError(t("dropZipOnly"));
      return;
    }
    const file = dropped ?? (await pickZip());
    if (!file) return;
    void run("import", async () => {
      const { slug, title, kept } = await callImportDesign({ workspaceId: target.workspaceId, base64: await fileToBase64(file) });
      toast.show(kept.length ? t("designImportedKept", { title, files: kept.join(", ") }) : t("designImported", { title }));
      void home.refetch();
      await openDesign({ client, paseo, navigation, workspaceId: target.workspaceId, directory: target.directory, slug, agentId: null });
    });
  }

  async function setArchivedMany(cards: Card[], archived: boolean) {
    if (cards.length === 0) return;
    if (archive.status !== "ready") {
      setError(t("error", { error: archive.status === "loading" ? t("archiveLoading") : archive.error }));
      return;
    }
    const next = withArchivedMany(archive.values.archived, cards, archived);
    const saved = await archive.save({ archived: next }, archive.revision);
    if (!saved) setError(t("error", { error: archive.saveError ?? t("archiveFailed") }));
    else {
      setMenu(null);
      setSelected(new Set());
      void home.refetch();
    }
  }

  async function toggleSection(section: HomeSection) {
    const open = !sections[section];
    const next = { ...sections, [section]: open };
    setSections(next);
    if (layoutPrefs.status !== "ready") return;
    const saved = await layoutPrefs.save(
      { recentOpen: next.recent, earlierOpen: next.earlier, archivedOpen: next.archived },
      layoutPrefs.revision,
    );
    if (!saved) setError(t("error", { error: layoutPrefs.saveError ?? t("layoutFailed") }));
  }

  function open(card: Card) {
    if (Date.now() - marqueeAt.current < 400) return;
    void run(`${card.workspaceId}/${card.slug}`, () =>
      openDesign({
        client,
        paseo,
        navigation,
        workspaceId: card.workspaceId,
        directory: card.directory,
        slug: card.slug,
        agentId: card.agentId,
      }),
    );
  }

  const styles = useMemo(() => makeStyles(colors, compact), [colors, compact]);

  // A zip dropped anywhere on the screen imports into the picked project.
  const screenRef = useRef<View>(null);
  const listRef = useRef<View>(null);
  const importRef = useRef(importZip);
  importRef.current = importZip;
  useEffect(() => {
    const host = screenRef.current as unknown as HTMLElement | null;
    if (!canPickFiles || !host?.addEventListener) return;
    return watchFileDrops(host, {
      enter: () => setDropping(true),
      leave: () => setDropping(false),
      drop: (file) => void importRef.current(file),
    });
  }, []);
  const menuCardsRef = useRef(menuCards);
  menuCardsRef.current = menuCards;
  useEffect(() => {
    const host = screenRef.current as unknown as { addEventListener?: Function; removeEventListener?: Function } | null;
    return watchScreenContextMenu(host, (x, y, cardId) => {
      const parsed = cardId ? parseDesignCardNativeId(cardId) : null;
      const card = parsed ? menuCardsRef.current.find((candidate) => candidate.workspaceId === parsed.workspaceId && candidate.slug === parsed.slug) : undefined;
      if (!card) {
        setMenu(null);
        return;
      }
      setSelected((current) => (current.has(cardKey(card)) ? current : new Set([cardKey(card)])));
      const screen = screenRef.current as unknown as { measureInWindow?: (cb: (sx: number, sy: number) => void) => void } | null;
      if (screen?.measureInWindow) screen.measureInWindow((sx, sy) => setMenu({ card, x: x - sx, y: y - sy }));
      else setMenu({ card, x, y });
    });
  }, []);
  const menuCardsSelectRef = useRef(menuCards);
  menuCardsSelectRef.current = menuCards;
  useEffect(() => {
    const host = listRef.current as unknown as { addEventListener?: Function; removeEventListener?: Function; getBoundingClientRect?: () => DOMRect } | null;
    return watchMarqueeSelect(host, {
      onChange: setMarquee,
      onClear: () => setSelected(new Set()),
      onCommit: (cardIds) => {
        marqueeAt.current = Date.now();
        const next = new Set<string>();
        for (const id of cardIds) {
          const parsed = parseDesignCardNativeId(id);
          const card = parsed ? menuCardsSelectRef.current.find((candidate) => candidate.workspaceId === parsed.workspaceId && candidate.slug === parsed.slug) : undefined;
          if (card) next.add(cardKey(card));
        }
        setSelected(next);
      },
    });
  }, []);
  const recentOpenPref = layoutReady ? sectionOpen(layoutReady, "recent") : null;
  const earlierOpenPref = layoutReady ? sectionOpen(layoutReady, "earlier") : null;
  const archivedOpenPref = layoutReady ? sectionOpen(layoutReady, "archived") : null;
  useEffect(() => {
    if (recentOpenPref === null || earlierOpenPref === null || archivedOpenPref === null) return;
    setSections({ recent: recentOpenPref, earlier: earlierOpenPref, archived: archivedOpenPref });
  }, [recentOpenPref, earlierOpenPref, archivedOpenPref]);
  const now = Date.now();

  const canCreate = brief.trim() !== "" && target !== null && busy === null;
  const newDesign = (
    // React Native Web gives every view its own stacking context, so the open project menu
    // lifts each ancestor above what follows it.
    <View style={[styles.newColumn, menuOpen && styles.raised]}>
      <View style={[styles.card, menuOpen && styles.raised]}>
        <View style={styles.tabs} accessibilityRole="tablist">
          {TABS.map((option) => {
            const on = option === tab;
            return (
              <Pressable
                key={option}
                accessibilityRole="tab"
                accessibilityState={{ selected: on }}
                onPress={() => setTab(option)}
                style={(state) => [styles.tab, on && styles.tabOn, !on && (state as PressState).hovered && styles.tabHover]}
              >
                <Text style={[styles.tabText, on && styles.tabTextOn]}>{t(`kind_${option}`)}</Text>
              </Pressable>
            );
          })}
        </View>

        <View style={styles.cardBody}>
          {tab === "prototype" ? (
            <View style={styles.fidelities} accessibilityRole="radiogroup">
              {(["wireframe", "high"] as const).map((option) => {
                const on = option === fidelity;
                return (
                  <Pressable
                    key={option}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: on }}
                    onPress={() => setFidelity(option)}
                    style={(state) => [styles.fidelity, on && styles.fidelityOn, !on && (state as PressState).hovered && styles.fidelityHover]}
                  >
                    <FidelityPreview kind={option} colors={colors} />
                    <Text style={[styles.fidelityText, on && styles.fidelityTextOn]}>{t(option === "high" ? "highFidelity" : "kind_wireframe")}</Text>
                  </Pressable>
                );
              })}
            </View>
          ) : null}

          <View style={[styles.composer, menuOpen && styles.composerRaised]}>
            <TextInput
              value={brief}
              onChangeText={setBrief}
              multiline
              placeholder={t("briefPlaceholder")}
              placeholderTextColor={colors.foregroundMuted}
              accessibilityLabel={t("briefPlaceholder")}
              style={styles.brief}
              onKeyPress={(event) => {
                const key = event.nativeEvent as { key: string; metaKey?: boolean; ctrlKey?: boolean };
                if (key.key === "Enter" && (key.metaKey || key.ctrlKey)) create();
              }}
            />
            <View style={styles.composerBar}>
              <View style={styles.barLeft}>
              {canPickFiles ? (
                <View>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t("add")}
                    disabled={busy !== null}
                    onPress={() => setAdding((value) => !value)}
                    style={(state) => [styles.plus, ((state as PressState).hovered || adding) && styles.hover]}
                  >
                    <Icon name={busy === "import" ? "Loader" : "Plus"} size={16} color={colors.foregroundMuted} />
                  </Pressable>
                  {adding ? (
                    <>
                      <Pressable accessibilityLabel={t("close")} onPress={() => setAdding(false)} style={styles.backdrop} />
                      <View style={[styles.popover, styles.popoverNarrow]}>
                        <View style={{ padding: 4 }}>
                          <Pressable
                            accessibilityRole="menuitem"
                            disabled={!target}
                            onPress={() => {
                              setAdding(false);
                              void importZip();
                            }}
                            style={(state) => [styles.option, (state as PressState).hovered && styles.hover]}
                          >
                            <Icon name="Upload" size={14} color={colors.foregroundMuted} />
                            <Text style={styles.optionText} numberOfLines={1}>
                              {t("importDesign")}
                            </Text>
                          </Pressable>
                        </View>
                      </View>
                    </>
                  ) : null}
                </View>
              ) : null}
              <View style={styles.anchor}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("project")}
                  disabled={projects.length === 0}
                  onPress={() => {
                    setQuery("");
                    setPicking((value) => !value);
                  }}
                  style={(state) => [styles.chip, ((state as PressState).hovered || picking) && styles.hover]}
                >
                  <Icon name="Folder" size={14} color={colors.foregroundMuted} />
                  <Text style={styles.chipText} numberOfLines={1}>
                    {target ? target.project : home.isLoading ? "…" : t("noProjects")}
                  </Text>
                  <Icon name="ChevronDown" size={13} color={colors.foregroundMuted} />
                </Pressable>
                {picking ? (
                  <>
                    <Pressable accessibilityLabel={t("close")} onPress={() => setPicking(false)} style={styles.backdrop} />
                    <View style={styles.popover}>
                      {projects.length > 6 ? (
                        <TextInput
                          value={query}
                          onChangeText={setQuery}
                          autoFocus
                          placeholder={t("searchProjects")}
                          placeholderTextColor={colors.foregroundMuted}
                          style={styles.search}
                        />
                      ) : null}
                      <ScrollView style={{ maxHeight: 280 }} contentContainerStyle={{ padding: 4 }}>
                        {projects
                          .filter((project) => !query.trim() || projectLabel(project).toLowerCase().includes(query.trim().toLowerCase()))
                          .map((project) => {
                            const on = project === target;
                            return (
                              <Pressable
                                key={project.workspaceId}
                                accessibilityRole="menuitem"
                                onPress={() => {
                                  setPicked(project.workspaceId);
                                  setPicking(false);
                                }}
                                style={(state) => [styles.option, (state as PressState).hovered && styles.hover]}
                              >
                                <Text style={styles.optionText} numberOfLines={1}>
                                  {project.project}
                                  {project.workspace !== project.project ? <Text style={styles.optionMuted}>{`  ${project.workspace}`}</Text> : null}
                                </Text>
                                {on ? <Icon name="Check" size={14} color={colors.foreground} /> : null}
                              </Pressable>
                            );
                          })}
                      </ScrollView>
                    </View>
                  </>
                ) : null}
              </View>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("create")}
                disabled={!canCreate}
                onPress={create}
                style={(state) => [styles.send, !canCreate && styles.sendOff, canCreate && (state as PressState).hovered && styles.createHover]}
              >
                <Icon name={busy === "create" ? "Loader" : "ArrowUp"} size={16} color={canCreate || busy === "create" ? colors.accentForeground : colors.foregroundMuted} />
              </Pressable>
            </View>
          </View>
        </View>
      </View>

      {error ? <Text style={styles.error}>{error}</Text> : null}
    </View>
  );

  return (
    <View ref={screenRef} style={styles.screen}>
      {dropping ? (
        <View pointerEvents="none" style={styles.dropOverlay}>
          <Icon name="Upload" size={22} color={colors.foreground} />
          <Text style={styles.dropText}>{target ? target.project : ""}</Text>
        </View>
      ) : null}
      {compact ? null : newDesign}
      <View ref={listRef} collapsable={false} style={{ flex: 1, overflow: "hidden" }}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.listPane}>
        {compact ? newDesign : null}
        {selectedCards.length > 0 ? (
          <View style={styles.selectionBar}>
            <Text style={styles.selectionText}>{t("selectedCount", { count: selectedCards.length })}</Text>
            {selectedCards.some((card) => !card.archived) ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => void setArchivedMany(selectedCards.filter((card) => !card.archived), true)}
                style={(state) => [styles.selectionAction, (state as PressState).hovered && styles.hover]}
              >
                <Icon name="Archive" size={14} color={colors.foregroundMuted} />
                <Text style={styles.optionText}>{t("archiveSelected")}</Text>
              </Pressable>
            ) : null}
            {selectedCards.some((card) => card.archived) ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => void setArchivedMany(selectedCards.filter((card) => card.archived), false)}
                style={(state) => [styles.selectionAction, (state as PressState).hovered && styles.hover]}
              >
                <Icon name="ArchiveRestore" size={14} color={colors.foregroundMuted} />
                <Text style={styles.optionText}>{t("unarchiveSelected")}</Text>
              </Pressable>
            ) : null}
            <Pressable accessibilityRole="button" onPress={() => setSelected(new Set())} style={(state) => [styles.selectionAction, (state as PressState).hovered && styles.hover]}>
              <Text style={styles.optionText}>{t("clearSelection")}</Text>
            </Pressable>
          </View>
        ) : null}
        <View style={styles.listHeader}>
          <SectionHeader
            title={t("recent")}
            open={sections.recent}
            colors={colors}
            styles={styles}
            onToggle={() => void toggleSection("recent")}
          />
          {designed.length > 1 ? (
            <View style={styles.filters}>
              {[null, ...designed.map((project) => project.workspaceId)].map((id) => {
                const on = filter === id;
                const project = designed.find((candidate) => candidate.workspaceId === id);
                return (
                  <Pressable
                    key={id ?? "all"}
                    onPress={() => setFilter(id)}
                    style={(state) => [styles.filter, on && styles.kindOn, !on && (state as PressState).hovered && styles.hover]}
                  >
                    <Text style={[styles.kindText, on && styles.kindTextOn]} numberOfLines={1}>
                      {project ? projectLabel(project) : t("allProjects")}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          ) : null}
        </View>
        {home.error ? <Text style={styles.error}>{t("error", { error: describe(home.error) })}</Text> : null}
        {sections.recent && home.data && recentShown.length === 0 ? <Text style={styles.muted}>{t("emptyTitle")}</Text> : null}
        {sections.recent ? (
        <Grid
          cards={recentShown}
          colors={colors}
          styles={styles}
          busy={busy}
          selected={selected}
          meta={(card) => {
            const parts = [card.where, relativeTime(card.updatedAt, now, locale)];
            if (card.openComments > 0) parts.push(t("openComments", { count: card.openComments }));
            return parts.join(" · ");
          }}
          onOpen={open}
          onMenu={(card, x, y) => {
            const host = screenRef.current as unknown as { measureInWindow?: (cb: (sx: number, sy: number) => void) => void } | null;
            if (host?.measureInWindow) host.measureInWindow((sx, sy) => setMenu({ card, x: x - sx, y: y - sy }));
            else setMenu({ card, x, y });
          }}
        />
        ) : null}
        {earlierShown.length > 0 ? (
          <>
            <SectionHeader
              title={t("earlierDesigns")}
              open={sections.earlier}
              colors={colors}
              styles={styles}
              onToggle={() => void toggleSection("earlier")}
            />
            {sections.earlier ? (
            <Grid
              cards={earlierShown}
              colors={colors}
              styles={styles}
              busy={busy}
              selected={selected}
              meta={(card) => {
                const parts = [card.where, relativeTime(card.updatedAt, now, locale)];
                if (card.openComments > 0) parts.push(t("openComments", { count: card.openComments }));
                return parts.join(" · ");
              }}
              onOpen={open}
              onMenu={(card, x, y) => {
                const host = screenRef.current as unknown as { measureInWindow?: (cb: (sx: number, sy: number) => void) => void } | null;
                if (host?.measureInWindow) host.measureInWindow((sx, sy) => setMenu({ card, x: x - sx, y: y - sy }));
                else setMenu({ card, x, y });
              }}
            />
            ) : null}
          </>
        ) : null}
        {archivedShown.length > 0 ? (
          <>
            <SectionHeader
              title={t("archived")}
              open={sections.archived}
              colors={colors}
              styles={styles}
              onToggle={() => void toggleSection("archived")}
            />
            {sections.archived ? (
            <Grid
              cards={archivedShown}
              colors={colors}
              styles={styles}
              busy={busy}
              selected={selected}
              meta={(card) => {
                const parts = [card.where, relativeTime(card.updatedAt, now, locale)];
                if (card.openComments > 0) parts.push(t("openComments", { count: card.openComments }));
                return parts.join(" · ");
              }}
              onOpen={open}
              onMenu={(card, x, y) => {
                const host = screenRef.current as unknown as { measureInWindow?: (cb: (sx: number, sy: number) => void) => void } | null;
                if (host?.measureInWindow) host.measureInWindow((sx, sy) => setMenu({ card, x: x - sx, y: y - sy }));
                else setMenu({ card, x, y });
              }}
            />
            ) : null}
          </>
        ) : null}
      </ScrollView>
      {marquee ? <View pointerEvents="none" style={[styles.marquee, { left: marquee.x, top: marquee.y, width: marquee.width, height: marquee.height }]} /> : null}
      </View>
      {menu ? (
        <>
          <Pressable accessibilityLabel={t("close")} onPress={() => setMenu(null)} style={styles.backdrop} />
          <View style={[styles.cardMenu, { left: menu.x, top: menu.y }]}>
            {(() => {
              const grouped = selected.has(cardKey(menu.card)) && selectedCards.length > 1;
              const targets = grouped ? selectedCards : [menu.card];
              const archiveTargets = targets.filter((card) => !card.archived);
              const restoreTargets = targets.filter((card) => card.archived);
              return (
                <>
                  {archiveTargets.length > 0 ? (
                    <Pressable
                      accessibilityRole="menuitem"
                      onPress={() => void setArchivedMany(archiveTargets, true)}
                      style={(state) => [styles.option, (state as PressState).hovered && styles.hover]}
                    >
                      <Icon name="Archive" size={14} color={colors.foregroundMuted} />
                      <Text style={styles.optionText}>{grouped && archiveTargets.length > 1 ? t("archiveSelected") : t("archiveDesign")}</Text>
                    </Pressable>
                  ) : null}
                  {restoreTargets.length > 0 ? (
                    <Pressable
                      accessibilityRole="menuitem"
                      onPress={() => void setArchivedMany(restoreTargets, false)}
                      style={(state) => [styles.option, (state as PressState).hovered && styles.hover]}
                    >
                      <Icon name="ArchiveRestore" size={14} color={colors.foregroundMuted} />
                      <Text style={styles.optionText}>{grouped && restoreTargets.length > 1 ? t("unarchiveSelected") : t("unarchiveDesign")}</Text>
                    </Pressable>
                  ) : null}
                </>
              );
            })()}
          </View>
        </>
      ) : null}
    </View>
  );
}

/** A tiny page sketch: outlines for a wireframe, filled colour for high fidelity. */
function FidelityPreview({ kind, colors }: { kind: Fidelity; colors: Colors }) {
  const wire = kind === "wireframe";
  const block = (style: object) => (wire ? { borderWidth: 1, borderColor: colors.foregroundMuted, borderStyle: "dashed" as const, ...style } : style);
  return (
    <View style={{ height: 58, borderRadius: 6, padding: 7, gap: 5, backgroundColor: colors.surface0, overflow: "hidden" }}>
      <View style={[{ height: 8, borderRadius: 2 }, block({ backgroundColor: wire ? "transparent" : colors.accent, width: "60%" })]} />
      <View style={{ flexDirection: "row", gap: 5, flex: 1 }}>
        <View style={[{ flex: 1, borderRadius: 3 }, block({ backgroundColor: wire ? "transparent" : colors.surface2 })]} />
        <View style={{ flex: 1, gap: 4 }}>
          <View style={[{ height: 4, borderRadius: 2 }, block({ backgroundColor: wire ? "transparent" : colors.foregroundMuted })]} />
          <View style={[{ height: 4, width: "70%", borderRadius: 2 }, block({ backgroundColor: wire ? "transparent" : colors.border })]} />
          <View style={[{ height: 9, width: "55%", marginTop: "auto", borderRadius: 3 }, block({ backgroundColor: wire ? "transparent" : colors.accent })]} />
        </View>
      </View>
    </View>
  );
}

function SectionHeader({
  title,
  open,
  colors,
  styles,
  onToggle,
}: {
  title: string;
  open: boolean;
  colors: Colors;
  styles: Styles;
  onToggle: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      accessibilityLabel={title}
      onPress={onToggle}
      style={(state) => [styles.sectionHeader, (state as PressState).hovered && styles.hover]}
    >
      <Icon name={open ? "ChevronDown" : "ChevronRight"} size={16} color={colors.foregroundMuted} />
      <Text style={styles.heading}>{title}</Text>
    </Pressable>
  );
}

function Grid({
  cards,
  colors,
  styles,
  busy,
  selected,
  meta,
  onOpen,
  onMenu,
}: {
  cards: Card[];
  colors: Colors;
  styles: Styles;
  busy: string | null;
  selected: Set<string>;
  meta: (card: Card) => string;
  onOpen: (card: Card) => void;
  onMenu: (card: Card, x: number, y: number) => void;
}) {
  const [width, setWidth] = useState(0);
  const columns = Math.max(1, Math.floor((width + GAP) / (CARD_MIN + GAP)));
  const cardWidth = width > 0 ? Math.floor((width - GAP * (columns - 1)) / columns) : 0;
  return (
    <View style={styles.grid} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      {cardWidth > 0
        ? cards.map((card) => (
            <DesignCard
              key={`${card.workspaceId}/${card.slug}`}
              card={card}
              width={cardWidth}
              colors={colors}
              styles={styles}
              opening={busy === `${card.workspaceId}/${card.slug}`}
              selected={selected.has(cardKey(card))}
              meta={meta(card)}
              onOpen={() => onOpen(card)}
              onMenu={(x, y) => onMenu(card, x, y)}
            />
          ))
        : null}
    </View>
  );
}

function DesignCard({
  card,
  width,
  colors,
  styles,
  opening,
  selected,
  meta,
  onOpen,
  onMenu,
}: {
  card: Card;
  width: number;
  colors: Colors;
  styles: Styles;
  opening: boolean;
  selected: boolean;
  meta: string;
  onOpen: () => void;
  onMenu: (x: number, y: number) => void;
}) {
  const callGetCover = useRpc(getCover);
  const cover = useQuery({
    queryKey: ["cover", card.workspaceId, card.slug, card.updatedAt],
    queryFn: () => callGetCover({ workspaceId: card.workspaceId, slug: card.slug }),
    enabled: Platform.OS === "web" && card.error === null,
    staleTime: Infinity,
    placeholderData: (previous) => previous,
  });
  const thumbHeight = Math.round(width * THUMB_RATIO);
  return (
    <Pressable
      nativeID={designCardNativeId(card.workspaceId, card.slug)}
      accessibilityRole="button"
      accessibilityLabel={card.title}
      onPress={onOpen}
      onLongPress={() => onMenu(24, 24)}
      style={(state) => [{ width, opacity: opening ? 0.6 : 1 }]}
    >
      {(state) => (
        <>
          <View style={[styles.thumb, selected && styles.thumbSelected, (state as PressState).hovered && styles.thumbHover]}>
            <Thumbnail cover={cover.data?.cover ?? null} width={width - 2} height={thumbHeight} background={colors.surface2} />
          </View>
          <Text style={styles.cardTitle} numberOfLines={1}>
            {card.title}
          </Text>
          <Text style={styles.cardMeta} numberOfLines={1}>
            {card.error ?? meta}
          </Text>
        </>
      )}
    </Pressable>
  );
}

type Styles = ReturnType<typeof makeStyles>;

function makeStyles(colors: Colors, compact: boolean) {
  return {
    screen: { flex: 1, flexDirection: "row" as const, backgroundColor: colors.surface0 },
    newColumn: {
      width: compact ? undefined : 340,
      padding: compact ? 0 : 24,
      paddingBottom: compact ? 8 : 24,
      gap: 10,
      borderRightWidth: compact ? 0 : 1,
      borderColor: colors.border,
    },
    card: { borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1 },
    tabs: { flexDirection: "row" as const, borderBottomWidth: 1, borderColor: colors.border, paddingHorizontal: 6 },
    tab: { flex: 1, height: 40, alignItems: "center" as const, justifyContent: "center" as const, borderBottomWidth: 2, borderColor: "transparent", marginBottom: -1 },
    tabOn: { borderColor: colors.foreground },
    tabHover: { borderColor: colors.border },
    tabText: { color: colors.foregroundMuted, fontSize: 13, fontWeight: "500" as const },
    tabTextOn: { color: colors.foreground },
    cardBody: { padding: 12, gap: 10 },
    fidelities: { flexDirection: "row" as const, gap: 8 },
    fidelity: { flex: 1, padding: 6, gap: 6, borderRadius: 9, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1 },
    fidelityOn: { borderColor: colors.foreground, borderWidth: 1.5, padding: 5.5 },
    fidelityHover: { borderColor: colors.foregroundMuted },
    fidelityText: { color: colors.foregroundMuted, fontSize: 12, textAlign: "center" as const, paddingBottom: 2 },
    fidelityTextOn: { color: colors.foreground, fontWeight: "500" as const },
    listPane: { padding: compact ? 16 : 24, gap: 16 },
    heading: { color: colors.foreground, fontSize: 17, fontWeight: "600" as const },
    sectionHeader: { flexDirection: "row" as const, alignItems: "center" as const, gap: 6, alignSelf: "flex-start" as const, paddingVertical: 2, paddingRight: 8, borderRadius: 8 },
    selectionBar: { flexDirection: "row" as const, flexWrap: "wrap" as const, alignItems: "center" as const, gap: 8, padding: 8, borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1 },
    selectionText: { color: colors.foreground, fontSize: 13, fontWeight: "500" as const, marginRight: 4 },
    selectionAction: { height: 28, flexDirection: "row" as const, alignItems: "center" as const, gap: 6, paddingHorizontal: 8, borderRadius: 7 },
    marquee: { position: "absolute" as const, borderWidth: 1, borderColor: colors.accent, backgroundColor: "transparent", zIndex: 15 },
    muted: { color: colors.foregroundMuted, fontSize: 13 },
    kindOn: { backgroundColor: colors.foreground, borderColor: colors.foreground },
    kindText: { color: colors.foreground, fontSize: 13 },
    kindTextOn: { color: colors.surface0 },
    hover: { backgroundColor: colors.surface2 },
    composer: { borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface0 },
    composerRaised: { zIndex: 20 },
    raised: { zIndex: 10 },
    composerBar: { flexDirection: "row" as const, alignItems: "center" as const, justifyContent: "space-between" as const, padding: 6, paddingTop: 0 },
    anchor: { flexShrink: 1, minWidth: 0 },
    barLeft: { flexDirection: "row" as const, alignItems: "center" as const, gap: 2, flexShrink: 1, minWidth: 0 },
    plus: { width: 28, height: 28, borderRadius: 8, alignItems: "center" as const, justifyContent: "center" as const },
    popoverNarrow: { width: 200 },
    dropOverlay: {
      position: "absolute" as const,
      top: 8,
      left: 8,
      right: 8,
      bottom: 8,
      zIndex: 50,
      borderRadius: 14,
      borderWidth: 2,
      borderStyle: "dashed" as const,
      borderColor: colors.accent,
      backgroundColor: colors.surface0,
      alignItems: "center" as const,
      justifyContent: "center" as const,
      gap: 8,
    },
    dropText: { color: colors.foreground, fontSize: 14, fontWeight: "500" as const },
    chip: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 6,
      height: 28,
      paddingHorizontal: 8,
      borderRadius: 8,
      maxWidth: 200,
    },
    chipText: { flexShrink: 1, color: colors.foregroundMuted, fontSize: 13 },
    backdrop: { position: "absolute" as const, top: -3000, left: -3000, right: -3000, bottom: -3000, zIndex: 20 },
    popover: {
      position: "absolute" as const,
      top: 32,
      left: 0,
      zIndex: 21,
      width: 264,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface1,
      shadowColor: "#000",
      shadowOpacity: 0.16,
      shadowRadius: 18,
      shadowOffset: { width: 0, height: 8 },
      elevation: 8,
    },
    search: {
      height: 34,
      margin: 4,
      marginBottom: 0,
      paddingHorizontal: 10,
      borderRadius: 8,
      backgroundColor: colors.surface0,
      color: colors.foreground,
      fontSize: 13,
    },
    option: { height: 32, flexDirection: "row" as const, alignItems: "center" as const, gap: 8, paddingHorizontal: 10, borderRadius: 7 },
    optionText: { flex: 1, color: colors.foreground, fontSize: 13 },
    optionMuted: { color: colors.foregroundMuted },
    brief: {
      minHeight: compact ? 72 : 92,
      paddingHorizontal: 12,
      paddingTop: 10,
      paddingBottom: 6,
      borderWidth: 0,
      outlineWidth: 0,
      color: colors.foreground,
      fontSize: 14,
      lineHeight: 20,
      textAlignVertical: "top" as const,
    },
    send: { width: 30, height: 30, borderRadius: 15, alignItems: "center" as const, justifyContent: "center" as const, backgroundColor: colors.accent },
    sendOff: { backgroundColor: colors.surface2 },
    createHover: { opacity: 0.9 },
    disabled: { opacity: 0.45 },
    error: { color: colors.statusDanger, fontSize: 13 },
    listHeader: { gap: 10 },
    filters: { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 6 },
    filter: { paddingHorizontal: 10, height: 26, justifyContent: "center" as const, borderRadius: 13, borderWidth: 1, borderColor: colors.border, maxWidth: 260 },
    grid: { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: GAP },
    thumb: { borderRadius: 10, borderWidth: 1, borderColor: colors.border, overflow: "hidden" as const, backgroundColor: colors.surface2 },
    thumbHover: { borderColor: colors.foregroundMuted },
    thumbSelected: { borderColor: colors.accent, borderWidth: 2 },
    cardTitle: { color: colors.foreground, fontSize: 14, fontWeight: "500" as const, marginTop: 8 },
    cardMeta: { color: colors.foregroundMuted, fontSize: 12, marginTop: 2 },
    cardMenu: {
      position: "absolute" as const,
      zIndex: 40,
      minWidth: 180,
      padding: 4,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface1,
      shadowColor: "#000",
      shadowOpacity: 0.16,
      shadowRadius: 18,
      shadowOffset: { width: 0, height: 8 },
      elevation: 8,
    },
  };
}
