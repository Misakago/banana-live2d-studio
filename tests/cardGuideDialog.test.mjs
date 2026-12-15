import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isDialogBackdropEvent,
  isPrimaryDialogPointer,
  isPrimaryDialogPointerCancel,
  shouldDismissDialogOnClick,
} from '../src/components/cardGuideDialog.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cardGuideTsx = fs.readFileSync(path.join(ROOT, 'src/components/CardGuide.tsx'), 'utf8');
const cardStudioCss = fs.readFileSync(path.join(ROOT, 'src/components/cardStudio.css'), 'utf8');

function extractRuleBody(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = css.match(new RegExp(`(^|\\n)${escaped}\\s*\\{([^}]*)\\}`));
  assert.ok(match, `Expected CSS rule for "${selector}"`);
  return match[2];
}

function findOpeningTagEnd(source, startIdx) {
  let braceDepth = 0;
  let quote = null;
  for (let i = startIdx; i < source.length; i += 1) {
    const ch = source[i];
    if (quote) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
    } else if (ch === '{') {
      braceDepth += 1;
    } else if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
    } else if (ch === '>' && braceDepth === 0) {
      return i;
    }
  }
  return -1;
}

const DIALOG_RECT = { left: 200, right: 590, top: 180, bottom: 420 };

test('isPrimaryDialogPointer ignores non-primary touch pointers and non-primary mouse/pen buttons', () => {
  assert.equal(isPrimaryDialogPointer({ isPrimary: true, button: 0 }), true);
  assert.equal(isPrimaryDialogPointer({ isPrimary: true }), true);
  assert.equal(isPrimaryDialogPointer({ isPrimary: true, button: 1 }), false);
  assert.equal(isPrimaryDialogPointer({ isPrimary: true, button: 2 }), false);
  assert.equal(isPrimaryDialogPointer({ isPrimary: true, button: 5 }), false);
  assert.equal(isPrimaryDialogPointer({ isPrimary: true, button: Number.NaN }), false);
  assert.equal(isPrimaryDialogPointer({ isPrimary: false, button: 0 }), false);
  assert.equal(isPrimaryDialogPointer(null), true);
});

test('isPrimaryDialogPointerCancel resets on primary pointercancel (even with button: -1) and ignores secondary touches', () => {
  assert.equal(isPrimaryDialogPointerCancel({ isPrimary: true, button: -1 }), true);
  assert.equal(isPrimaryDialogPointerCancel({ isPrimary: false, button: -1 }), false);
  assert.equal(isPrimaryDialogPointerCancel({}), true);
  assert.equal(isPrimaryDialogPointerCancel(null), true);
});

test('isDialogBackdropEvent accepts true backdrop hits and rejects interior, child, or non-finite hits', () => {
  const dialog = {};
  const body = {};

  // Click on backdrop outside dialog box
  assert.equal(
    isDialogBackdropEvent(dialog, dialog, { clientX: 80, clientY: 120 }, DIALOG_RECT),
    true
  );
  assert.equal(
    isDialogBackdropEvent(dialog, dialog, { clientX: 700, clientY: 300 }, DIALOG_RECT),
    true
  );

  // Click on inner wrapper / header / paragraph child
  assert.equal(
    isDialogBackdropEvent(body, dialog, { clientX: 220, clientY: 200 }, DIALOG_RECT),
    false
  );

  // Even if target equals dialog (e.g., border/padding edge), coordinates inside rect are rejected
  assert.equal(
    isDialogBackdropEvent(dialog, dialog, { clientX: 210, clientY: 190 }, DIALOG_RECT),
    false
  );
  assert.equal(
    isDialogBackdropEvent(dialog, dialog, { clientX: 200, clientY: 180 }, DIALOG_RECT),
    false
  );

  // Synthetic dialog.click() (zero coordinates) still counts as backdrop hit when target === dialog
  assert.equal(
    isDialogBackdropEvent(dialog, dialog, { clientX: 0, clientY: 0 }, DIALOG_RECT),
    true
  );

  // Degenerate zero-size rect (e.g. headless/jsdom layout fallback) falls back to target === currentTarget
  assert.equal(
    isDialogBackdropEvent(
      dialog,
      dialog,
      { clientX: 40, clientY: 40 },
      { left: 0, right: 0, top: 0, bottom: 0 }
    ),
    true
  );

  // Non-finite coordinates and missing target are rejected
  assert.equal(
    isDialogBackdropEvent(dialog, dialog, { clientX: Number.NaN, clientY: 10 }, DIALOG_RECT),
    false
  );
  assert.equal(
    isDialogBackdropEvent(dialog, dialog, { clientX: 10, clientY: Number.POSITIVE_INFINITY }, DIALOG_RECT),
    false
  );
  assert.equal(isDialogBackdropEvent(null, dialog, { clientX: 10, clientY: 10 }, DIALOG_RECT), false);
});

