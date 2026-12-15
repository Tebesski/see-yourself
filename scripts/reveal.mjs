import {canViewPin, element, hasPinPermission, isPin, mediaPath, MODULE_ID, pinIsHidden, readReveal} from "./journal.mjs";
import {RevealIndex} from "./reveal-index.mjs";

const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const MAX_RIPPLES = 4;
const RIPPLE_SEGMENTS = 128;
const RIPPLE_DURATION = 4400;
const REVEAL_DELAY = 700;
const REVEAL_CAMERA_DURATION = 800;
const TEXT_HOLD = 1500;
const VIGNETTE_HOLD = 2000;
const SMOKE_IN = 221;
const SMOKE_OUT = 1224;
const LETTER_STAGGER = 160;
const VIGNETTE_FADE = 250;
const REVEAL_ZOOM = 1.25;
const segmenter = new Intl.Segmenter(undefined, {granularity: "grapheme"});
const delayedEffects = new Set();
const discovered = new Set();
const discoveriesToSave = new Map();
const pending = new Set();
const showing = new Map();
const waves = [];
const rippleMeshes = [];
const movedTokens = new Set();
const changedNotes = new Set();
let savingDiscoveries = false;
let candidates;
let checkAllTokens = false;
let checkFrame;
let waveFrame;
let rippleGeometry;
let rippleLayer;
let messages;
let vignette;
let vignetteUntil = 0;
let vignetteFadeTimer;
let vignetteEndTimer;

// Sample the composited scene only within the moving annulus.
const RIPPLE_VERTEX = `
  attribute vec2 aVertexPosition;
  attribute float aOffset;
  uniform mat3 projectionMatrix;
  uniform mat3 translationMatrix;
  uniform float uRadius;
  uniform float uWidth;
  uniform vec2 uScreen;
  varying vec2 vDirection;
  varying vec2 vUV;
  varying float vBand;

  void main() {
    float radius = max(0.0, uRadius + aOffset * uWidth);
    vec3 point = translationMatrix * vec3(aVertexPosition * radius, 1.0);
    gl_Position = vec4((projectionMatrix * point).xy, 0.0, 1.0);
    vDirection = aVertexPosition;
    vUV = point.xy / uScreen;
    vBand = (radius - uRadius) / uWidth;
  }`;

const RIPPLE_FRAGMENT = `
  uniform sampler2D uScene;
  uniform vec2 uScreen;
  uniform float uWidth;
  uniform float uOpacity;
  uniform bool uFlipY;
  varying vec2 vDirection;
  varying vec2 vUV;
  varying float vBand;

  vec3 sampleScene(vec2 uv) {
    vec2 inset = 0.5 / uScreen;
    if (uFlipY) uv.y = 1.0 - uv.y;
    return texture2D(uScene, clamp(uv, inset, 1.0 - inset)).rgb;
  }

  void main() {
    float band = 1.0 - smoothstep(0.0, 1.0, abs(vBand));
    vec2 offset = vDirection * (band * uOpacity * uWidth * 0.46) / uScreen;
    vec3 shifted = sampleScene(vUV + offset);
    shifted.r = sampleScene(vUV + 0.5 * offset).r;
    float alpha = smoothstep(0.0, 0.2, band) * uOpacity;
    gl_FragColor = vec4(shifted * alpha, alpha);
  }`;

function discoveryKey(note) {
  return `revealed.${note.parent.id}-${note.id}`;
}

function hasDiscovered(note) {
  return discovered.has(note.uuid) || game.user.getFlag(MODULE_ID, discoveryKey(note)) === true;
}

export function isRevealVisible(note) {
  if (game.user.isGM) return true;
  const show = note.getFlag(MODULE_ID, "showReveal");
  if (show) return show.users === null || (show.users?.includes(game.user.id) && showing.get(note) !== show.id);
  return !note.getFlag(MODULE_ID, "reveal.enabled") || hasDiscovered(note);
}

function rememberDiscovery(note) {
  discoveriesToSave.set(note.uuid, discoveryKey(note));
  if (savingDiscoveries) return;
  savingDiscoveries = true;
  queueMicrotask(flushDiscoveries);
}

