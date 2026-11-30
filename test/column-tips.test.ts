// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from 'vitest';
// @ts-expect-error plain browser JavaScript, no type declarations
import { wireColumnTips } from '../site/js/column-tips.js';

/**
 * Fires a pointer event of the given kind on an element.
 * @param target the element
 * @param type pointerenter or pointerleave
 * @param pointerType mouse or touch
 */
function pointer(target: Element, type: string, pointerType: string): void {
  target.dispatchEvent(new PointerEvent(type, { pointerType, bubbles: false }));
}

describe('wireColumnTips', () => {
  let th: HTMLElement;
  let tip: HTMLElement;

  beforeEach(() => {
    document.body.innerHTML = '<table><thead><tr><th title="Where the lot is.">Address</th><th>Plain</th></tr></thead></table><p id="away">x</p>';
    wireColumnTips();
    th = document.querySelector('th') as HTMLElement;
    tip = document.querySelectorAll('#column-tip')[0] as HTMLElement;
  });

  it('should move a heading title into an instant tip, so the slow browser tooltip never shows', () => {
    expect(th.hasAttribute('title')).toBe(false);
    expect(th.dataset.tip).toBe('Where the lot is.');
    expect(th.tabIndex).toBe(0);
    expect(tip.hidden).toBe(true);
    expect(document.querySelectorAll('th')[1].tabIndex).not.toBe(0);
  });

  it('should show the tip as soon as the mouse is over the heading, and hide it when it leaves', () => {
    pointer(th, 'pointerenter', 'mouse');
    expect(tip.hidden).toBe(false);
    expect(tip.textContent).toBe('Where the lot is.');
    pointer(th, 'pointerleave', 'mouse');
    expect(tip.hidden).toBe(true);
  });

  it('should keep a clicked tip open after the mouse leaves, and close it on a second click, a click elsewhere or Escape', () => {
    th.click();
    pointer(th, 'pointerleave', 'mouse');
    expect(tip.hidden).toBe(false);
    th.click();
    expect(tip.hidden).toBe(true);
    th.click();
    (document.getElementById('away') as HTMLElement).click();
    expect(tip.hidden).toBe(true);
    th.click();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(tip.hidden).toBe(true);
  });

  it('should show the tip on a tap, where there is no hover', () => {
    pointer(th, 'pointerenter', 'touch');
    expect(tip.hidden).toBe(true);
    th.click();
    expect(tip.hidden).toBe(false);
  });
});
