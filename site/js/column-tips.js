// Column descriptions that show at once: the moment the pointer is over a table heading, or when
// it is clicked, tapped or reached with Tab. The browser's own title tooltips wait about a second
// and never show on phones, so each heading's title becomes this box instead.

/** Space between the heading and its box, and between the box and the window edge, in pixels. */
const GAP = 6;

/**
 * Turns every `th[title]` under `root` into an instant tip. Safe to call once per page.
 * @param {ParentNode} [root]
 */
export function wireColumnTips(root = document) {
  const tip = document.createElement('div');
  tip.className = 'column-tip';
  tip.id = 'column-tip';
  tip.setAttribute('role', 'tooltip');
  tip.hidden = true;
  document.body.append(tip);
  /** The heading whose tip is showing, and whether a click pinned it open. */
  let shownFor = null;
  let pinned = false;

  for (const th of root.querySelectorAll('th[title]')) {
    th.dataset.tip = th.title;
    th.removeAttribute('title');
    th.tabIndex = 0;
    th.setAttribute('aria-describedby', tip.id);
    th.addEventListener('pointerenter', (event) => {
      if (event.pointerType === 'mouse' && !pinned) {
        show(th);
      }
    });
    th.addEventListener('pointerleave', (event) => {
      if (event.pointerType === 'mouse' && !pinned) {
        hide();
      }
    });
    th.addEventListener('focus', () => show(th));
    th.addEventListener('blur', hide);
    th.addEventListener('click', (event) => {
      event.stopPropagation();
      if (pinned && shownFor === th) {
        hide();
      } else {
        show(th);
        pinned = true;
      }
    });
  }
  document.addEventListener('click', hide);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      hide();
    }
  });
  window.addEventListener('scroll', hide, { passive: true, capture: true });
  window.addEventListener('resize', hide);

  /**
   * Shows a heading's description just below it, kept inside the window.
   * @param {HTMLElement} th the heading
   */
  function show(th) {
    shownFor = th;
    pinned = false;
    tip.textContent = th.dataset.tip;
    tip.hidden = false;
    const box = th.getBoundingClientRect();
    const width = tip.offsetWidth;
    const left = Math.min(Math.max(GAP, box.left), window.innerWidth - width - GAP);
    let top = box.bottom + GAP;
    if (top + tip.offsetHeight > window.innerHeight - GAP) {
      top = box.top - tip.offsetHeight - GAP;
    }
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  }

  /** Hides the tip. */
  function hide() {
    shownFor = null;
    pinned = false;
    tip.hidden = true;
  }
}