async function flushDiscoveries() {
  const batch = new Map(discoveriesToSave);
  discoveriesToSave.clear();
  const updates = Object.fromEntries(Array.from(batch.values(), key => [`flags.${MODULE_ID}.${key}`, true]));
  for (let attempt = 0; ; attempt++) {
    try {
      await game.user.update(updates);
      for (const [uuid, key] of batch) {
        if (game.user.getFlag(MODULE_ID, key) === true) discovered.delete(uuid);
      }
      break;
    } catch (error) {
      if (attempt >= 2) {
        Hooks.onError("See Yourself reveal history", error, {log: "error", notify: "warn"});
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 1300 * (attempt + 1)));
    }
  }
  if (discoveriesToSave.size) queueMicrotask(flushDiscoveries);
  else savingDiscoveries = false;
}

function isEligible(note) {
  return note.parent === canvas.scene && note.parent.notes.get(note.id) === note
    && isPin(note) && note.getFlag(MODULE_ID, "reveal.enabled") && !note.getFlag(MODULE_ID, "showReveal")
    && !hasDiscovered(note) && canViewPin(note);
}

function audienceAt(note, distance) {
  const target = {x: note.x, y: note.y};
  const span = revealSpan(canvas.grid, distance);
  const tokens = note.parent.tokens.filter(token => {
    if (token.hidden || !token.actor) return false;
    const {x, y} = token.getCenterPoint();
    return Math.abs(x - target.x) <= span && Math.abs(y - target.y) <= span
      && canvas.grid.measurePath([{x, y}, target]).distance <= distance;
  });
  return game.users.filter(user => !user.isGM && hasPinPermission(note, user)
    && tokens.some(token => token.actor.testUserPermission(user, "OWNER"))).map(user => user.id);
}

export async function toggleRevealVisibility(note) {
  if (!game.user.isGM) return;
  const hidden = !pinIsHidden(note);
  let showReveal = null;
  if (!hidden) {
    const {enabled, onShow, distance} = readReveal(note);
    const users = enabled && onShow ? audienceAt(note, distance) : null;
    showReveal = {id: foundry.utils.randomID(), users};
  }
  await note.update({
    [`flags.${MODULE_ID}.hidden`]: hidden,
    [`flags.${MODULE_ID}.showReveal`]: showReveal
  });
}

export async function replayReveal(note, mode) {
  const {enabled, distance} = readReveal(note);
  if (!game.user.isGM || !enabled) return;
  const users = audienceAt(note, distance);
  if (users.length) await note.setFlag(MODULE_ID, "revealCue", {id: foundry.utils.randomID(), mode, users});
}

function replaySettings(settings, mode) {
  if (mode === "full") return settings;
  return {
    ripple: mode === "ripple",
    textEnabled: mode === "text",
    text: settings.text,
    sound: mode === "sound" ? settings.sound : "",
    pan: mode === "pan",
    pinAnimation: mode === "pan"
  };
}

export function receiveRevealUpdate(note, flags, userId) {
  if (!flags || !canvas.ready || note.parent !== canvas.scene || !game.users.get(userId)?.isGM) return;
  const isGM = game.user.isGM;
  if (isGM && game.user.id !== userId) return;
  const receives = users => isGM ? Boolean(users?.length) : users?.includes(game.user.id);
  if ("showReveal" in flags || flags.hidden === true) showing.delete(note);
  const show = "showReveal" in flags ? note.getFlag(MODULE_ID, "showReveal") : null;
  const cue = "revealCue" in flags ? note.getFlag(MODULE_ID, "revealCue") : null;
  const reveal = readReveal(note);
  if (!reveal.enabled || !hasPinPermission(note)) return;
  if (!pinIsHidden(note) && receives(show?.users)) {
    if (!isGM) showing.set(note, show.id);
    startRevealJobs([{
      note, settings: reveal, showId: show.id, hidden: false, x: note.x, y: note.y
    }]);
  }
  if (receives(cue?.users)) {
    startRevealJobs([{
      note, settings: replaySettings(reveal, cue.mode), replay: true, hidden: pinIsHidden(note),
      showId: note.getFlag(MODULE_ID, "showReveal")?.id, x: note.x, y: note.y
    }]);
  }
}

