// Entry point: quality detection, boot, main loop, UI wiring.
import './core/GroundFog.js';
import { Renderer } from './core/Renderer.js';
import { Input } from './core/Input.js';
import { AudioEngine } from './core/Audio.js';
import { UI } from './ui/UI.js';
import { Game } from './game/Game.js';

const QUALITY = {
  low: { name: 'low', low: true, maxPixelRatio: 1.0, msaa: 0, halfFloat: true, dynamic: true, targetFps: 30 },
  medium: { name: 'medium', low: false, maxPixelRatio: 1.3, msaa: 0, halfFloat: true, dynamic: true, targetFps: 50 },
  high: { name: 'high', low: false, maxPixelRatio: 2.0, msaa: 4, halfFloat: true, dynamic: true, targetFps: 55 },
};

function detectQuality(ui) {
  const mobile = ui.touch;
  const mem = navigator.deviceMemory || 4;
  const cores = navigator.hardwareConcurrency || 4;
  if (!mobile) return 'high';
  if (mem <= 3 || cores <= 4) return 'low';
  return 'medium';
}

async function boot() {
  const ui = new UI();
  ui.autoQuality = detectQuality(ui);
  const qName = ui.settings.quality === 'auto' ? ui.autoQuality : ui.settings.quality;
  const quality = { ...QUALITY[qName] };
  const canvas = document.getElementById('game');
  const renderer = new Renderer(canvas, quality);
  // half float render targets need EXT_color_buffer_half_float / float on some GPUs
  const gl = renderer.gl;
  if (!(gl.getExtension('EXT_color_buffer_half_float') || gl.getExtension('EXT_color_buffer_float'))) { quality.halfFloat = false; renderer.setQuality(quality); }
  const audio = new AudioEngine();
  const input = new Input(canvas, ui);
  ui.bindTouchButtons(input);
  const game = new Game({ renderer, ui, input, audio });

  const applySettings = () => {
    const s = ui.settings;
    audio.setVolumes({ master: 1, music: s.music, sfx: s.sfx });
    const q = s.quality === 'auto' ? ui.autoQuality : s.quality;
    if (q !== renderer.quality.name) renderer.setQuality({ ...QUALITY[q], halfFloat: renderer.quality.halfFloat });
    if (game.world) { game.world.vegetation.setDetail(q === 'low'); game.world.grass.setQuality(q); }
  };
  ui.on('settings-changed', applySettings);
  ui.on('click', () => { audio.unlock(); audio.uiClick(); });
  ui.on('play', () => game.startNight());
  ui.on('settings', () => ui.openSettings(game.state === 'pause' ? 'pause' : 'title'));
  ui.on('credits', () => ui.show('credits'));
  ui.on('back', () => ui.show(ui.settingsReturn === 'pause' && game.state === 'pause' ? 'pause' : 'title'));
  ui.on('resume', () => game.resume());
  ui.on('restart', () => { audio.setPaused(false); game.newNight(); });
  ui.on('retry', () => game.retry());
  ui.on('quit', () => { audio.setPaused(false); game.enterTitle(); });

  addEventListener('resize', () => {
    renderer.resize();
    game.camera.aspect = innerWidth / innerHeight;
    game.camera.updateProjectionMatrix();
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) game.pause(); });
  // first gesture unlocks audio (mobile autoplay policy)
  addEventListener('pointerdown', () => audio.unlock(), { once: true });

  await game.load((p, t) => ui.loading(p, t));
  applySettings();

  let last = performance.now();
  window.__renderOnce = () => renderer.render(game.scene, game.camera, 1 / 30);
  const frame = (now) => {
    let dt = (now - last) / 1000; last = now;
    if (window.__hold) { requestAnimationFrame(frame); return; }
    // the first rAF timestamp can predate `last` (negative dt), and a stalled tab returns huge ones: clamp both
    if (!(dt > 0)) dt = 0.0001; else if (dt > 0.1) dt = 0.1;
    game.update(dt);
    renderer.render(game.scene, game.camera, dt);
    renderer.adapt(dt);
    window.__frames = (window.__frames || 0) + 1;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

boot().catch(e => {
  console.error(e);
  const t = document.getElementById('load-text');
  if (t) t.textContent = 'Erreur : ' + e.message;
});
