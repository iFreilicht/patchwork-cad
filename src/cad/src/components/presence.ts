import { createEffect, createMemo, createSignal, onCleanup, type Accessor } from "solid-js";
import { createLocated } from "./locate.ts";
import { createFeatureHighlights } from "./featureHighlights.ts";
import type { AutomergeUrl, DocHandle } from "@automerge/automerge-repo";
import { subscribe } from "@inkandswitch/patchwork-providers";
import type { MeshedShape } from "../kernel/protocol.ts";
import type { Model } from "./createModel.ts";
import type { ViewPresence } from "../types.ts";
import type { Highlight, PeerMarker } from "./Viewer.tsx";
import { PresenceSession, type PeerView, type PresenceUpdate } from "./presenceSession.ts";

export type { PeerView } from "./presenceSession.ts";
export { presenceColor } from "./presenceSession.ts";

/** One session per model document in this tab, shared by every view of it in this bundle (the editor and the viewer). */
const sessions = new Map<AutomergeUrl, PresenceSession>();

if (typeof window !== "undefined") {
  // For diagnosis in the console: `cadPresence()` shows each model's session in this tab.
  (window as Window & { cadPresence?: () => unknown }).cadPresence = () => Object.fromEntries([...sessions].map(([url, s]) => [url, s.debug()]));
  window.addEventListener("pagehide", () => sessions.forEach((s) => s.stop()));
  window.addEventListener("pageshow", (event) => event.persisted && sessions.forEach((s) => s.start()));
}

export interface ViewPresenceHandle {
  set(state: PresenceUpdate): void;
  /** Other users' views of the model. */
  peers: Accessor<PeerView[]>;
  /** Whether no other tab shows the model (`PresenceSession.alone`). */
  alone(): boolean | undefined;
}

/** Joins the model's presence with one view, for as long as the calling Solid owner lives. */
export function joinPresence(element: HTMLElement, handle: DocHandle<unknown>, tool: ViewPresence["tool"]): ViewPresenceHandle {
  let session = sessions.get(handle.url);
  if (!session) {
    const created = new PresenceSession(handle);
    created.onEmpty = () => sessions.get(handle.url) === created && sessions.delete(handle.url);
    sessions.set(handle.url, created);
    session = created;
  }
  const view = session.join({ tool });
  const [sessionPeers, setPeers] = createSignal<PeerView[]>(session.peers());
  const peers = createMemo(() => sessionPeers().map((p) => ({ ...p, color: contactColor(p.contactUrl)() ?? p.color })));
  const s = session;
  const off = s.onChange(() => setPeers(s.peers()));
  const unsubscribe = subscribe<AutomergeUrl>(element, { type: "patchwork:contact" }, (url) => url && s.setContact(url));
  onCleanup(() => {
    unsubscribe();
    off();
    view.leave();
  });
  return { set: view.set, peers, alone: () => s.alone() };
}

/** Contacts' own presence colours, which they choose in Patchwork's account picker, by contact; shared by all sessions in this tab. */
const contactColors = new Map<AutomergeUrl, Accessor<string | undefined>>();

/** The colour a contact chose, as Patchwork's `contact-cursor` shows it; `undefined` until loaded or if they chose none. */
function contactColor(contactUrl: AutomergeUrl): Accessor<string | undefined> {
  let color = contactColors.get(contactUrl);
  if (!color) {
    const [get, set] = createSignal<string>();
    contactColors.set(contactUrl, (color = get));
    globalThis.repo?.find<{ color?: string }>(contactUrl).then(
      (contact) => {
        const update = () => set(contact.doc()?.color);
        contact.on("change", update);
        update();
      },
      () => undefined,
    );
  }
  return color;
}

/** A contact's name on a pill in their colour: Patchwork's `contact-cursor` tool, as on its text carets. */
export function contactToken(contactUrl: string): HTMLElement {
  const token = document.createElement("patchwork-view");
  token.className = "cad-model__contact";
  token.setAttribute("tool-id", "contact-cursor");
  token.setAttribute("doc-url", contactUrl);
  return token;
}

export function ContactToken(props: { contactUrl: string }) {
  const token = contactToken(props.contactUrl);
  createEffect(() => token.getAttribute("doc-url") !== props.contactUrl && token.setAttribute("doc-url", props.contactUrl));
  return token;
}

/**
 * Collaborators' hovered and selected faces and edges, and what their hovered features made, as
 * highlights in their colours on the shapes this view shows. Faces and edges are references, which
 * the worker resolves against those shapes, so they show also when the collaborator's model is at
 * another build or rolled back to another feature; features are names.
 */
export function createPeerHighlights(model: Model, shown: Accessor<MeshedShape[]>, peers: Accessor<PeerView[]>, hidden: Accessor<MeshedShape[]> = () => []): Accessor<Highlight[]> {
  // Bodies this user hid still show what collaborators point at, as ghosts (research/15, "Visibility").
  const all = createMemo(() => [...shown(), ...hidden()]);
  const ghost = (h: Highlight): Highlight => {
    const shape = !h.shape && hidden().find((s) => s.body === h.body);
    return shape ? { ...h, shape, ghost: true } : h;
  };
  const found = createLocated(model, all, () => peers().flatMap((p) => [p.state.hover, p.state.selected].flatMap((ref) => (ref ? [{ ref, color: p.color }] : []))));
  const located = () => found().flatMap(({ item, found }) => found.map(({ body, indices }) => ({ body, kind: item.ref.kind, indices, style: "peer" as const, color: item.color })));
  const featureHighlights = createFeatureHighlights(model, all);
  const features = () => peers().flatMap(({ state, color }) => featureHighlights(state.features ?? [], "peer", color));
  return () => [...located(), ...features()].map(ghost);
}

/** Collaborators' pointers on the model. */
export const peerMarkers = (peers: PeerView[]): PeerMarker[] => peers.flatMap((p) => (p.state.pointer ? [{ key: p.key, point: p.state.pointer, color: p.color, contactUrl: p.contactUrl }] : []));
