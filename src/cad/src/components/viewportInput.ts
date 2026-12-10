import type { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";

/** Another tool's view, e.g. a document shown by its own tool, which takes the wheel itself. */
const TOOL_VIEW = "patchwork-view";

/** What takes the wheel for text, not to scroll: the browser, or an editor. */
const TEXT_ENTRY = "input, textarea, select, [contenteditable], .cm-editor";

/** The scale OrbitControls dollies by for each 100 pixels of a wheel event: `0.95 ** zoomSpeed`. */
const DOLLY_PER_100 = 0.95;

/** What a browser calls a pinch on a touchpad where it isn't a wheel event: Safari's gesture events. */
interface GestureLike extends Event {
  scale: number;
  clientX?: number;
  clientY?: number;
}

/** Whether an element scrolls by itself, i.e. it overflows and its `overflow` lets the wheel scroll it. */
function scrolls(e: HTMLElement): boolean {
  const style = getComputedStyle(e);
  const scrollable = (overflow: string) => overflow === "auto" || overflow === "scroll" || overflow === "overlay";
  return (scrollable(style.overflowY) && e.scrollHeight > e.clientHeight) || (scrollable(style.overflowX) && e.scrollWidth > e.clientWidth);
}

/**
 * What takes the wheel where `target` is, up to `root`: another tool's view, or something that
 * scrolls or is typed in, or neither, which leaves the wheel to the 3D view.
 */
function takesWheel(target: Element, root: Element): "tool" | "self" | undefined {
  let result: "self" | undefined;
  for (let e: Element | null = target; e && e !== root; e = e.parentElement) {
    if (e.localName === TOOL_VIEW) return "tool";
    if (e.matches(TEXT_ENTRY) || (e instanceof HTMLElement && scrolls(e))) result = "self";
  }
  return result;
}

/**
 * Lets what is drawn over a 3D view take part in its wheel and pinch (research/07, "Viewport
 * input"). OrbitControls listens on the canvas alone, so over e.g. a sketch's dimension, a pin or
 * the ViewCube a pinch zoomed the page, and a wheel did nothing. One listener on the view's `root`,
 * which holds the canvas and everything over it, handles an event after its target has:
 *
 * - Over anything but a tool's view, an element that scrolls or a text field, an event that no one
 *   prevented is prevented and sent to the canvas as a new wheel event, which OrbitControls handles
 *   as one made there. Over what scrolls or is typed in, only a pinch is.
 * - Over a tool's view, e.g. a document edited in place or an annotation, the event is the tool's:
 *   a pinch it leaves unprevented is prevented, which keeps the page from zooming, and no more.
 * - On the canvas itself, OrbitControls handles the event; a pinch it doesn't, e.g. while a joint
 *   is dragged, is prevented.
 *
 * Safari sends a pinch as gesture events, not wheel events. They are prevented as a pinch is, and
 * the spread of the fingers is sent to the canvas as wheel events, unless the pinch also comes as
 * wheel events, which zoom by themselves, or fingers touch the screen, which OrbitControls follows.
 *
 * Nothing outside `root` is touched: the page zooms there as always.
 */
export function takeViewportInput(options: { root: HTMLElement; canvas: HTMLCanvasElement; controls: Pick<OrbitControls, "zoomSpeed"> }): () => void {
  const { root, canvas, controls } = options;
  /** The wheel events sent to the canvas, which this doesn't handle again as they pass. */
  const sent = new WeakSet<Event>();
  const sendToCanvas = (init: WheelEventInit) => {
    const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, composed: true, view: window, ...init });
    sent.add(event);
    canvas.dispatchEvent(event);
  };

  /** The pinch in progress, as the scale it was last at, and whether wheel events came with it. */
  let gesture: { scale: number; wheeled: boolean } | undefined;
  const onWheel = (event: WheelEvent) => {
    const target = event.target;
    if (sent.has(event) || !(target instanceof Element)) return;
    if (gesture && event.ctrlKey) gesture.wheeled = true;
    if (target === canvas) {
      if (event.ctrlKey) event.preventDefault();
      return;
    }
    const takes = takesWheel(target, root);
    if (takes === "tool") {
      if (event.ctrlKey && !event.defaultPrevented) event.preventDefault();
      return;
    }
    if (event.defaultPrevented || (takes === "self" && !event.ctrlKey)) return;
    event.preventDefault();
    event.stopPropagation();
    sendToCanvas({
      clientX: event.clientX,
      clientY: event.clientY,
      screenX: event.screenX,
      screenY: event.screenY,
      deltaX: event.deltaX,
      deltaY: event.deltaY,
      deltaZ: event.deltaZ,
      deltaMode: event.deltaMode,
      ctrlKey: event.ctrlKey,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
      metaKey: event.metaKey,
    });
  };

  /** The fingers that touch the screen: OrbitControls follows them itself. */
  const touches = new Set<number>();
  const onTouch = (event: PointerEvent) => {
    if (event.pointerType !== "touch") return;
    if (event.type === "pointerdown") touches.add(event.pointerId);
    else touches.delete(event.pointerId);
  };

  const onGesture = (event: Event) => {
    const { scale, clientX, clientY } = event as GestureLike;
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (takesWheel(target, root) === "tool") {
      if (!event.defaultPrevented) event.preventDefault();
      return;
    }
    event.preventDefault();
    if (event.type === "gestureend") {
      gesture = undefined;
      return;
    }
    if (event.type === "gesturestart" || !gesture) gesture = { scale: 1, wheeled: false };
    if (event.type === "gesturestart") return;
    const ratio = scale / gesture.scale;
    gesture.scale = scale;
    if (gesture.wheeled || touches.size || !Number.isFinite(ratio) || ratio <= 0 || ratio === 1) return;
    const box = canvas.getBoundingClientRect();
    // As much dolly as the spread of the fingers is, as a wheel event (OrbitControls: `0.95 ** (zoomSpeed * |deltaY| / 100)` closer for a negative one).
    sendToCanvas({ clientX: clientX !== undefined && Number.isFinite(clientX) ? clientX : box.left + box.width / 2, clientY: clientY !== undefined && Number.isFinite(clientY) ? clientY : box.top + box.height / 2, deltaY: (100 * Math.log(ratio)) / (controls.zoomSpeed * Math.log(DOLLY_PER_100)) });
  };

  const gestures = ["gesturestart", "gesturechange", "gestureend"];
  root.addEventListener("wheel", onWheel, { passive: false });
  for (const type of gestures) root.addEventListener(type, onGesture, { passive: false });
  for (const type of ["pointerdown", "pointerup", "pointercancel"]) root.addEventListener(type, onTouch as EventListener);
  return () => {
    root.removeEventListener("wheel", onWheel);
    for (const type of gestures) root.removeEventListener(type, onGesture);
    for (const type of ["pointerdown", "pointerup", "pointercancel"]) root.removeEventListener(type, onTouch as EventListener);
  };
}
