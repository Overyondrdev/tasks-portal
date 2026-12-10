// Drag and drop for the board, the list and the calendar. Pointer Events, so mouse, pen and touch all work; plus a
// keyboard alternative on every draggable item: Space picks it up, the arrow keys move it, Space (or Enter) drops it,
// Escape puts it back. Screen readers hear each step (aria-live, public/js/core.js announce()).
//
//   sortable(root, {
//     containers: '[data-drop]',    the lists items can be dropped into (each has data-drop="<key>")
//     items: '[data-drag]',         draggable items (data-drag="<id>"), inside containers
//     handle: null,                 optional selector inside an item that starts a drag (else the whole item)
//     grid: 0,                      calendar: containers form a grid this many columns wide (arrows move between days)
//     label(id) / where(key, index, count)   words for announcements
//     onDrop({ id, from, to, index }) → the item's new place; index counts items in `to` without the dragged one
//   })
// Touch: a press-and-hold (250 ms) starts a drag, so a quick swipe still scrolls; a grip handle starts at once.
import { announce } from './core.js';

const HOLD_MS = 250;
const START_PX = 6;
const reduceMotion = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function sortable(root, opts) {
  const o = { handle: null, grid: 0, label: (id) => 'Task', where: (key, i, n) => `position ${i + 1} of ${n}`, ...opts };
  let drag = null; // { id, item, from, ghost, placeholder, pointerId, dx, dy, lastX, lastY, keyboard, origin }
  let pending = null;

  const containers = () => [...root.querySelectorAll(o.containers)];
  const itemsIn = (c) => [...c.querySelectorAll(o.items)].filter((el) => el.closest(o.containers) === c && el !== (drag && drag.item));

  // ---------------------------------------------------------------- pointer
  function onPointerDown(e) {
    if (drag || e.button > 0) return;
    const item = e.target.closest(o.items);
    if (!item || !root.contains(item)) return;
    const viaHandle = o.handle && e.target.closest(o.handle);
    if (o.handle && !viaHandle && e.pointerType !== 'mouse') return;
    if (!viaHandle && e.target.closest('button, a, input, select, textarea, label, [contenteditable="true"]')) return;
    pending = { item, x: e.clientX, y: e.clientY, pointerId: e.pointerId, touch: e.pointerType !== 'mouse' && !viaHandle, timer: null };
    if (pending.touch) pending.timer = setTimeout(() => { if (pending) begin(pending.item, pending.x, pending.y, pending.pointerId); }, HOLD_MS);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
  }
  function onPointerMove(e) {
    if (pending && !drag) {
      const far = Math.hypot(e.clientX - pending.x, e.clientY - pending.y) > START_PX;
      if (pending.touch) { if (far) cleanupPending(); return; } // a swipe: let the page scroll
      if (far) begin(pending.item, pending.x, pending.y, pending.pointerId);
      else return;
    }
    if (!drag || drag.keyboard) return;
    e.preventDefault();
    drag.lastX = e.clientX; drag.lastY = e.clientY;
    moveGhost();
    placeAt(e.clientX, e.clientY);
  }
  function onPointerUp() {
    if (drag && !drag.keyboard) finish(true);
    cleanupPending();
  }
  function onPointerCancel() {
    if (drag && !drag.keyboard) finish(false);
    cleanupPending();
  }
  function cleanupPending() {
    if (pending && pending.timer) clearTimeout(pending.timer);
    pending = null;
    if (!drag) {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
    }
  }
  // While dragging on a touch screen, stop the page from scrolling under the finger.
  const stopTouchScroll = (e) => { if (drag && !drag.keyboard) e.preventDefault(); };

  function begin(item, x, y, pointerId) {
    if (pending && pending.timer) clearTimeout(pending.timer);
    const r = item.getBoundingClientRect();
    const from = item.closest(o.containers);
    const ghost = item.cloneNode(true);
    ghost.classList.add('drag-ghost');
    ghost.removeAttribute('id');
    ghost.setAttribute('aria-hidden', 'true');
    ghost.style.width = `${r.width}px`;
    ghost.style.height = `${r.height}px`;
    document.body.append(ghost);
    const placeholder = document.createElement(item.tagName === 'LI' ? 'li' : 'div');
    placeholder.className = 'drag-placeholder';
    placeholder.style.height = `${r.height}px`;
    item.after(placeholder);
    item.classList.add('drag-source');
    drag = { id: item.dataset.drag, item, from, ghost, placeholder, pointerId, dx: x - r.left, dy: y - r.top, lastX: x, lastY: y, keyboard: false, origin: { parent: item.parentNode, next: item.nextSibling } };
    document.documentElement.classList.add('dragging');
    document.addEventListener('touchmove', stopTouchScroll, { passive: false });
    if (navigator.vibrate && pending && pending.touch) navigator.vibrate(8);
    moveGhost();
    scrollLoop();
  }
  function moveGhost() {
    drag.ghost.style.transform = `translate(${drag.lastX - drag.dx}px, ${drag.lastY - drag.dy}px)${reduceMotion() ? '' : ' rotate(1.5deg)'}`;
  }
  function placeAt(x, y) {
    drag.ghost.hidden = true;
    const under = document.elementFromPoint(x, y);
    drag.ghost.hidden = false;
    const c = under && under.closest(o.containers);
    if (!c || !root.contains(c)) return;
    const items = itemsIn(c);
    let before = null;
    for (const it of items) {
      const r = it.getBoundingClientRect();
      const horizontal = c.dataset.axis === 'x';
      if (horizontal ? x < r.left + r.width / 2 : y < r.top + r.height / 2) { before = it; break; }
    }
    const slot = c.querySelector('[data-slot]') || c;
    if (before) before.before(drag.placeholder);
    else if (slot.querySelector(':scope > [data-drop-end]')) slot.querySelector(':scope > [data-drop-end]').before(drag.placeholder);
    else slot.append(drag.placeholder);
    containers().forEach((k) => k.classList.toggle('drop-over', k === c));
  }
  // Scroll the nearest scroll boxes (and the page) when the pointer is near their edges.
  function scrollLoop() {
    if (!drag || drag.keyboard) return;
    const edge = 48;
    const speed = (d) => Math.ceil((edge - d) / 4);
    const x = drag.lastX;
    const y = drag.lastY;
    for (const el of scrollers()) {
      const r = el.getBoundingClientRect();
      if (x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
      if (el.scrollWidth > el.clientWidth) {
        if (x - r.left < edge) el.scrollLeft -= speed(x - r.left);
        else if (r.right - x < edge) el.scrollLeft += speed(r.right - x);
      }
      if (el.scrollHeight > el.clientHeight) {
        if (y - r.top < edge) el.scrollTop -= speed(y - r.top);
        else if (r.bottom - y < edge) el.scrollTop += speed(r.bottom - y);
      }
    }
    if (y < edge) window.scrollBy(0, -speed(y));
    else if (window.innerHeight - y < edge) window.scrollBy(0, speed(window.innerHeight - y));
    placeAt(drag.lastX, drag.lastY);
    requestAnimationFrame(scrollLoop);
  }
  function scrollers() {
    const out = [];
    for (let el = drag.placeholder.parentElement; el && el !== document.body; el = el.parentElement) {
      const s = getComputedStyle(el);
      if (/(auto|scroll)/.test(s.overflowX + s.overflowY)) out.push(el);
    }
    root.querySelectorAll('[data-scroll]').forEach((el) => { if (!out.includes(el)) out.push(el); });
    return out;
  }

  function finish(commit) {
    if (drag && drag.keyboard) finishKeyboard(commit); else finishPointer(commit);
  }
  function finishPointer(commit) {
    const d = drag;
    drag = null;
    document.documentElement.classList.remove('dragging');
    document.removeEventListener('touchmove', stopTouchScroll);
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerCancel);
    containers().forEach((k) => k.classList.remove('drop-over'));
    d.ghost.remove();
    d.item.classList.remove('drag-source');
    const to = d.placeholder.closest(o.containers);
    if (!commit || !to) {
      d.placeholder.remove();
      return;
    }
    let index = 0;
    for (const el of (to.querySelector('[data-slot]') || to).children) { if (el === d.placeholder) break; if (el.matches(o.items) && el !== d.item) index++; }
    d.placeholder.replaceWith(d.item);
    o.onDrop({ id: d.id, from: d.from.dataset.drop, to: to.dataset.drop, index });
  }
  // In keyboard mode the item itself moves (it stays focused and visible), so its place is where it now sits.
  function finishKeyboard(commit) {
    const d = drag;
    drag = null;
    d.item.classList.remove('lifted');
    d.item.removeAttribute('aria-grabbed');
    if (!commit) {
      if (d.origin.next && d.origin.next.parentNode === d.origin.parent) d.origin.parent.insertBefore(d.item, d.origin.next);
      else d.origin.parent.append(d.item);
      announce('Move cancelled.');
      d.item.focus();
      return;
    }
    const to = d.item.closest(o.containers);
    const list = [...(to.querySelector('[data-slot]') || to).querySelectorAll(`:scope > ${o.items}`)];
    const index = list.indexOf(d.item);
    announce(`Dropped. ${o.where(to.dataset.drop, index, list.length)}.`);
    if (to !== d.from || index !== d.startIndex) o.onDrop({ id: d.id, from: d.from.dataset.drop, to: to.dataset.drop, index, keyboard: true });
  }

  // ---------------------------------------------------------------- keyboard
  function onKeyDown(e) {
    const item = e.target.closest && e.target.closest(o.items);
    if (drag && drag.keyboard) {
      // While an item is lifted, these keys belong to the move (nothing else on the page reacts to them).
      if (['Escape', ' ', 'Enter', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) { e.preventDefault(); e.stopPropagation(); }
      if (e.key === 'Escape') { finish(false); return; }
      if (e.key === ' ' || e.key === 'Enter') { finish(true); return; }
      const dir = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' }[e.key];
      if (dir) keyMove(dir);
      return;
    }
    if (!item || e.target !== item && !(o.handle && e.target.closest(o.handle))) return;
    if (e.key === ' ' && !e.repeat) {
      e.preventDefault();
      e.stopPropagation();
      const from = item.closest(o.containers);
      const list = [...(from.querySelector('[data-slot]') || from).querySelectorAll(`:scope > ${o.items}`)];
      drag = { id: item.dataset.drag, item, from, keyboard: true, startIndex: list.indexOf(item), origin: { parent: item.parentNode, next: item.nextSibling } };
      item.classList.add('lifted');
      item.setAttribute('aria-grabbed', 'true');
      announce(`Picked up ${o.label(drag.id)}. Use the arrow keys to move it, Space to drop it, Escape to cancel.`);
    }
  }
  function keyMove(dir) {
    const all = containers();
    const c = drag.item.closest(o.containers);
    const ci = all.indexOf(c);
    const list = [...(c.querySelector('[data-slot]') || c).querySelectorAll(`:scope > ${o.items}`)];
    const i = list.indexOf(drag.item);
    const slot = (k) => k.querySelector('[data-slot]') || k;
    const appendTo = (k) => {
      const end = slot(k).querySelector(':scope > [data-drop-end]');
      if (end) end.before(drag.item); else slot(k).append(drag.item);
    };
    if (o.grid) {
      const step = { left: -1, right: 1, up: -o.grid, down: o.grid }[dir];
      const target = all[ci + step];
      if (!target) return;
      appendTo(target);
    } else if (dir === 'up' || dir === 'down') {
      if (dir === 'up' && i > 0) list[i - 1].before(drag.item);
      else if (dir === 'down' && i < list.length - 1) list[i + 1].after(drag.item);
      else return;
    } else {
      const target = all[ci + (dir === 'left' ? -1 : 1)];
      if (!target) return;
      const tl = [...slot(target).querySelectorAll(`:scope > ${o.items}`)];
      if (tl[i]) tl[i].before(drag.item); else appendTo(target);
    }
    drag.item.focus();
    drag.item.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: reduceMotion() ? 'auto' : 'smooth' });
    const now = drag.item.closest(o.containers);
    const idx = [...slot(now).querySelectorAll(`:scope > ${o.items}`)].indexOf(drag.item);
    announce(o.where(now.dataset.drop, idx, slot(now).querySelectorAll(`:scope > ${o.items}`).length));
  }

  root.addEventListener('pointerdown', onPointerDown);
  root.addEventListener('keydown', onKeyDown);
  return {
    destroy() {
      root.removeEventListener('pointerdown', onPointerDown);
      root.removeEventListener('keydown', onKeyDown);
      if (drag) finish(false);
    },
    get active() { return !!drag; },
  };
}