function canContinueJob(job) {
  const {note, replay, showId, hidden} = job;
  if (!canvas.ready || note.parent !== canvas.scene || note.parent.notes.get(note.id) !== note || !isPin(note)) return false;
  if (replay || showId) {
    return pinIsHidden(note) === hidden && showId === note.getFlag(MODULE_ID, "showReveal")?.id && hasPinPermission(note);
  }
  return canViewPin(note) && !note.getFlag(MODULE_ID, "showReveal");
}

function revealMessage(text) {
  if (!messages) {
    messages = element("div", "sy-reveal-messages");
    messages.setAttribute("role", "status");
    document.body.append(messages);
  }
  const message = element("div", "sy-reveal-message");
  message.setAttribute("role", "img");
  message.setAttribute("aria-label", text);
  let duration = TEXT_HOLD;
  if (reducedMotion.matches) message.textContent = text;
  else {
    let index = 0;
    for (const part of text.split(/(\s+)/u).filter(Boolean)) {
      if (/^\s+$/u.test(part)) {
        message.append(part);
        continue;
      }
      const word = element("span", "sy-smoke-word");
      word.setAttribute("aria-hidden", "true");
      for (const {segment} of segmenter.segment(part)) {
        const letter = element("span", "sy-smoke-letter", segment);
        letter.style.setProperty("--smoke-in-delay", `${index * LETTER_STAGGER / 2}ms`);
        letter.style.setProperty("--smoke-out-delay", `${index++ * LETTER_STAGGER}ms`);
        word.append(letter);
      }
      message.append(word);
    }
    const lastDelay = Math.max(0, index - 1) * LETTER_STAGGER;
    const exit = SMOKE_IN + lastDelay / 2 + TEXT_HOLD;
    message.style.setProperty("--smoke-in", `${SMOKE_IN}ms`);
    message.style.setProperty("--smoke-out", `${SMOKE_OUT}ms`);
    message.style.setProperty("--smoke-exit", `${exit}ms`);
    duration = exit + lastDelay + SMOKE_OUT;
  }
  messages.append(message);
  setTimeout(() => {
    message.remove();
    if (messages && !messages.childElementCount) {
      messages.remove();
      messages = undefined;
    }
  }, duration);
  return duration;
}

function clearVignette() {
  clearTimeout(vignetteFadeTimer);
  clearTimeout(vignetteEndTimer);
  vignette?.remove();
  vignette = undefined;
  vignetteUntil = 0;
}

function showVignette(duration) {
  if (!vignette) {
    vignette = element("div", "sy-reveal-vignette");
    vignette.setAttribute("aria-hidden", "true");
    document.body.append(vignette);
  }
  vignette.classList.remove("sy-vignette-fading");
  const now = performance.now();
  vignetteUntil = Math.max(vignetteUntil, now + duration + REVEAL_DELAY);
  const remaining = vignetteUntil - now;
  clearTimeout(vignetteFadeTimer);
  clearTimeout(vignetteEndTimer);
  vignetteFadeTimer = setTimeout(() => vignette?.classList.add("sy-vignette-fading"), remaining - VIGNETTE_FADE);
  vignetteEndTimer = setTimeout(clearVignette, remaining);
}

function playRevealSound(src, scene) {
  const url = mediaPath(src);
  if (!url) return;
  const start = performance.now();
  const play = () => {
    if (canvas.scene !== scene || performance.now() - start > 2200) return;
    game.audio.play(url, {context: game.audio.interface}).catch(error => {
      Hooks.onError("See Yourself reveal sound", error, {log: "warn"});
    });
  };
  if (game.audio.locked) game.audio.unlock.then(play);
  else play();
}

