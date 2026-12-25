type Point = { x: number; y: number };
type TrackedPointer = Point & { pointerId: number; wrapper: HTMLElement };
type PinchState = {
  wrapper: HTMLElement;
  distance: number;
  center: Point;
  scale: number;
  offset: Point;
};

const clampScale = (value: number) => Math.min(6, Math.max(0.25, value));
const distance = (a: Point, b: Point) => Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
const center = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

const numberVar = (element: HTMLElement, name: string, fallback: number) => {
  const value = Number.parseFloat(element.style.getPropertyValue(name));
  return Number.isFinite(value) ? value : fallback;
};

const visualWrapper = (target: EventTarget | null): HTMLElement | null => {
  const element = target as Element | null;
  return element?.closest?.('.visual-embed-wrapper:not(.visual-simulation-wrapper)') as HTMLElement | null || null;
};

const interactiveTarget = (target: EventTarget | null) => Boolean(
  (target as Element | null)?.closest?.('button, a, iframe, input, textarea, select, [role="button"]'),
);

/**
 * Attach touch/pen pinch and two-finger pan to inline diagram images.
 *
 * The listeners live on the preview container, so replacing its innerHTML does
 * not detach them. A pinch sets CSS variables consumed by the diagram image;
 * it does not rewrite the note or its saved layout marker. Single-pointer taps
 * are left alone, preserving the existing media-layout click behavior.
 */
export function attachInlineVisualGestures(container: HTMLElement) {
  const pointers = new Map<number, TrackedPointer>();
  let pinch: PinchState | null = null;
  let pinchUsed = false;
  let suppression: { wrapper: HTMLElement; until: number } | null = null;

  const applyTransform = (state: PinchState, nextCenter: Point, nextDistance: number) => {
    const scale = clampScale(state.scale * nextDistance / state.distance);
    const offset = {
      x: state.offset.x + nextCenter.x - state.center.x,
      y: state.offset.y + nextCenter.y - state.center.y,
    };
    state.wrapper.style.setProperty('--inline-visual-scale', String(scale));
    state.wrapper.style.setProperty('--inline-visual-x', `${offset.x}px`);
    state.wrapper.style.setProperty('--inline-visual-y', `${offset.y}px`);
  };

  const beginPinch = (wrapper: HTMLElement) => {
    const pair = [...pointers.values()].filter(pointer => pointer.wrapper === wrapper).slice(0, 2);
    if (pair.length !== 2) return;
    pinchUsed = true;
    pinch = {
      wrapper,
      distance: distance(pair[0], pair[1]),
      center: center(pair[0], pair[1]),
      scale: numberVar(wrapper, '--inline-visual-scale', 1),
      offset: {
        x: numberVar(wrapper, '--inline-visual-x', 0),
        y: numberVar(wrapper, '--inline-visual-y', 0),
      },
    };
    for (const pointer of pair) {
      try { pointer.wrapper.setPointerCapture(pointer.pointerId); } catch { /* optional in older browsers */ }
    }
  };

  const onPointerDown = (event: PointerEvent) => {
    if (event.pointerType !== 'touch' && event.pointerType !== 'pen') return;
    const wrapper = visualWrapper(event.target);
    if (!wrapper || interactiveTarget(event.target) || pointers.has(event.pointerId)) return;
    if (pointers.size === 0) pinchUsed = false;
    pointers.set(event.pointerId, {
      pointerId: event.pointerId,
      wrapper,
      x: event.clientX,
      y: event.clientY,
    });
    // Diagram gestures need to receive the second pointer without the browser
    // taking over the touch as a page pinch. Taps still generate click events.
    wrapper.style.touchAction = 'none';
    if ([...pointers.values()].filter(pointer => pointer.wrapper === wrapper).length === 2) {
      beginPinch(wrapper);
      event.preventDefault();
    }
  };

  const onPointerMove = (event: PointerEvent) => {
    const pointer = pointers.get(event.pointerId);
    if (!pointer) return;
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    const pair = [...pointers.values()].filter(item => item.wrapper === pointer.wrapper).slice(0, 2);
    if (pair.length !== 2) return;
    if (!pinch || pinch.wrapper !== pointer.wrapper) beginPinch(pointer.wrapper);
    if (!pinch) return;
    applyTransform(pinch, center(pair[0], pair[1]), distance(pair[0], pair[1]));
    event.preventDefault();
  };

  const onPointerEnd = (event: PointerEvent) => {
    const pointer = pointers.get(event.pointerId);
    if (!pointer) return;
    pointers.delete(event.pointerId);
    if (pinch?.wrapper === pointer.wrapper) {
      const remaining = [...pointers.values()].filter(item => item.wrapper === pointer.wrapper);
      // Keep the final transform, but end the active pinch calculation as soon
      // as two fingers are no longer available.
      if (remaining.length < 2) pinch = null;
    }
    if (pinchUsed && pointer.wrapper) {
      suppression = { wrapper: pointer.wrapper, until: Date.now() + 500 };
    }
    try {
      if (pointer.wrapper.hasPointerCapture(event.pointerId)) pointer.wrapper.releasePointerCapture(event.pointerId);
    } catch { /* capture may already have been released */ }
    if (pointers.size === 0) {
      pinch = null;
      // Do not clear pinchUsed here: the compatibility click follows pointerup.
    }
  };

  container.addEventListener('pointerdown', onPointerDown);
  container.addEventListener('pointermove', onPointerMove);
  container.addEventListener('pointerup', onPointerEnd);
  container.addEventListener('pointercancel', onPointerEnd);
  container.addEventListener('lostpointercapture', onPointerEnd);

  return {
    /** Consume the click generated by a completed pinch, if there is one. */
    consumeClickSuppression(target: EventTarget | null): boolean {
      const wrapper = visualWrapper(target);
      if (!wrapper || !suppression || suppression.wrapper !== wrapper || suppression.until < Date.now()) return false;
      suppression = null;
      pinchUsed = false;
      return true;
    },
    detach() {
      container.removeEventListener('pointerdown', onPointerDown);
      container.removeEventListener('pointermove', onPointerMove);
      container.removeEventListener('pointerup', onPointerEnd);
      container.removeEventListener('pointercancel', onPointerEnd);
      container.removeEventListener('lostpointercapture', onPointerEnd);
      pointers.clear();
      pinch = null;
      suppression = null;
    },
  };
}
