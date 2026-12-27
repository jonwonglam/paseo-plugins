import type { PluginServerContext, PluginSettings } from "@getpaseo/plugin/server";
import { archiveSettings, isArchived } from "../shared/archive";
import {
  addComment,
  deleteComment,
  deleteDesign,
  editText,
  exportDesign,
  importDesign,
  renameDesign,
  getDesign,
  getCover,
  getDesignVersion,
  initCanvas,
  listHome,
  usesCanvas,
  listDesigns,
  markCommentsSent,
  moveArtboard,
  moveElement,
  saveTweaks,
  updateComment,
} from "../shared/rpc";
import * as store from "./store";
import { designRecency, isInherited, readDesignGit } from "./git";
import { listWorkspaces, workspaceCreatedAt, workspaceProject, workspaceRoot } from "./workspace";

type ArchiveSettings = PluginSettings<typeof archiveSettings.schema>;

const gitMemo = new Map<string, { at: number; key: string; git: Awaited<ReturnType<typeof readDesignGit>> }>();

async function designGit(root: string, slugs: string[]) {
  const key = slugs.join("\0");
  const cached = gitMemo.get(root);
  if (cached && cached.key === key && Date.now() - cached.at < 4000) return cached.git;
  const git = await readDesignGit(root, slugs);
  gitMemo.set(root, { at: Date.now(), key, git });
  return git;
}

async function archivedEntries(settings: ArchiveSettings | undefined) {
  if (!settings) return [];
  const current = await settings.read();
  return current.status === "ready" ? current.values.archived : [];
}

export function registerHandlers(server: PluginServerContext, now: () => number = Date.now, settings?: ArchiveSettings): void {
  server.handle(listDesigns, async ({ workspaceId }, { paseo }) => {
    const root = await workspaceRoot(paseo, workspaceId);
    const [initialized, slugs, version, project, archived, createdAt] = await Promise.all([
      store.isInitialized(root),
      store.listSlugs(root),
      store.listVersion(root),
      workspaceProject(paseo, workspaceId),
      archivedEntries(settings),
      workspaceCreatedAt(paseo, workspaceId),
    ]);
    const git = await designGit(root, slugs);
    const designs = await Promise.all(
      slugs.map(async (slug) => {
        const info = git.get(slug) ?? { tracked: false, dirty: true, committedAt: null };
        return {
          ...(await store.summarize(root, slug)),
          archived: isArchived(archived, project, slug),
          updatedAt: designRecency(await store.designUpdatedAt(root, slug), info),
          inherited: isInherited(info, createdAt),
        };
      }),
    );
    // Agents read the guide; keep it current when the plugin is updated.
    if (initialized) await store.refreshGuide(root).catch(() => {});
    return { initialized, designs, version: `${version}:${archived.map((entry) => `${entry.project}/${entry.slug}`).join(",")}` };
  });

  server.handle(getDesign, async ({ workspaceId, slug }, { paseo }) =>
    store.viewDesign(await workspaceRoot(paseo, workspaceId), slug),
  );

  server.handle(getDesignVersion, async ({ workspaceId, slug }, { paseo }) => ({
    version: await store.designVersion(await workspaceRoot(paseo, workspaceId), slug),
  }));

  server.handle(addComment, async ({ workspaceId, slug, body, anchor }, { paseo }) => ({
    comment: await store.addComment(await workspaceRoot(paseo, workspaceId), slug, body, anchor, now()),
  }));

  server.handle(updateComment, async ({ workspaceId, slug, id, body, status }, { paseo }) => ({
    comment: await store.editComment(await workspaceRoot(paseo, workspaceId), slug, id, { body, status }, now()),
  }));

  server.handle(deleteComment, async ({ workspaceId, slug, id }, { paseo }) => {
    await store.deleteComment(await workspaceRoot(paseo, workspaceId), slug, id);
    return {};
  });

  server.handle(markCommentsSent, async ({ workspaceId, slug, ids }, { paseo }) => {
    await store.markSent(await workspaceRoot(paseo, workspaceId), slug, ids, now());
    return {};
  });

  server.handle(moveElement, async ({ workspaceId, slug, artboardId, dcId, style, expected }, { paseo }) =>
    store.moveElement(await workspaceRoot(paseo, workspaceId), slug, artboardId, dcId, style, expected),
  );

  server.handle(moveArtboard, async ({ workspaceId, slug, artboardId, position }, { paseo }) => {
    await store.moveArtboard(await workspaceRoot(paseo, workspaceId), slug, artboardId, position);
    return {};
  });

  server.handle(renameDesign, async ({ workspaceId, slug, title }, { paseo }) =>
    store.renameDesign(await workspaceRoot(paseo, workspaceId), slug, title),
  );

  server.handle(deleteDesign, async ({ workspaceId, slug }, { paseo }) =>
    store.trashDesign(await workspaceRoot(paseo, workspaceId), slug, now()),
  );

  server.handle(exportDesign, async ({ workspaceId, slug }, { paseo }) => {
    const { fileName, zip } = await store.exportDesign(await workspaceRoot(paseo, workspaceId), slug);
    return { fileName, base64: zip.toString("base64") };
  });

  server.handle(importDesign, async ({ workspaceId, base64 }, { paseo }) =>
    store.importDesign(await workspaceRoot(paseo, workspaceId), Buffer.from(base64, "base64")),
  );

  server.handle(editText, async ({ workspaceId, slug, artboardId, target, before, after, expected }, { paseo }) =>
    store.editText(await workspaceRoot(paseo, workspaceId), slug, artboardId, target, before, after, expected),
  );

  server.handle(saveTweaks, async ({ workspaceId, slug, values }, { paseo }) =>
    store.saveTweaks(await workspaceRoot(paseo, workspaceId), slug, values),
  );

  server.handle(listHome, async (_input, { paseo }) => {
    const [workspaces, archived] = await Promise.all([listWorkspaces(paseo), archivedEntries(settings)]);
    const projects = await Promise.all(
      workspaces.map(async (workspace) => {
        const root = workspace.directory;
        const [slugs, agents]: [string[], Record<string, string>] = (await store.isInitialized(root))
          ? await Promise.all([store.listSlugs(root), store.readDesignAgents(root)])
          : [[], {}];
        const git = await readDesignGit(root, slugs);
        const designs = await Promise.all(
          slugs.map(async (slug) => {
            const info = git.get(slug) ?? { tracked: false, dirty: true, committedAt: null };
            return {
              ...(await store.summarize(root, slug)),
              updatedAt: designRecency(await store.designUpdatedAt(root, slug), info),
              agentId: agents[slug] ?? null,
              archived: isArchived(archived, workspace.project, slug),
              inherited: isInherited(info, workspace.createdAt),
            };
          }),
        );
        return { workspaceId: workspace.id, directory: root, project: workspace.project, workspace: workspace.name, designs };
      }),
    );
    return { projects };
  });

  server.handle(getCover, async ({ workspaceId, slug }, { paseo }) => ({
    cover: await store.coverView(await workspaceRoot(paseo, workspaceId), slug),
  }));

  server.handle(usesCanvas, async ({ workspaceId }, { paseo }) => ({
    initialized: await store.isInitialized(await workspaceRoot(paseo, workspaceId)),
  }));

  server.handle(initCanvas, async ({ workspaceId }, { paseo }) => ({
    created: await store.initCanvas(await workspaceRoot(paseo, workspaceId)),
  }));
}
