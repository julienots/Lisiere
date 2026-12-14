// Unified input: floating touch joystick (left half), touch look (right half), on-screen buttons, keyboard + mouse.
export class Input {
  constructor(canvas, ui) {
    this.canvas = canvas;
    this.move = { x: 0, y: 0 };       // -1..1, y forward
    this.look = { dx: 0, dy: 0 };     // accumulated pixels this frame
    this.sprint = false; this.crouch = false; this.interact = false;
    this.lanternPressed = false; this.crouchPressed = false; this.pausePressed = false;
    this.sensitivity = 1; this.invertY = false;
    this.touchMode = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
    this.enabled = false;
    this.keys = new Set();
    this.stick = { id: null, ox: 0, oy: 0, x: 0, y: 0 };
    this.lookTouch = { id: null, x: 0, y: 0 };
    this.ui = ui;
    this._bind();
  }

  _bind() {
    const c = this.canvas;
    addEventListener('keydown', e => {
      if (e.repeat) return;
      this.keys.add(e.code);
      if (e.code === 'KeyF') this.lanternPressed = true;
      if (e.code === 'KeyG') this.ofudaPressed = true;
      if (e.code === 'KeyV') this.foxPressed = true;
      if (e.code === 'KeyC' || e.code === 'ControlLeft') this.crouchPressed = true;
      if (e.code === 'Escape' || e.code === 'KeyP') this.pausePressed = true;
    });
    addEventListener('keyup', e => this.keys.delete(e.code));
    addEventListener('blur', () => { this.keys.clear(); this.pausePressed = this.enabled; });
    c.addEventListener('mousedown', () => { if (this.enabled && !this.touchMode && document.pointerLockElement !== c) c.requestPointerLock?.(); });
    addEventListener('mousemove', e => {
      if (document.pointerLockElement === c) { this.look.dx += e.movementX; this.look.dy += e.movementY; }
    });
    document.addEventListener('pointerlockchange', () => {
      if (!document.pointerLockElement && this.enabled && !this.touchMode) this.pausePressed = true;
    });

    // touch: joystick on the left half, look on the right half
    const zone = document.getElementById('touch-zone');
    const opt = { passive: false };
    zone.addEventListener('touchstart', e => {
      if (!this.enabled) return;
      e.preventDefault();
      for (const t of e.changedTouches) {
        if (t.clientX < innerWidth * 0.45 && this.stick.id === null) {
          this.stick = { id: t.identifier, ox: t.clientX, oy: t.clientY, x: t.clientX, y: t.clientY };
          this.ui.showStick(t.clientX, t.clientY);
        } else if (this.lookTouch.id === null) {
          this.lookTouch = { id: t.identifier, x: t.clientX, y: t.clientY };
        }
      }
    }, opt);
    zone.addEventListener('touchmove', e => {
      e.preventDefault();
      for (const t of e.changedTouches) {
        if (t.identifier === this.stick.id) {
          this.stick.x = t.clientX; this.stick.y = t.clientY;
          const R = Math.min(innerWidth, innerHeight) * 0.13;
          let dx = (t.clientX - this.stick.ox) / R, dy = (t.clientY - this.stick.oy) / R;
          const l = Math.hypot(dx, dy);
          // the stick base follows when dragged far (floating joystick)
          if (l > 1.25) { this.stick.ox += (dx / l) * (l - 1.25) * R; this.stick.oy += (dy / l) * (l - 1.25) * R; dx = dx / l * 1.25; dy = dy / l * 1.25; }
          this.ui.moveStick(this.stick.ox, this.stick.oy, Math.min(1, Math.hypot(dx, dy)) , Math.atan2(dy, dx));
        } else if (t.identifier === this.lookTouch.id) {
          this.look.dx += (t.clientX - this.lookTouch.x) * 1.6;
          this.look.dy += (t.clientY - this.lookTouch.y) * 1.6;
          this.lookTouch.x = t.clientX; this.lookTouch.y = t.clientY;
        }
      }
    }, opt);
    const end = e => {
      for (const t of e.changedTouches) {
        if (t.identifier === this.stick.id) { this.stick.id = null; this.ui.hideStick(); }
        if (t.identifier === this.lookTouch.id) this.lookTouch.id = null;
      }
    };
    zone.addEventListener('touchend', end, opt);
    zone.addEventListener('touchcancel', end, opt);
  }

  // called by UI buttons
  setButton(name, down) {
    if (name === 'sprint') this.btnSprint = down;
    if (name === 'interact') this.btnInteract = down;
    if (name === 'crouch' && down) this.crouchPressed = true;
    if (name === 'lantern' && down) this.lanternPressed = true;
    if (name === 'pause' && down) this.pausePressed = true;
    if (name === 'sight') this.btnSight = down;
    if (name === 'ofuda' && down) this.ofudaPressed = true;
    if (name === 'fox' && down) this.foxPressed = true;
  }

  poll() {
    let x = 0, y = 0;
    const k = this.keys;
    if (k.has('KeyW') || k.has('KeyZ') || k.has('ArrowUp')) y += 1;
    if (k.has('KeyS') || k.has('ArrowDown')) y -= 1;
    if (k.has('KeyA') || k.has('KeyQ') || k.has('ArrowLeft')) x -= 1;
    if (k.has('KeyD') || k.has('ArrowRight')) x += 1;
    let stickFull = false;
    if (this.stick.id !== null) {
      const R = Math.min(innerWidth, innerHeight) * 0.13;
      let dx = (this.stick.x - this.stick.ox) / R, dy = (this.stick.y - this.stick.oy) / R;
      const l = Math.hypot(dx, dy);
      if (l > 1) { dx /= l; dy /= l; }
      const dead = 0.12;
      const m = Math.max(0, (Math.min(l, 1) - dead) / (1 - dead));
      if (l > 1e-3) { x = (dx / Math.min(Math.max(l, 1e-3), 1)) * m; y = -(dy / Math.min(Math.max(l, 1e-3), 1)) * m; }
      stickFull = l > 1.15;
    }
    const l = Math.hypot(x, y);
    if (l > 1) { x /= l; y /= l; }
    this.move.x = x; this.move.y = y;
    this.sprint = k.has('ShiftLeft') || k.has('ShiftRight') || !!this.btnSprint || (stickFull && y > 0.5);
    this.interact = k.has('KeyE') || !!this.btnInteract;
    const out = {
      move: { ...this.move }, lookDx: this.look.dx * this.sensitivity * 0.0022, lookDy: this.look.dy * this.sensitivity * 0.0022 * (this.invertY ? -1 : 1),
      sprint: this.sprint, interact: this.interact,
      lantern: this.lanternPressed, crouch: this.crouchPressed, pause: this.pausePressed,
      sight: k.has('KeyR') || !!this.btnSight, ofuda: !!this.ofudaPressed, fox: !!this.foxPressed,
    };
    this.look.dx = this.look.dy = 0;
    this.lanternPressed = this.crouchPressed = this.pausePressed = this.ofudaPressed = this.foxPressed = false;
    return out;
  }

  reset() { this.keys.clear(); this.btnSprint = this.btnInteract = this.btnSight = false; this.ofudaPressed = this.foxPressed = false; this.stick.id = null; this.lookTouch.id = null; this.ui.hideStick(); }
}
