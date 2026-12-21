/** Motion: scroll reveals, a pointer spotlight on cards, count-up numbers and the LED sign. */
import { el, prefersReducedMotion } from './dom.js?v=10';

const COUNT_MS = 1100;
const SIGN_CYCLE_MS = 2800;
const easeOutCubic = (t) => 1 - (1 - t) ** 3;

let revealObserver = null;

/** Fades sections in as they scroll into view. With reduced motion, everything is simply shown. */
export function initReveals() {
  if (!prefersReducedMotion() && 'IntersectionObserver' in window) {
    // .fx switches off the CSS failsafe that would otherwise reveal everything after 3 s.
    document.documentElement.classList.add('fx');
    revealObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add('is-in');
        revealObserver.unobserve(entry.target);
      }
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.06 });
  }
  reveal(document);
}

/** Starts watching any `[data-reveal]` element under `root` that has not been revealed yet. */
export function reveal(root) {
  for (const node of root.querySelectorAll('[data-reveal]:not(.is-in)')) {
    if (revealObserver) revealObserver.observe(node);
    else node.classList.add('is-in');
  }
}

/**
 * Calls `callback` once, the first time `node` is at least `threshold` visible.
 * @returns {() => void} cancels the wait.
 */
export function whenVisible(node, callback, threshold = 0.3) {
  if (!('IntersectionObserver' in window)) {
    callback();
    return () => {};
  }
  const observer = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return;
    observer.disconnect();
    callback();
  }, { threshold });
  observer.observe(node);
  return () => observer.disconnect();
}

/** A soft amber light that follows the pointer across cards, on mouse and trackpad only. */
export function initSpotlight() {
  if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  let pending = null;
  document.addEventListener('pointermove', (event) => {
    const scheduled = pending !== null;
    pending = event;
    if (scheduled) return;
    requestAnimationFrame(() => {
      const { target, clientX, clientY } = pending;
      pending = null;
      const card = target instanceof Element ? target.closest('.card') : null;
      if (!card) return;
      const box = card.getBoundingClientRect();
      card.style.setProperty('--mx', `${Math.round(clientX - box.left)}px`);
      card.style.setProperty('--my', `${Math.round(clientY - box.top)}px`);
    });
  }, { passive: true });
}

/** Counts a number up from 0 to `to`, writing `format(value)` into `node`. */
export function countUp(node, to, format) {
  if (prefersReducedMotion() || !Number.isFinite(to)) {
    node.textContent = format(to);
    return;
  }
  const started = performance.now();
  const tick = (now) => {
    const t = Math.min(1, (now - started) / COUNT_MS);
    node.textContent = format(to * easeOutCubic(t));
    if (t < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/** The highway-style LED sign in the planner. Decorative: the real status text lives in #status. */
export class LedSign {
  /** @param {HTMLElement | null} node */
  constructor(node) {
    this.node = node;
    this.timer = 0;
  }

  /** @param {string} text Keep to 14 characters so it fits a phone screen. @param {'amber'|'green'|'red'} tone */
  show(text, tone = 'amber') {
    if (!this.node) return;
    this.node.dataset.tone = tone;
    const chars = Array.from(text, (ch, i) => {
      const span = el('span', { class: 'led-char', text: ch === ' ' ? '\u00a0' : ch });
      span.style.setProperty('--i', String(i));
      return span;
    });
    this.node.replaceChildren(...chars);
  }

  /** @param {readonly string[]} messages */
  cycle(messages) {
    this.stop();
    let index = 0;
    const next = () => {
      this.show(messages[index % messages.length]);
      index += 1;
    };
    next();
    if (!prefersReducedMotion()) this.timer = window.setInterval(next, SIGN_CYCLE_MS);
  }

  stop() {
    window.clearInterval(this.timer);
    this.timer = 0;
  }
}