function startCue(jobs) {
  const text = jobs.find(({settings}) => settings.textEnabled && settings.text)?.settings.text;
  const duration = text ? revealMessage(text) : VIGNETTE_HOLD;
  if (jobs.some(({settings}) => settings.vignette)) showVignette(duration);
  const sound = jobs.find(({settings}) => settings.sound);
  if (sound) playRevealSound(sound.settings.sound, sound.note.parent);
}

function clearPending(job) {
  if (job.replay) return;
  if (!job.showId) pending.delete(job.note.uuid);
  else if (showing.get(job.note) === job.showId) showing.delete(job.note);
}

function finishReveal(job) {
  const {note, settings, sequence, replay, showId} = job;
  clearPending(job);
  if (!canContinueJob(job) || !note.object) return;
  const pin = note.object;
  if (!replay) {
    if (!showId) {
      if (!isEligible(note)) return;
      discovered.add(note.uuid);
      candidates?.delete(note);
      rememberDiscovery(note);
    }
    pin.renderFlags.set({refreshState: true});
  }
  if (!settings.pinAnimation && !settings.pan && !settings.zoom) return;
  const pinStillPresent = () => canContinueJob(job) && note.object === pin;
  const delay = setTimeout(() => {
    delayedEffects.delete(delay);
    if (!pinStillPresent()) return;
    if (settings.pinAnimation && !reducedMotion.matches) pin.playRevealGlow(replay);
    if (settings.pan || settings.zoom) {
      sequence.camera = sequence.camera.then(() => {
        if (!pinStillPresent()) return;
        const target = {x: note.x, y: note.y};
        if (settings.zoom && !sequence.zoomed) {
          sequence.zoomed = true;
          target.scale = Math.max(canvas.stage.scale.x, REVEAL_ZOOM);
        }
        if (reducedMotion.matches) canvas.pan(target);
        else return canvas.animatePan({...target, duration: REVEAL_CAMERA_DURATION});
      }).catch(error => Hooks.onError("See Yourself reveal camera", error, {log: "warn"}));
    }
  }, REVEAL_DELAY);
  delayedEffects.add(delay);
}

function addWave(jobs, cueStarted) {
  for (const {note, replay, showId} of jobs) if (!replay && !showId) pending.add(note.uuid);
  waves.push({jobs, cueStarted, limit: 0, radius: 0});
  if (waveFrame === undefined) waveFrame = requestAnimationFrame(renderWaves);
}

function createRippleGeometry() {
  const segments = RIPPLE_SEGMENTS;
  const directions = new Float32Array(segments * 4);
  const offsets = new Float32Array(segments * 2);
  const indices = new Uint16Array(segments * 6);
  for (let i = 0; i < segments; i++) {
    const angle = i * 2 * Math.PI / segments;
    const x = Math.cos(angle);
    const y = Math.sin(angle);
    directions.set([x, y, x, y], i * 4);
    offsets.set([-1, 1], i * 2);
    const current = i * 2;
    const next = (current + 2) % offsets.length;
    indices.set([current, current + 1, next, current + 1, next + 1, next], i * 6);
  }
  return new PIXI.Geometry().addAttribute("aVertexPosition", directions, 2)
    .addAttribute("aOffset", offsets, 1).addIndex(indices);
}

class RippleLayer extends PIXI.Container {
  captureRadius = 0;
  clearRadius = 0;
  #snapshot;
  #context;
  #multisampled;

