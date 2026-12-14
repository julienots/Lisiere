// DOM overlay: screens, HUD, touch buttons, settings persistence.
const $ = id => document.getElementById(id);

export const DEFAULT_SETTINGS = { sens: 1, quality: 'auto', music: 0.8, sfx: 1, vib: true, inv: false };

export class UI {
  constructor() {
    this.screens = ['loading', 'title', 'intro', 'pause', 'settings', 'credits', 'dead', 'win'];
    this.handlers = {};
    this.settings = { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem('lisiere.settings') || '{}') };
    this.touch = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
    document.body.classList.toggle('touch', this.touch);
    this.stamina = $('stamina'); this.staminaArc = $('stamina-arc');
    this.prompt = $('prompt'); this.hold = $('hold'); this.holdArc = $('hold-arc');
    this.toastEl = $('toast'); this.crosshair = $('crosshair'); this.hiddenEye = $('hidden-eye');
    this.lanternSpans = [...document.querySelectorAll('#lanterns span')];
    this.stick = $('stick'); this.knob = $('stick-knob');
    this.btnInteract = $('btn-interact'); this.btnLantern = $('btn-lantern');
    this.toastT = 0;
    this.settingsReturn = 'title';

    document.querySelectorAll('[data-action]').forEach(b => b.addEventListener('click', e => {
      e.stopPropagation();
      this.emit('click');
      this.emit(b.dataset.action);
    }));
    // settings controls
    const bind = (id, key, parse = v => v, prop = 'value') => {
      const el = $(id);
      el[prop] = this.settings[key];
      el.addEventListener('input', () => { this.settings[key] = parse(el[prop]); this.save(); this.emit('settings-changed'); });
    };
    bind('set-sens', 'sens', parseFloat);
    bind('set-music', 'music', parseFloat);
    bind('set-sfx', 'sfx', parseFloat);
    bind('set-vib', 'vib', v => v, 'checked');
    bind('set-inv', 'inv', v => v, 'checked');
    const q = $('set-quality');
    q.addEventListener('change', () => { this.settings.quality = q.value; this.save(); this.emit('settings-changed'); });
  }

  on(name, fn) { (this.handlers[name] ||= []).push(fn); }
  emit(name, ...a) { (this.handlers[name] || []).forEach(f => f(...a)); }
  save() { localStorage.setItem('lisiere.settings', JSON.stringify(this.settings)); }

  bindTouchButtons(input) {
    const hold = (el, name) => {
      const down = e => { e.preventDefault(); e.stopPropagation(); el.classList.add('down'); input.setButton(name, true); };
      const up = e => { e.preventDefault(); el.classList.remove('down'); input.setButton(name, false); };
      el.addEventListener('touchstart', down, { passive: false });
      el.addEventListener('touchend', up, { passive: false });
      el.addEventListener('touchcancel', up, { passive: false });
      el.addEventListener('mousedown', down); el.addEventListener('mouseup', up); el.addEventListener('mouseleave', up);
    };
    hold($('btn-interact'), 'interact');
    hold($('btn-sprint'), 'sprint');
    hold($('btn-lantern'), 'lantern');
    hold($('btn-crouch'), 'crouch');
    hold($('btn-pause'), 'pause');
    hold($('btn-sight'), 'sight');
    hold($('btn-ofuda'), 'ofuda');
    hold($('btn-fox'), 'fox');
  }

  show(name) {
    for (const s of this.screens) {
      const el = $(s);
      if (s === name) { el.classList.remove('hidden', 'gone'); }
      else if (!el.classList.contains('hidden')) {
        el.classList.add('hidden');
        if (s === 'loading') setTimeout(() => el.classList.add('gone'), 1000);
      }
    }
  }
  hideAll() { this.show(null); }
  showHUD(v) { $('hud').classList.toggle('hidden', !v); document.body.classList.toggle('playing', v); }

  openSettings(from) {
    this.settingsReturn = from;
    $('set-quality').value = this.settings.quality === 'auto' ? (this.autoQuality || 'medium') : this.settings.quality;
    this.show('settings');
  }

  loading(p, text) {
    $('load-fill').style.width = Math.round(p * 100) + '%';
    if (text) $('load-text').textContent = text;
  }

  toast(text, dur = 4) {
    this.toastEl.textContent = text;
    this.toastEl.classList.add('show');
    this.toastT = dur;
  }

  setPowers(pw) {
    const k = Math.round(pw.sight * 100);
    if (k !== this._pwS || pw.sightOn !== this._pwOn) {
      this._pwS = k; this._pwOn = pw.sightOn;
      $('btn-sight').style.setProperty('--g', (k * 3.6) + 'deg');
      $('btn-sight').classList.toggle('on', pw.sightOn);
      $('btn-sight').classList.toggle('empty', pw.sight < 0.12 && !pw.sightOn);
      $('pw-sight-bar').style.transform = `scaleX(${pw.sight})`;
      $('pw-sight').classList.toggle('on', pw.sightOn);
      $('btn-fox').classList.toggle('empty', !pw.fox);
      $('pw-fox').classList.toggle('empty', !pw.fox);
    }
    if (pw.charges !== this._pwC) {
      this._pwC = pw.charges;
      $('ofuda-count').textContent = String(pw.charges);
      $('pw-ofuda-n').textContent = '×' + pw.charges;
      $('btn-ofuda').classList.toggle('empty', pw.charges === 0);
      $('pw-ofuda').classList.toggle('empty', pw.charges === 0);
    }
  }

  setLanterns(litArr) { litArr.forEach((l, i) => this.lanternSpans[i].classList.toggle('lit', l)); }

  updateHUD(dt, s) {
    // stamina arc around the crosshair, only when not full
    const show = s.stamina < 0.98;
    this.stamina.classList.toggle('show', show);
    this.stamina.classList.toggle('low', s.exhausted);
    this.staminaArc.style.strokeDashoffset = String(276.5 * (1 - s.stamina));
    this.prompt.textContent = s.prompt || '';
    this.prompt.classList.toggle('show', !!s.prompt && !this.touch);
    this.btnInteract.classList.toggle('show', !!s.prompt);
    if (s.label && this.btnInteract.textContent !== s.label) this.btnInteract.textContent = s.label;
    this.hold.classList.toggle('show', s.hold > 0);
    this.holdArc.style.strokeDashoffset = String(251.3 * (1 - s.hold));
    this.crosshair.classList.toggle('active', !!s.prompt);
    this.hiddenEye.classList.toggle('show', !!s.hidden);
    this.btnLantern.classList.toggle('on', !!s.lanternOn);
    $('btn-crouch').classList.toggle('on', !!s.crouched);
    if (this.toastT > 0) { this.toastT -= dt; if (this.toastT <= 0) this.toastEl.classList.remove('show'); }
  }

  showStick(x, y) { this.stick.classList.add('show'); this.moveStick(x, y, 0, 0); }
  moveStick(x, y, mag, ang) {
    this.stick.style.left = x + 'px'; this.stick.style.top = y + 'px';
    this.knob.style.transform = `translate(${Math.cos(ang) * mag * 46}px, ${Math.sin(ang) * mag * 46}px)`;
  }
  hideStick() { this.stick.classList.remove('show'); }

  async introCards(cards, audio) {
    this.show('intro');
    const el = $('intro-text');
    for (const c of cards) {
      el.textContent = c;
      await wait(60);
      el.classList.add('show');
      await waitTapOr(Math.max(3200, c.length * 55));
      el.classList.remove('show');
      audio?.uiClick();
      await wait(900);
    }
  }
}

const wait = ms => new Promise(r => setTimeout(r, ms));
function waitTapOr(ms) {
  return new Promise(res => {
    let done = false;
    const fin = () => { if (done) return; done = true; removeEventListener('pointerdown', fin); removeEventListener('keydown', fin); res(); };
    setTimeout(() => { addEventListener('pointerdown', fin); addEventListener('keydown', fin); }, 700);
    setTimeout(fin, ms);
  });
}