test('shouldDismissDialogOnClick blocks interior clicks and cross-boundary drags', () => {
  const dialog = {};
  const paragraph = {};

  // Normal click on backdrop dismisses
  assert.equal(
    shouldDismissDialogOnClick({
      startedOnBackdrop: true,
      target: dialog,
      currentTarget: dialog,
      point: { clientX: 50, clientY: 50 },
      rect: DIALOG_RECT,
    }),
    true
  );

  // Click inside dialog content never dismisses
  assert.equal(
    shouldDismissDialogOnClick({
      startedOnBackdrop: false,
      target: paragraph,
      currentTarget: dialog,
      point: { clientX: 300, clientY: 260 },
      rect: DIALOG_RECT,
    }),
    false
  );

  // Dragging text selection from inside modal onto backdrop must not dismiss
  assert.equal(
    shouldDismissDialogOnClick({
      startedOnBackdrop: false,
      target: dialog,
      currentTarget: dialog,
      point: { clientX: 50, clientY: 50 },
      rect: DIALOG_RECT,
    }),
    false
  );

  // Pressing on backdrop and releasing inside dialog must not dismiss
  assert.equal(
    shouldDismissDialogOnClick({
      startedOnBackdrop: true,
      target: dialog,
      currentTarget: dialog,
      point: { clientX: 250, clientY: 220 },
      rect: DIALOG_RECT,
    }),
    false
  );

  // Programmatic click without preceding pointerdown still dismisses on backdrop target
  assert.equal(
    shouldDismissDialogOnClick({
      startedOnBackdrop: null,
      target: dialog,
      currentTarget: dialog,
      point: { clientX: 0, clientY: 0 },
      rect: DIALOG_RECT,
    }),
    true
  );
});

test('CardGuide wraps dialog content inside scrollable .card-guide-body and sets padding: 0 on .card-guide', () => {
  const dialogRule = extractRuleBody(cardStudioCss, '.card-guide');
  assert.match(dialogRule, /padding:\s*0\s*;/, '.card-guide must use padding: 0 so interior clicks never hit <dialog>');
  assert.match(dialogRule, /overflow:\s*hidden\s*;/);
  assert.doesNotMatch(
    dialogRule,
    /display:\s*flex\s*;/,
    'display: flex must stay scoped to .card-guide[open] so closed dialogs stay hidden'
  );

  const openRule = extractRuleBody(cardStudioCss, '.card-guide[open]');
  assert.match(openRule, /display:\s*flex\s*;/);
  assert.match(openRule, /flex-direction:\s*column\s*;/);

  const bodyRule = extractRuleBody(cardStudioCss, '.card-guide-body');
  assert.match(bodyRule, /flex:\s*1 1 auto\s*;/);
  assert.match(bodyRule, /min-height:\s*0\s*;/);
  assert.match(bodyRule, /padding:\s*18px 24px 24px\s*;/);
  assert.match(bodyRule, /overflow-y:\s*auto\s*;/);
  assert.match(bodyRule, /overscroll-behavior:\s*contain\s*;/);

  const dialogStart = cardGuideTsx.indexOf('<dialog');
  const dialogEnd = cardGuideTsx.indexOf('</dialog>');
  assert.ok(dialogStart > 0 && dialogEnd > dialogStart, 'Expected <dialog>...</dialog> in CardGuide.tsx');

  const dialogOpenEnd = findOpeningTagEnd(cardGuideTsx, dialogStart);
  assert.ok(dialogOpenEnd > dialogStart && dialogOpenEnd < dialogEnd, 'Expected valid <dialog ...> opening tag');

  const dialogMarkup = cardGuideTsx.slice(dialogStart, dialogEnd);
  const dialogInner = cardGuideTsx.slice(dialogOpenEnd + 1, dialogEnd).trim();
  assert.ok(
    dialogInner.startsWith('<div className="card-guide-body">') && dialogInner.endsWith('</div>'),
    '.card-guide-body must be the sole direct wrapper child of <dialog>'
  );

  // Verify the opening .card-guide-body <div> does not close before the very end of <dialog>
  const divTokens = [...dialogInner.matchAll(/<\/?div\b/g)];
  assert.ok(divTokens.length >= 2, 'Expected matching <div>...</div> tokens for .card-guide-body');
  let divDepth = 0;
  for (let i = 0; i < divTokens.length; i += 1) {
    divDepth += divTokens[i][0].startsWith('</') ? -1 : 1;
    if (i < divTokens.length - 1) {
      assert.ok(divDepth > 0, 'All <dialog> children must stay inside the single .card-guide-body wrapper');
    }
  }
  assert.equal(divDepth, 0);

  const headerIdx = dialogInner.indexOf('<header>');
  const lastPIdx = dialogInner.lastIndexOf('</p>');
  assert.ok(headerIdx > 0, '<header> must sit inside .card-guide-body');
  assert.ok(lastPIdx > headerIdx, 'All <p> elements must sit inside .card-guide-body');
  assert.match(cardGuideTsx, /!ref\.current\.open/);
  assert.match(dialogMarkup, /onClose=/);
  assert.match(dialogMarkup, /onPointerDown=/);
  assert.match(dialogMarkup, /isPrimaryDialogPointer/);
  assert.match(dialogMarkup, /onPointerCancel=/);
  assert.match(dialogMarkup, /isPrimaryDialogPointerCancel/);
  assert.match(dialogMarkup, /shouldDismissDialogOnClick/);
});