  render(renderer) {
    if (!this.visible || !this.renderable || this.worldAlpha <= 0) return;
    const {gl, view, screen} = renderer;
    if (gl !== this.#context) {
      this.#context = gl;
      this.#multisampled = gl.getContextAttributes()?.antialias ?? true;
    }
    const {width, height} = view;
    const viewport = renderer.renderTexture.viewportFrame;
    const source = renderer.framebuffer.current;
    const compatibleSource = source
      ? !source.multisample && source.colorTextures[0]?.type === PIXI.TYPES.UNSIGNED_BYTE
      : !this.#multisampled;
    const direct = compatibleSource && !viewport.x && !viewport.y
      && viewport.width === width && viewport.height === height;
    let snapshot;
    if (direct) {
      // All rings share the screen center. Copy their combined bounds once, at full resolution.
      snapshot = this.#snapshot ??= PIXI.RenderTexture.create({width, height, resolution: 1});
      if (snapshot.width !== width || snapshot.height !== height) snapshot.resize(width, height);
      const extentX = this.captureRadius * width / screen.width;
      const extentY = this.captureRadius * height / screen.height;
      const left = Math.max(0, Math.floor(width / 2 - extentX));
      const bottom = Math.max(0, Math.floor(height / 2 - extentY));
      const right = Math.min(width, Math.ceil(width / 2 + extentX));
      const top = Math.min(height, Math.ceil(height / 2 + extentY));
      renderer.batch.flush();
      renderer.texture.bind(snapshot);
      // Keep the framebuffer's native orientation and flip the sampling coordinates in the shader.
      const holeX = this.clearRadius * Math.SQRT1_2 * width / screen.width;
      const holeY = this.clearRadius * Math.SQRT1_2 * height / screen.height;
      const xMin = Math.max(left, Math.ceil(width / 2 - holeX));
      const xMax = Math.min(right, Math.floor(width / 2 + holeX));
      const yMin = Math.max(bottom, Math.ceil(height / 2 - holeY));
      const yMax = Math.min(top, Math.floor(height / 2 + holeY));
      if (xMax > xMin && yMax > yMin && (xMax - xMin) * (yMax - yMin) >= (right - left) * (top - bottom) / 5) {
        this.#copy(gl, left, bottom, right, yMin);
        this.#copy(gl, left, yMax, right, top);
        this.#copy(gl, left, yMin, xMin, yMax);
        this.#copy(gl, xMax, yMin, right, yMax);
      } else this.#copy(gl, left, bottom, right, top);
    } else snapshot = canvas.snapshot.getFramebufferTexture(renderer);
    for (const mesh of this.children) {
      mesh.shader.uniforms.uScene = snapshot;
      mesh.shader.uniforms.uFlipY = direct && !source;
    }
    super.render(renderer);
  }

  #copy(gl, left, bottom, right, top) {
    if (right > left && top > bottom) {
      gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, left, bottom, left, bottom, right - left, top - bottom);
    }
  }

  releaseSnapshot() {
    this.#snapshot?.destroy(true);
    this.#snapshot = undefined;
  }

  destroy(options) {
    this.releaseSnapshot();
    super.destroy(options);
  }
}

function getRippleMesh(index) {
  if (rippleMeshes[index]) return rippleMeshes[index];
  if (!rippleLayer) {
    rippleLayer = canvas.overlay.addChild(new RippleLayer());
    rippleLayer.name = "See Yourself shockwaves";
    rippleLayer.eventMode = "none";
  }
  const shader = PIXI.Shader.from(RIPPLE_VERTEX, RIPPLE_FRAGMENT, {
    uRadius: 0, uWidth: 1, uOpacity: 0, uFlipY: false, uScreen: new Float32Array(2), uScene: PIXI.Texture.EMPTY
  });
  const mesh = new PIXI.Mesh(rippleGeometry ??= createRippleGeometry(), shader);
  mesh.eventMode = "none";
  mesh.name = "See Yourself ripple";
  return rippleMeshes[index] = rippleLayer.addChild(mesh);
}

function contactDistance(note, origin, scale) {
  const point = canvas.clientCoordinatesFromCanvas(note);
  const x = point.x - origin.x;
  const y = point.y - origin.y;
  const distance = Math.hypot(x, y);
  const edge = distance && distance / Math.hypot(x / (note.iconSize * scale * 0.4), y / (note.iconSize * scale * 0.22));
  return Math.max(0, distance - edge);
}

