export interface DialogPoint {
  readonly clientX: number;
  readonly clientY: number;
}

export interface DialogRect {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

export interface DialogPointerMeta {
  readonly isPrimary?: boolean;
  readonly button?: number;
}

/**
 * Returns true only for primary pointer presses (ignoring secondary touch
 * contacts and non-primary mouse/pen buttons such as right, middle, or stylus
 * barrel/eraser clicks).
 */
export function isPrimaryDialogPointer(meta?: DialogPointerMeta | null): boolean {
  if (!meta) return true;
  if (meta.isPrimary === false) return false;
  if (typeof meta.button === 'number' && meta.button !== 0) {
    return false;
  }
  return true;
}

/**
 * Returns true when a `pointercancel` event belongs to the primary pointer.
 * Per W3C Pointer Events Level 3, `pointercancel` carries `button: -1` (no
 * button change), so button state is intentionally ignored here.
 */
export function isPrimaryDialogPointerCancel(
  meta?: Pick<DialogPointerMeta, 'isPrimary'> | null
): boolean {
  return meta?.isPrimary !== false;
}

/**
 * Returns true only when a pointer/click event hit the dialog backdrop itself
 * (targeting the `<dialog>` element outside its visible bounding box, or via
 * a synthetic `dialog.click()` with zeroed coordinates).
 */
export function isDialogBackdropEvent(
  target: EventTarget | null,
  currentTarget: EventTarget | null,
  point?: DialogPoint | null,
  rect?: DialogRect | null
): boolean {
  if (!target || target !== currentTarget) return false;
  if (point) {
    if (!Number.isFinite(point.clientX) || !Number.isFinite(point.clientY)) {
      return false;
    }
    const hasValidRect =
      rect != null &&
      Number.isFinite(rect.left) &&
      Number.isFinite(rect.right) &&
      Number.isFinite(rect.top) &&
      Number.isFinite(rect.bottom) &&
      rect.right > rect.left &&
      rect.bottom > rect.top;
    if (hasValidRect && (point.clientX !== 0 || point.clientY !== 0)) {
      const insideDialogBox =
        point.clientX >= rect.left &&
        point.clientX <= rect.right &&
        point.clientY >= rect.top &&
        point.clientY <= rect.bottom;
      if (insideDialogBox) return false;
    }
  }
  return true;
}

/**
 * Decides whether a `<dialog>` click event should dismiss the modal.
 * Prevents dismissal when the press started inside the modal (e.g. text-selection
 * drag released on the backdrop) or when the click landed inside the dialog box.
 */
export function shouldDismissDialogOnClick(input: {
  startedOnBackdrop: boolean | null;
  target: EventTarget | null;
  currentTarget: EventTarget | null;
  point?: DialogPoint | null;
  rect?: DialogRect | null;
}): boolean {
  if (input.startedOnBackdrop === false) return false;
  return isDialogBackdropEvent(input.target, input.currentTarget, input.point, input.rect);
}
