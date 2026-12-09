// Pointer-based sorting works with mouse, touch and stylus, with a keyboard alternative.
export function orderAtY(rects, y) {
  const index = rects.findIndex(r => y < (r.top + r.bottom) / 2);
  return index === -1 ? rects.length + 1 : index + 1;
}
export function bindRosterDrag(container, canMove, onMove) {
  let drag = null, frame = 0, disposed = false;
  const rows = () => Array.from(container.querySelectorAll(":scope > [data-passenger-id]"));
  const renumber = () => rows().forEach((row, i) => {
    const index = row.querySelector(".roster-index");
    if (index) index.textContent = String(i + 1);
  });
  const controller = new AbortController(), options = {signal: controller.signal};
  function place(y) {
    if (!drag || !drag.moved) return;
    const others = rows().filter(row => row !== drag.row);
    const order = orderAtY(others.map(row => row.getBoundingClientRect()), y);
    const target = others[order - 1] || (others.at(-1)?.nextElementSibling ?? null);
    if (target !== drag.row && drag.row.nextElementSibling !== target) {
      container.insertBefore(drag.row, target);
      renumber();
    }
  }
  function scrollFrame() {
    if (!drag || !drag.moved) return;
    const edge = 72, h = window.innerHeight, y = drag.y;
    const speed = y < edge ? -Math.min(18,(edge-y)/4) :
      y > h-edge ? Math.min(18,(y-h+edge)/4) : 0;
    if (speed) {
      window.scrollBy(0,speed);
      place(y);
    }
    frame = requestAnimationFrame(scrollFrame);
  }
  function finish(commit) {
    if (!drag) return;
    const current = drag;
    drag = null;
    cancelAnimationFrame(frame);
    current.row.classList.remove("is-dragging");
    container.classList.remove("is-reordering");
    if (container.hasPointerCapture(current.pointerId)) container.releasePointerCapture(current.pointerId);
    const order = rows().indexOf(current.row) + 1;
    if (!commit || !current.moved || !canMove()) {
      const anchor = current.after?.parentNode === container ? current.after : null;
      for (const row of current.original) container.insertBefore(row, anchor);
      renumber();
      return;
    }
    if (order !== current.order) onMove(current.row.dataset.passengerId, order);
  }
  container.addEventListener("pointerdown", event => {
    const handle = event.target.closest(".roster-grip");
    if (!handle || drag || !canMove() || !event.isPrimary || event.button !== 0) return;
    const row = handle.closest("[data-passenger-id]"), original = rows();
    if (!row || original.length < 2) return;
    drag = {row,original,after:original.at(-1).nextElementSibling,order:original.indexOf(row)+1,pointerId:event.pointerId,x:event.clientX,y:event.clientY,startY:event.clientY,moved:false};
    container.setPointerCapture(event.pointerId);
    event.preventDefault();
  }, options);
  container.addEventListener("pointermove", event => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    drag.y = event.clientY;
    if (!drag.moved && Math.abs(drag.y - drag.startY) >= 5) {
      drag.moved = true;
      drag.row.classList.add("is-dragging");
      container.classList.add("is-reordering");
      frame = requestAnimationFrame(scrollFrame);
    }
    if (drag.moved) { event.preventDefault(); place(drag.y); }
  }, options);
  container.addEventListener("pointerup", event => {
    if (drag?.pointerId === event.pointerId) finish(true);
  }, options);
  container.addEventListener("pointercancel", event => {
    if (drag?.pointerId === event.pointerId) finish(false);
  }, options);
  container.addEventListener("lostpointercapture", event => {
    if (drag?.pointerId === event.pointerId) finish(false);
  }, options);
  container.addEventListener("keydown", event => {
    if (event.key === "Escape" && drag) { event.preventDefault(); finish(false); return; }
    const handle = event.target.closest(".roster-grip");
    if (!handle || !canMove() || drag || !["ArrowUp","ArrowDown","Home","End"].includes(event.key)) return;
    event.preventDefault();
    const row = handle.closest("[data-passenger-id]"), list = rows(), i = list.indexOf(row);
    const to = event.key === "Home" ? 0 : event.key === "End" ? list.length-1 : i+(event.key==="ArrowUp"?-1:1);
    if (to>=0 && to<list.length && to!==i) onMove(row.dataset.passengerId,to+1,true);
  }, options);
  return () => { if (disposed) return; disposed=true; finish(false); controller.abort(); cancelAnimationFrame(frame); };
}