function renderWaves(now) {
  waveFrame = undefined;
  if (!canvas.ready) return clearRevealEffects();
  const {width, height} = canvas.app.screen;
  const origin = {x: width / 2, y: height / 2};
  const thickness = Math.max(32, Math.min(65, Math.min(width, height) * 0.068));
  const screenEdge = Math.hypot(origin.x, origin.y);
  const scale = canvas.stage.scale.x;
  const active = Math.min(waves.length, MAX_RIPPLES);
  let captureRadius = 0;
  let clearRadius = Infinity;
  for (let index = 0; index < active; index++) {
    const wave = waves[index];
    if (wave.frameTime === undefined) {
      wave.jobs = wave.jobs.filter(job => {
        if (canContinueJob(job)) return true;
        clearPending(job);
        return false;
      });
      if (!wave.jobs.length) {
        if (rippleMeshes[index]) rippleMeshes[index].visible = false;
        wave.done = true;
        continue;
      }
      wave.frameTime = now;
      wave.elapsed = 0;
      if (!wave.cueStarted) startCue(wave.jobs);
    }
    // A slow first GPU frame must not skip straight from launch to contact.
    wave.elapsed += Math.min(now - wave.frameTime, 110);
    wave.frameTime = now;
    let nextContact = Infinity;
    wave.limit = Math.max(wave.limit, screenEdge + thickness * 1.5);
    for (const job of wave.jobs) {
      job.contact = contactDistance(job.note, origin, scale);
      nextContact = Math.min(nextContact, job.contact);
      wave.limit = Math.max(wave.limit, job.contact + thickness);
    }
    let progress = Math.min(wave.elapsed / RIPPLE_DURATION, 1);
    let radius = wave.limit * (1 - (1 - progress) ** 1.65);
    if (nextContact < radius) {
      // Render the front at the contact point on the same frame the pin appears.
      // Camera movement can also move a pin behind the front that has already passed.
      radius = Math.max(nextContact, wave.radius);
      progress = 1 - (1 - radius / wave.limit) ** (1 / 1.65);
      wave.elapsed = progress * RIPPLE_DURATION;
    }
    wave.radius = radius;
    const mesh = getRippleMesh(index);
    mesh.position.set(origin.x, origin.y);
    const uniforms = mesh.shader.uniforms;
    uniforms.uRadius = radius;
    uniforms.uWidth = thickness;
    uniforms.uScreen[0] = width;
    uniforms.uScreen[1] = height;
    uniforms.uOpacity = Math.min(progress * 10, 1, (1 - progress) * 2.5);
    mesh.visible = progress < 1 && radius - thickness < screenEdge;
    if (mesh.visible && uniforms.uOpacity > 0) {
      captureRadius = Math.max(captureRadius, radius + 1.5 * thickness + 2);
      // The shader offsets samples outward. Leave padding for mesh chords and linear filtering.
      clearRadius = Math.min(clearRadius, Math.max(0, (radius - thickness) * Math.cos(Math.PI / RIPPLE_SEGMENTS) - 3));
    }
    for (let i = wave.jobs.length - 1; i >= 0; i--) {
      const job = wave.jobs[i];
      if (!job.replay && !job.showId && (job.note.x !== job.x || job.note.y !== job.y)) {
        clearPending(job);
        wave.jobs.splice(i, 1);
        queueRevealCheck();
      } else if (radius >= job.contact) {
        wave.jobs.splice(i, 1);
        finishReveal(job);
      }
    }
    wave.done = progress >= 1;
  }
  for (let i = active; i < rippleMeshes.length; i++) if (rippleMeshes[i]) rippleMeshes[i].visible = false;
  for (let index = waves.length - 1; index >= 0; index--) if (waves[index].done) waves.splice(index, 1);
  if (rippleLayer) {
    rippleLayer.captureRadius = captureRadius;
    rippleLayer.clearRadius = clearRadius;
    rippleLayer.visible = captureRadius > 0;
    if (!waves.length) rippleLayer.releaseSnapshot();
  }
  if (waves.length) waveFrame = requestAnimationFrame(renderWaves);
}

function revealSpan(grid, distance) {
  const cell = Math.max(grid.size, grid.sizeX ?? grid.size, grid.sizeY ?? grid.size);
  // Leave room for grid and hex snapping before measuring the exact distance.
  return grid.distance > 0 && Number.isFinite(cell) ? (distance / grid.distance + 2) * cell : Infinity;
}

function indexCandidate(note, grid) {
  if (!isEligible(note)) {
    candidates.delete(note);
    return;
  }
  const settings = readReveal(note);
  candidates.set(note, settings, revealSpan(grid, settings.distance));
}

