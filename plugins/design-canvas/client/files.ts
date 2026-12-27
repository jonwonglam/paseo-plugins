/** Whether this client can open a file picker: the web and desktop apps, not the phone apps. */
export const canPickFiles = typeof document !== "undefined" && typeof document.createElement === "function";

/** Asks the user for a zip. Resolves null when they cancel (where the browser says so). */
export function pickZip(): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".zip,application/zip";
    input.style.display = "none";
    const done = (file: File | null) => {
      input.remove();
      resolve(file);
    };
    input.addEventListener("change", () => done(input.files?.[0] ?? null));
    input.addEventListener("cancel", () => done(null));
    document.body.append(input);
    input.click();
  });
}

export async function fileToBase64(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}

export interface FileDropHandlers {
  /** Files are being dragged over the element. */
  enter(): void;
  leave(): void;
  /** The first .zip dropped, or null when none of the files is one. */
  drop(file: File | null): void;
}

export const DESIGN_CARD_ID_PREFIX = "design-card-";

export function designCardNativeId(workspaceId: string, slug: string): string {
  return `${DESIGN_CARD_ID_PREFIX}${workspaceId}__${slug}`;
}

export function parseDesignCardNativeId(id: string): { workspaceId: string; slug: string } | null {
  if (!id.startsWith(DESIGN_CARD_ID_PREFIX)) return null;
  const rest = id.slice(DESIGN_CARD_ID_PREFIX.length);
  const split = rest.indexOf("__");
  if (split <= 0) return null;
  return { workspaceId: rest.slice(0, split), slug: rest.slice(split + 2) };
}

/**
 * Right-click anywhere on the home screen. Uses the card under the pointer, even when a menu
 * backdrop is covering it, so a second right-click still opens Archive or Unarchive.
 */
export function watchScreenContextMenu(
  host: { addEventListener?: Function; removeEventListener?: Function } | null,
  onMenu: (x: number, y: number, cardId: string | null) => void,
): () => void {
  if (!host?.addEventListener || !host.removeEventListener) return () => {};
  const listener = (event: Event) => {
    const mouse = event as MouseEvent;
    mouse.preventDefault();
    mouse.stopPropagation();
    const stack = typeof document !== "undefined" && document.elementsFromPoint ? document.elementsFromPoint(mouse.clientX, mouse.clientY) : [];
    let cardId: string | null = null;
    for (const node of stack) {
      const match = (node as Element).closest?.(`[id^="${DESIGN_CARD_ID_PREFIX}"]`);
      if (match?.id) {
        cardId = match.id;
        break;
      }
    }
    onMenu(mouse.clientX, mouse.clientY, cardId);
  };
  host.addEventListener("contextmenu", listener, true);
  return () => host.removeEventListener?.("contextmenu", listener, true);
}

export interface ClientRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function intersects(a: ClientRect, b: DOMRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

/** Card ids whose boxes overlap the drag rectangle, in viewport coordinates. */
export function cardIdsInClientRect(rect: ClientRect): string[] {
  if (typeof document === "undefined") return [];
  const ids: string[] = [];
  for (const node of Array.from(document.querySelectorAll(`[id^="${DESIGN_CARD_ID_PREFIX}"]`))) {
    if (intersects(rect, node.getBoundingClientRect())) ids.push(node.id);
  }
  return ids;
}

/**
 * Drag on empty list space, or drag far enough from a card, to rubber-band select.
 * A short click is left for the card or the list to handle.
 */
export function watchMarqueeSelect(
  host: { addEventListener?: Function; removeEventListener?: Function; getBoundingClientRect?: () => DOMRect } | null,
  handlers: {
    onChange(rect: { x: number; y: number; width: number; height: number } | null): void;
    onCommit(cardIds: string[]): void;
    onClear(): void;
  },
): () => void {
  if (!host?.addEventListener || !host.removeEventListener) return () => {};
  let start: { x: number; y: number } | null = null;
  let dragging = false;

  const localRect = (x1: number, y1: number, x2: number, y2: number) => {
    const box = host.getBoundingClientRect?.() ?? { left: 0, top: 0 };
    const left = Math.min(x1, x2);
    const top = Math.min(y1, y2);
    return { x: left - box.left, y: top - box.top, width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) };
  };

  const onDown = (event: Event) => {
    const pointer = event as PointerEvent;
    if (pointer.button !== 0) return;
    const target = pointer.target as HTMLElement | null;
    if (target?.closest?.("input, textarea, [contenteditable='true'], button, [role='button'], [role='menuitem']")) return;
    start = { x: pointer.clientX, y: pointer.clientY };
    dragging = false;
  };
  const onMove = (event: Event) => {
    if (!start) return;
    const pointer = event as PointerEvent;
    const dx = pointer.clientX - start.x;
    const dy = pointer.clientY - start.y;
    if (!dragging && dx * dx + dy * dy < 16) return;
    dragging = true;
    pointer.preventDefault();
    handlers.onChange(localRect(start.x, start.y, pointer.clientX, pointer.clientY));
  };
  const onUp = (event: Event) => {
    if (!start) return;
    const pointer = event as PointerEvent;
    const began = start;
    start = null;
    if (!dragging) {
      handlers.onChange(null);
      const target = pointer.target as HTMLElement | null;
      if (!target?.closest?.(`[id^="${DESIGN_CARD_ID_PREFIX}"], button, [role="button"], [role="menuitem"]`)) handlers.onClear();
      return;
    }
    dragging = false;
    handlers.onChange(null);
    const rect = {
      left: Math.min(began.x, pointer.clientX),
      top: Math.min(began.y, pointer.clientY),
      right: Math.max(began.x, pointer.clientX),
      bottom: Math.max(began.y, pointer.clientY),
    };
    handlers.onCommit(cardIdsInClientRect(rect));
  };

  host.addEventListener("pointerdown", onDown);
  const root = typeof window !== "undefined" ? window : null;
  root?.addEventListener("pointermove", onMove);
  root?.addEventListener("pointerup", onUp);
  return () => {
    host.removeEventListener?.("pointerdown", onDown);
    root?.removeEventListener("pointermove", onMove);
    root?.removeEventListener("pointerup", onUp);
  };
}

/** Lets files be dropped on an element. Web only; returns the cleanup. */
export function watchFileDrops(host: HTMLElement, handlers: FileDropHandlers): () => void {
  let depth = 0;
  const carriesFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes("Files");
  const onEnter = (event: DragEvent) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    if (depth++ === 0) handlers.enter();
  };
  const onOver = (event: DragEvent) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  };
  const onLeave = (event: DragEvent) => {
    if (!carriesFiles(event)) return;
    if (--depth <= 0) {
      depth = 0;
      handlers.leave();
    }
  };
  const onDrop = (event: DragEvent) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    depth = 0;
    handlers.leave();
    const files = Array.from(event.dataTransfer?.files ?? []);
    handlers.drop(files.find((file) => /\.zip$/i.test(file.name) || file.type === "application/zip") ?? null);
  };
  host.addEventListener("dragenter", onEnter);
  host.addEventListener("dragover", onOver);
  host.addEventListener("dragleave", onLeave);
  host.addEventListener("drop", onDrop);
  return () => {
    host.removeEventListener("dragenter", onEnter);
    host.removeEventListener("dragover", onOver);
    host.removeEventListener("dragleave", onLeave);
    host.removeEventListener("drop", onDrop);
  };
}