function checkProximity() {
  checkFrame = undefined;
  if (!canvas.ready || game.user.isGM) return;
  const sources = [];
  for (const token of checkAllTokens ? canvas.tokens.placeables : movedTokens) {
    if (!token.destroyed && token.document.isOwner && !token.document.hidden) sources.push(token.center);
  }
  movedTokens.clear();
  checkAllTokens = false;
  const grid = canvas.grid;
  if (!candidates) {
    candidates = new RevealIndex();
    for (const note of canvas.scene.notes) indexCandidate(note, grid);
  } else for (const note of changedNotes) indexCandidate(note, grid);
  changedNotes.clear();
  if (!sources.length) return;
  const matches = new Set();
  for (const origin of sources) {
    for (const entry of candidates.near(origin)) {
      const {note, settings, span} = entry;
      const {x, y} = note;
      if (Math.abs(origin.x - x) > span || Math.abs(origin.y - y) > span || matches.has(entry) || pending.has(note.uuid)) continue;
      if (grid.measurePath([origin, {x, y}]).distance <= settings.distance) matches.add(entry);
    }
  }
  if (!matches.size) return;
  const jobs = Array.from(matches).sort((a, b) => a.order - b.order).map(({note, settings}) => ({
    note, settings, x: note.x, y: note.y
  }));
  startRevealJobs(jobs);
}

function startRevealJobs(jobs) {
  const immediateJobs = [];
  const rippleJobs = [];
  const sequence = {camera: Promise.resolve(), zoomed: false};
  for (const job of jobs) {
    job.sequence = sequence;
    if (job.settings.ripple && !reducedMotion.matches) rippleJobs.push(job);
    else immediateJobs.push(job);
  }
  if (immediateJobs.length) {
    startCue([...immediateJobs, ...rippleJobs]);
    for (const job of immediateJobs) finishReveal(job);
  }
  if (rippleJobs.length) addWave(rippleJobs, immediateJobs.length > 0);
}

export function queueRevealCheck(token) {
  if (game.user.isGM || !canvas.ready || (candidates?.entries.size === 0 && !changedNotes.size)) return;
  if (token && (!token.document.isOwner || token.document.hidden)) return;
  if (token) movedTokens.add(token);
  else checkAllTokens = true;
  if (checkFrame === undefined) checkFrame = requestAnimationFrame(checkProximity);
}

export function refreshRevealCandidates(note) {
  if (game.user.isGM || (note && note.parent !== canvas.scene)) return;
  if (note) changedNotes.add(note);
  else candidates = undefined;
  queueRevealCheck();
}

export function syncRevealHistory(history) {
  const prefix = `${canvas.scene.id}-`;
  for (const key of Object.keys(history)) {
    const id = key.startsWith("-=") ? key.slice(2) : key;
    if (!id.startsWith(prefix)) continue;
    const note = canvas.scene.notes.get(id.slice(prefix.length));
    if (!note || discovered.has(note.uuid)) continue;
    note.object?.renderFlags.set({refreshVisibility: true});
    if (history[key] === true) candidates?.delete(note);
    else refreshRevealCandidates(note);
  }
}

export function clearRevealEffects() {
  for (const delay of delayedEffects) clearTimeout(delay);
  delayedEffects.clear();
  clearVignette();
  cancelAnimationFrame(checkFrame);
  cancelAnimationFrame(waveFrame);
  checkFrame = waveFrame = undefined;
  candidates = undefined;
  checkAllTokens = false;
  movedTokens.clear();
  changedNotes.clear();
  waves.length = 0;
  pending.clear();
  showing.clear();
  for (const mesh of rippleMeshes) {
    if (!mesh || mesh.destroyed) continue;
    const shader = mesh.shader;
    mesh.destroy();
    shader.destroy();
  }
  rippleMeshes.length = 0;
  if (rippleLayer && !rippleLayer.destroyed) rippleLayer.destroy();
  rippleLayer = undefined;
  messages?.remove();
  messages = undefined;
}
