import {openConfig} from "./config.mjs";
import {canViewPin, element, getSavedPinPage, isPin, MODULE_ID, organizeSavedPins, pinIsHidden, placeSavedPin, readReveal, removePin} from "./journal.mjs";
import {clearRevealEffects, isRevealVisible, queueRevealCheck, receiveRevealUpdate, refreshRevealCandidates, replayReveal, syncRevealHistory, toggleRevealVisibility} from "./reveal.mjs";
import {clearPreviewPreparation, closeViewer, dismissPreviewOutside, hidePreview, isPreviewOpenFor, leavePreviewAnchor, showPreview, showViewer, warmPreview} from "./viewer.mjs";

const TOOL_NAME = "see-yourself";
const EYE_OUTLINE = "M -16 0 C -10 -6.5 -5.5 -8.4 0 -8.4 C 5.5 -8.4 10 -6.5 16 0 C 10 6.5 5.5 8.4 0 8.4 C -5.5 8.4 -10 6.5 -16 0 Z";
const REVEAL_GLOW_DURATION = 1450;
const REVEAL_GLOW_PULSES = 2;
const MENU_WIDTH = 186;
const REPLAY_MENU_HEIGHT = 178;
const REPLAY_ACTIONS = [
  ["full", "Play full"], ["ripple", "Play Ripple"], ["text", "Play text"],
  ["sound", "Play sound"], ["pan", "Play pan and highlight"]
];
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const scenePins = new Set();
const idlePins = new Set();
let contextMenu;
let menuPin;
let eyeTimer;
let eyeTextures;
let glowTexture;
let eyeAnimations = new Set();
let activeEyeAnimations;
let eyeFrame;

function advanceEyeAnimations(now) {
  eyeFrame = undefined;
  activeEyeAnimations = eyeAnimations;
  eyeAnimations = new Set();
  for (const callback of activeEyeAnimations) callback(now);
  activeEyeAnimations = undefined;
}

function scheduleEyeAnimation(callback) {
  eyeAnimations.add(callback);
  eyeFrame ??= requestAnimationFrame(advanceEyeAnimations);
  return callback;
}

function cancelEyeAnimation(callback) {
  activeEyeAnimations?.delete(callback);
  if (!eyeAnimations.delete(callback) || eyeAnimations.size) return;
  cancelAnimationFrame(eyeFrame);
  eyeFrame = undefined;
}

function closeMenu() {
  if (!menuPin) return;
  contextMenu.querySelector(".sy-replay-menu").hidden = true;
  contextMenu.querySelector(".sy-replay-toggle").setAttribute("aria-expanded", "false");
  contextMenu.hidden = true;
  menuPin = undefined;
}

function makeMenu() {
  const menu = element("div", "sy-pin-menu");
  menu.hidden = true;
  const hide = element("button", "", "Hide");
  const configure = element("button", "", "Configure");
  const replay = element("button", "sy-replay-toggle", "Play Reveal animation");
  const arrow = element("i", "fa-solid fa-chevron-right");
  arrow.setAttribute("aria-hidden", "true");
  replay.append(arrow);
  replay.setAttribute("aria-expanded", "false");
  replay.setAttribute("aria-controls", "sy-replay-menu");
  const submenu = element("div", "sy-replay-menu");
  submenu.id = "sy-replay-menu";
  submenu.hidden = true;
  submenu.setAttribute("role", "group");
  submenu.setAttribute("aria-label", "Reveal effects");
  for (const [mode, label] of REPLAY_ACTIONS) {
    const action = element("button", "", label);
    action.type = "button";
    action.addEventListener("click", async () => {
      const note = menuPin.document;
      closeMenu();
      try {
        await replayReveal(note, mode);
      } catch (error) {
        Hooks.onError("See Yourself replay reveal", error, {log: "error", notify: "error"});
      }
    });
    submenu.append(action);
  }
  const toggleSubmenu = (open, focus = false) => {
    submenu.hidden = !open;
    replay.setAttribute("aria-expanded", String(open));
    if (focus) (open ? submenu.firstElementChild : replay).focus();
  };
  replay.addEventListener("click", () => toggleSubmenu(submenu.hidden));
  replay.addEventListener("keydown", event => {
    if (event.key !== "ArrowRight") return;
    event.preventDefault();
    toggleSubmenu(true, true);
  });
  submenu.addEventListener("keydown", event => {
    if (!["ArrowLeft", "Escape"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    toggleSubmenu(false, true);
  });
  const remove = element("button", "", "Remove");
  hide.type = configure.type = replay.type = remove.type = "button";
  remove.title = "Remove pin from scene";
  menu.setAttribute("role", "group");
  menu.setAttribute("aria-label", "See Yourself pin actions");
  hide.addEventListener("click", async () => {
    const pin = menuPin;
    closeMenu();
    try {
      await toggleRevealVisibility(pin.document);
    } catch (error) {
      Hooks.onError("See Yourself hide", error, {log: "error", notify: "error"});
    }
  });
  configure.addEventListener("click", () => {
    const pin = menuPin;
    closeMenu();
    openConfig({note: pin.document, scene: pin.document.parent});
  });
  remove.addEventListener("click", async () => {
    const pin = menuPin;
    closeMenu();
    try {
      await removePin(pin.document);
    } catch (error) {
      Hooks.onError("See Yourself remove", error, {log: "error", notify: "error"});
    }
  });
  menu.append(hide, configure, replay, submenu, remove);
  document.body.append(menu);
  return menu;
}

function openMenu(pin, event) {
  const menu = contextMenu ??= makeMenu();
  const center = canvas.clientCoordinatesFromCanvas({x: pin.x, y: pin.y});
  const edge = canvas.clientCoordinatesFromCanvas({x: pin.x + pin.document.iconSize / 2, y: pin.y});
  const gap = edge.x - center.x + 7;
  const right = center.x + gap;
  const enabled = readReveal(pin.document).enabled;
  const menuHeight = enabled ? 144 : 110;
  const idealX = right + MENU_WIDTH <= innerWidth - 4 ? right : center.x - gap - MENU_WIDTH;
  const x = Math.max(4, Math.min(idealX, innerWidth - MENU_WIDTH - 4));
  const y = Math.max(4, Math.min(event.clientY, innerHeight - menuHeight - 4));
  let submenuX = x + MENU_WIDTH + 4;
  let submenuY = y + 70;
  if (submenuX + MENU_WIDTH > innerWidth - 4) {
    submenuX = x - MENU_WIDTH - 4;
    if (submenuX < 4) {
      submenuX = x;
      submenuY = y + menuHeight + 4 <= innerHeight - REPLAY_MENU_HEIGHT
        ? y + menuHeight + 4 : Math.max(4, y - REPLAY_MENU_HEIGHT - 4);
    }
  }
  menu.style.left = `${x}px`;
  menu.style.top = `${y}px`;
  menu.style.setProperty("--sy-submenu-left", `${submenuX}px`);
  menu.style.setProperty("--sy-submenu-top", `${Math.max(4, Math.min(submenuY, innerHeight - REPLAY_MENU_HEIGHT - 4))}px`);
  menu.querySelector(".sy-replay-toggle").hidden = !enabled;
  menu.firstElementChild.textContent = pinIsHidden(pin.document) ? "Show" : "Hide";
  menuPin = pin;
  menu.hidden = false;
  hidePreview();
}

function contextPinAt(event) {
  if (!scenePins.size || !game.user.isGM || !canvas.ready || event.target !== canvas.app.view) return null;
  const point = canvas.canvasCoordinatesFromClient({x: event.clientX, y: event.clientY});
  const layer = canvas.notes;
  const notes = layer.quadtree?.getObjects(new PIXI.Rectangle(point.x, point.y, 1, 1)) ?? layer.placeables;
  let hit;
  for (const note of notes) {
    if (!note.worldVisible || !note.isInteractable || !note.bounds.contains(point.x, point.y)) continue;
    if (!hit || note.zIndex > hit.zIndex || (note.zIndex === hit.zIndex
      && layer.objects.getChildIndex(note) > layer.objects.getChildIndex(hit))) hit = note;
  }
  return isPin(hit?.document) ? hit : null;
}

function between(min, max) {
  return min + Math.random() * (max - min);
}

function eyeTexture(path, {pupil = false} = {}) {
  const drawing = element("canvas");
  drawing.width = drawing.height = 128;
  const context = drawing.getContext("2d");
  context.setTransform(3.2, 0, 0, 3.2, 64, 64);
  context.lineCap = context.lineJoin = "round";
  context.strokeStyle = "#161616";
  context.lineWidth = pupil ? 3 : 4;
  context.stroke(path);
  context.strokeStyle = "#fff";
  context.lineWidth = pupil ? 1.4 : 2.2;
  context.stroke(path);
  if (pupil) {
    context.beginPath();
    context.arc(0, 0, 2.4, 0, 2 * Math.PI);
    context.fillStyle = "#fff";
    context.fill();
  }
  return PIXI.Texture.from(drawing);
}

function drawEye() {
  if (!eyeTextures) {
    const outline = new Path2D(EYE_OUTLINE);
    const iris = new Path2D();
    iris.arc(0, 0, 5.1, 0, 2 * Math.PI);
    eyeTextures = [eyeTexture(outline), eyeTexture(iris, {pupil: true})];
  }
  const eye = new PIXI.Container();
  eye.eventMode = "none";
  for (const texture of eyeTextures) {
    const sprite = eye.addChild(new PIXI.Sprite(texture));
    sprite.anchor.set(0.5);
    sprite.width = sprite.height = 40;
  }
  return eye;
}

function getGlowTexture() {
  if (glowTexture) return glowTexture;
  const image = element("canvas");
  image.width = image.height = 256;
  const context = image.getContext("2d");
  context.setTransform(6.5, 0, 0, 6.6, 128, 128);
  context.lineJoin = "round";
  const outline = new Path2D(EYE_OUTLINE);
  context.shadowColor = "#ffae26";
  context.shadowBlur = 26;
  context.strokeStyle = "#ffb83b";
  context.lineWidth = 3.1;
  context.stroke(outline);
  context.shadowBlur = 0;
  context.strokeStyle = "#ffe5a0";
  context.lineWidth = 1.35;
  context.stroke(outline);
  glowTexture = PIXI.Texture.from(image);
  return glowTexture;
}

function installNoteClass() {
  class EyeControlIcon extends foundry.canvas.containers.ControlIcon {
    _refresh() {
      // The eye supplies its own artwork. Core only needs the centered hit area.
      this.pivot.set(this.size / 2);
      this.hitArea.width = this.hitArea.height = this.size;
      foundry.canvas.interaction.MouseInteractionManager.emulateMoveEvent();
    }
  }

  CONFIG.Note.objectClass = class SeeYourselfNote extends CONFIG.Note.objectClass {
    eyeGraphic;
    #strike;
    #gazeFrame;
    #glowFrame;
    #revealGlow;
    #blinkFrame;
    #nextBlink;
    #nextLook;
    #lookUntil;
    #doubleBlink = false;

    get isVisible() {
      if (isPin(this.document) && (!canViewPin(this.document) || !isRevealVisible(this.document))) return false;
      return super.isVisible;
    }

    _drawControlIcon() {
      if (!isPin(this.document)) return super._drawControlIcon();
      const icon = new EyeControlIcon({size: this.document.iconSize});
      icon.bg.visible = icon.border.visible = icon.icon.visible = icon.tooltip.visible = false;
      this.#strike = undefined;
      this.eyeGraphic = icon.addChild(drawEye());
      if (!this.isPreview) scenePins.add(this);
      return icon;
    }

    #drawStrike() {
      const strike = this.controlIcon.addChild(new PIXI.Graphics());
      strike.eventMode = "none";
      strike.lineStyle(4, 0x161616).moveTo(-16, 12).lineTo(16, -12);
      strike.lineStyle(2, 0x898989).moveTo(-16, 12).lineTo(16, -12);
      strike.alpha = 0.68;
      const size = this.document.iconSize;
      strike.position.set(size / 2);
      strike.scale.set(size / 40);
      return strike;
    }

    _drawTooltip() {
      return isPin(this.document) ? new PIXI.Container() : super._drawTooltip();
    }

    _refreshTooltip() {
      if (!isPin(this.document)) super._refreshTooltip();
    }

    _refreshSize() {
      super._refreshSize();
      const size = this.document.iconSize;
      if (this.eyeGraphic) {
        this.eyeGraphic.position.set(size / 2);
        this.eyeGraphic.scale.set(size / 40);
      }
      if (this.#strike) {
        this.#strike.position.set(size / 2);
        this.#strike.scale.set(size / 40);
      }
    }

    _refreshElevation() {
      if (!isPin(this.document)) super._refreshElevation();
    }

    updateIdleEye(now, busy) {
      this.#nextBlink ??= now + between(1200, 6500);
      this.#nextLook ??= now + between(3500, 10500);
      if (now >= this.#nextBlink) {
        this.#blink();
        this.#doubleBlink = !this.#doubleBlink && Math.random() < 0.13;
        this.#nextBlink = now + (this.#doubleBlink ? between(260, 380) : between(2200, 6700));
      }
      if (busy) {
        this.#nextLook = Math.max(this.#nextLook, now + 850);
        this.#lookUntil = undefined;
      } else if (this.#lookUntil !== undefined && now >= this.#lookUntil) {
        this.#lookUntil = undefined;
        this.setEyeLook();
      } else if (now >= this.#nextLook) {
        const direction = Math.random() < 0.5 ? -1 : 1;
        this.setEyeLook(direction, [-1, 0, 0, 0.7][Math.floor(Math.random() * 4)]);
        this.#lookUntil = now + between(550, 1250);
        this.#nextLook = now + between(5100, 13900);
      }
    }

    #blink() {
      cancelEyeAnimation(this.#blinkFrame);
      const duration = between(160, 235);
      const midpoint = duration * 0.42;
      let start;
      let reachedClosed = false;
      const tick = now => {
        const eye = this.eyeGraphic;
        if (!eye || eye.destroyed) return;
        start ??= now;
        if (!reachedClosed && now - start >= midpoint) {
          reachedClosed = true;
          start = now - midpoint;
        }
        const elapsed = now - start;
        const phase = elapsed <= midpoint ? elapsed / midpoint : (duration - elapsed) / (duration - midpoint);
        eye.scale.y = eye.scale.x * (1 - 0.87 * Math.sin(Math.max(phase, 0) * Math.PI / 2) ** 2);
        if (elapsed < duration) this.#blinkFrame = scheduleEyeAnimation(tick);
      };
      this.#blinkFrame = scheduleEyeAnimation(tick);
    }

    playRevealGlow(replay = false) {
      if (!this.controlIcon || this.controlIcon.destroyed || !this.eyeGraphic || (!replay && pinIsHidden(this.document))) return;
      this.#stopRevealGlow();
      const icon = this.controlIcon;
      const sprite = new PIXI.Sprite(getGlowTexture());
      sprite.eventMode = "none";
      sprite.anchor.set(0.5);
      sprite.alpha = 0;
      const standalone = replay && !this.worldVisible;
      if (standalone) canvas.overlay.addChild(sprite);
      else icon.addChildAt(sprite, icon.getChildIndex(this.eyeGraphic));
      this.#revealGlow = sprite;
      let start;
      const pulse = now => {
        if (sprite.destroyed) return;
        start ??= now;
        const time = Math.min((now - start) / REVEAL_GLOW_DURATION, 1);
        const envelope = Math.min(time * 8, (1 - time) * 4, 1);
        let size = this.document.iconSize;
        if (standalone) {
          sprite.position.copyFrom(canvas.clientCoordinatesFromCanvas(this.document));
          size *= canvas.stage.scale.x;
        } else sprite.position.set(size / 2);
        sprite.width = sprite.height = size * (1.08 + 0.08 * time);
        sprite.alpha = envelope * (0.23 + 0.77 * Math.sin(time * Math.PI * REVEAL_GLOW_PULSES) ** 2);
        if (time < 1) this.#glowFrame = scheduleEyeAnimation(pulse);
        else this.#stopRevealGlow();
      };
      this.#glowFrame = scheduleEyeAnimation(pulse);
    }

    #stopRevealGlow() {
      cancelEyeAnimation(this.#glowFrame);
      const sprite = this.#revealGlow;
      if (sprite && !sprite.destroyed) sprite.destroy();
      this.#revealGlow = undefined;
    }

    setEyeLook(x = 0, y = 0) {
      const iris = this.eyeGraphic?.children[1];
      if (!iris || iris.destroyed || pinIsHidden(this.document)) return;
      cancelEyeAnimation(this.#gazeFrame);
      const from = {x: iris.x, y: iris.y};
      const length = Math.hypot(x, y) || 1;
      const to = {x: 5.2 * x / length, y: 2.3 * y / length};
      if (from.x === to.x && from.y === to.y) return;
      if (reducedMotion.matches) {
        iris.position.set(to.x, to.y);
        return;
      }
      const start = performance.now();
      const move = now => {
        if (iris.destroyed) return;
        const time = Math.min((now - start) / 95, 1);
        const progress = 1 - (1 - time) ** 2;
        iris.position.set(from.x + (to.x - from.x) * progress, from.y + (to.y - from.y) * progress);
        if (time < 1) this.#gazeFrame = scheduleEyeAnimation(move);
      };
      this.#gazeFrame = scheduleEyeAnimation(move);
    }

    #resetEye() {
      cancelEyeAnimation(this.#gazeFrame);
      cancelEyeAnimation(this.#blinkFrame);
      this.#stopRevealGlow();
      this.eyeGraphic.scale.y = this.eyeGraphic.scale.x;
      this.eyeGraphic.children[1].position.set(0);
      this.#nextBlink = this.#nextLook = this.#lookUntil = undefined;
      this.#doubleBlink = false;
    }

    _refreshVisibility() {
      super._refreshVisibility();
      if (!scenePins.has(this)) return;
      if (this.visible && !pinIsHidden(this.document)) {
        idlePins.add(this);
        startIdleEyes();
      } else if (idlePins.delete(this)) {
        this.#resetEye();
        if (!idlePins.size) stopIdleEyes();
      }
    }

    _refreshState() {
      super._refreshState();
      if (!isPin(this.document)) return;
      this.tooltip.visible = false;
      this.controlIcon.tooltip.visible = false;
      const hidden = pinIsHidden(this.document);
      if (hidden) this.#strike ??= this.#drawStrike();
      if (this.#strike) this.#strike.visible = hidden;
      const highlighted = this.hover || this.controlled;
      if (this.eyeGraphic) this.eyeGraphic.alpha = hidden ? 0.53 : highlighted ? 1 : 0.88;
    }

    _onUpdate(changed, options, userId) {
      super._onUpdate(changed, options, userId);
      if (!isPin(this.document) || !changed.flags?.[MODULE_ID]) return;
      if (changed.flags[MODULE_ID].hidden === true) this.#stopRevealGlow();
      this.renderFlags.set({refreshState: true});
    }

    _createInteractionManager() {
      const manager = super._createInteractionManager();
      if (manager && isPin(this.document)) {
        manager.permissions.clickLeft = () => this.isInteractable && canViewPin(this.document) && isRevealVisible(this.document);
        manager.permissions.clickLeft2 = () => false;
        manager.permissions.clickRight2 = () => false;
      }
      return manager;
    }

    _canControl(user, event) {
      if (isPin(this.document) && !user.isGM) return false;
      return super._canControl(user, event);
    }

    _canHUD(user, event) {
      if (isPin(this.document)) return user.isGM && this.isInteractable;
      return super._canHUD(user, event);
    }

    _onClickLeft(event) {
      if (!isPin(this.document) || this._canControl(game.user, event)) return super._onClickLeft(event);
      event.stopPropagation();
    }

    _onUnclickLeft(event) {
      super._onUnclickLeft(event);
      if (!isPin(this.document) || event.type.endsWith("outside")) return;
      if (event.shiftKey && this._canControl(game.user, event)) return;
      closeMenu();
      showViewer(this);
    }

    _onClickRight(event) {
      if (!isPin(this.document)) return super._onClickRight(event);
      event.stopPropagation();
      this.toggleContextMenu(event);
    }

    toggleContextMenu(event) {
      if (menuPin === this) return closeMenu();
      if (this._canControl(game.user, event) && !this.controlled) this.control({releaseOthers: !event.shiftKey});
      openMenu(this, event);
    }

    _onDragLeftStart(event) {
      if (isPin(this.document)) {
        closeMenu();
        hidePreview(this);
      }
      return super._onDragLeftStart(event);
    }

    _pasteObject(offset, options) {
      const data = super._pasteObject(offset, options);
      if (isPin(this.document) && (!options?.cut || options?.hidden)) {
        const flags = options?.cut ? {} : {showReveal: null, revealCue: null};
        if (options?.hidden) flags.hidden = true;
        data.flags = {[MODULE_ID]: flags};
      }
      return data;
    }

    _destroy(options) {
      scenePins.delete(this);
      if (idlePins.delete(this) && !idlePins.size) stopIdleEyes();
      cancelEyeAnimation(this.#gazeFrame);
      cancelEyeAnimation(this.#blinkFrame);
      this.#stopRevealGlow();
      if (isPin(this.document) && !this.isPreview) {
        if (menuPin === this) closeMenu();
        hidePreview(this);
        closeViewer(this, true);
      }
      return super._destroy(options);
    }
  };
}

function installPlacementTool() {
  Hooks.on("getSceneControlButtons", controls => {
    if (!game.user.isGM || !controls.notes) return;
    controls.notes.tools[TOOL_NAME] = {
      name: TOOL_NAME, title: "Place See Yourself Pin", icon: "fa-solid fa-eye", order: 2.5,
      control: true, interaction: true
    };
  });

  const layer = foundry.canvas.layers.NotesLayer.prototype;
  const onClickLeft = layer._onClickLeft;
  layer._onClickLeft = function (event) {
    if (!game.user.isGM || ui.controls.tool?.name !== TOOL_NAME) return onClickLeft.call(this, event);
    const position = event.getLocalPosition(canvas.stage);
    const origin = event.shiftKey ? position : canvas.grid.getCenterPoint(position);
    const point = {x: Math.round(origin.x), y: Math.round(origin.y)};
    if (canvas.dimensions.rect.contains(point.x, point.y)) openConfig({scene: canvas.scene, point});
  };

  const onDropData = layer._onDropData;
  layer._onDropData = async function (event, data) {
    if (!game.user.isGM || !["JournalEntry", "JournalEntryPage"].includes(data.type)) return onDropData.call(this, event, data);
    const scene = canvas.scene;
    const dropped = await foundry.documents[data.type].implementation.fromDropData(data);
    const page = getSavedPinPage(dropped);
    if (!page) return onDropData.call(this, event, data);
    const origin = data.x === undefined || data.y === undefined
      ? canvas.canvasCoordinatesFromClient({x: event.clientX, y: event.clientY}) : {x: data.x, y: data.y};
    const position = event.shiftKey ? origin : this.getSnappedPoint(origin);
    const point = {x: Math.round(position.x), y: Math.round(position.y)};
    if (canvas.scene !== scene || !canvas.dimensions.rect.contains(point.x, point.y)) return false;
    try {
      return await placeSavedPin(scene, point, page);
    } catch (error) {
      Hooks.onError("See Yourself drop", error, {log: "error", notify: "error"});
      return false;
    }
  };

  Hooks.on("pasteNote", objects => {
    if (objects.some(object => isPin(object.document)) && (!game.user.isGM || !canvas.notes.active)) return false;
  });
}

function updateIdleEyes() {
  if (!canvas.ready || !canvas.notes.objects?.worldVisible || reducedMotion.matches) return;
  const now = performance.now();
  const {a, b, c, d, tx, ty} = canvas.stage.worldTransform;
  const {width, height} = canvas.app.screen;
  for (const pin of idlePins) {
    const {x, y} = pin;
    const screenX = a * x + c * y + tx;
    const screenY = b * x + d * y + ty;
    if (screenX < 0 || screenX > width || screenY < 0 || screenY > height || !pin.worldVisible) continue;
    pin.updateIdleEye(now, pin.hover || menuPin === pin || isPreviewOpenFor(pin));
  }
}

function startIdleEyes() {
  if (canvas.ready && idlePins.size && eyeTimer === undefined && !document.hidden && !reducedMotion.matches) {
    eyeTimer = setInterval(updateIdleEyes, 190);
  }
}

function stopIdleEyes() {
  clearInterval(eyeTimer);
  eyeTimer = undefined;
}

function updateIdleEyeTimer() {
  if (document.hidden || reducedMotion.matches) stopIdleEyes();
  else startIdleEyes();
}

function refreshJournal(journal) {
  if (!canvas.ready) return;
  for (const pin of scenePins) {
    if (pin.document.entryId !== journal.id) continue;
    pin.renderFlags.set({refreshVisibility: true});
    hidePreview(pin);
    warmPreview(pin.document);
    if (!canViewPin(pin.document)) closeViewer(pin, true);
    refreshRevealCandidates(pin.document);
  }
}

Hooks.once("init", () => {
  installNoteClass();
  installPlacementTool();
  document.addEventListener("visibilitychange", updateIdleEyeTimer);
  reducedMotion.addEventListener("change", updateIdleEyeTimer);
  document.addEventListener("pointerdown", event => {
    dismissPreviewOutside(event);
    if (event.button === 2) {
      const pin = contextPinAt(event);
      if (pin) {
        event.preventDefault();
        event.stopPropagation();
        pin.toggleContextMenu(event);
        return;
      }
    }
    if (menuPin && !contextMenu.contains(event.target)) closeMenu();
  }, true);
  document.addEventListener("contextmenu", event => {
    if (contextPinAt(event)) event.preventDefault();
  }, true);
  document.addEventListener("keydown", event => { if (event.key === "Escape") closeMenu(); });
});

Hooks.once("ready", () => {
  if (!game.user.isGM) return;
  contextMenu ??= makeMenu();
  requestIdleCallback(() => organizeSavedPins().catch(error => {
    Hooks.onError("See Yourself Journal folders", error, {log: "error", notify: "warn"});
  }));
});

Hooks.on("hoverNote", (pin, hovered) => {
  if (!isPin(pin.document)) return;
  if (hovered && !menuPin) showPreview(pin);
  else leavePreviewAnchor(pin);
});

Hooks.on("updateNote", (note, changed, _options, userId) => {
  if (!isPin(note)) return;
  receiveRevealUpdate(note, changed.flags?.[MODULE_ID], userId);
  const pin = note.object;
  if (pin) {
    hidePreview(pin);
    if (!canViewPin(note) || !isRevealVisible(note)) closeViewer(pin, true);
  }
  if (!changed.flags?.[MODULE_ID]?.revealCue || Object.keys(changed.flags[MODULE_ID]).length > 1) refreshRevealCandidates(note);
});

for (const hook of ["updateJournalEntry", "deleteJournalEntry"]) Hooks.on(hook, refreshJournal);
for (const hook of ["updateJournalEntryPage", "deleteJournalEntryPage"]) Hooks.on(hook, page => refreshJournal(page.parent));
Hooks.on("createNote", note => {
  if (!isPin(note)) return;
  warmPreview(note);
  refreshRevealCandidates(note);
});
Hooks.on("deleteNote", note => { if (isPin(note)) refreshRevealCandidates(note); });
Hooks.on("refreshToken", (token, flags) => {
  if (!token.isPreview && (flags.refreshPosition || flags.refreshSize)) queueRevealCheck(token);
});
Hooks.on("createToken", () => queueRevealCheck());
Hooks.on("updateToken", (_token, changed) => {
  if (["actorId", "hidden", "level"].some(field => field in changed)) queueRevealCheck();
});
Hooks.on("updateActor", (_actor, changed) => { if (changed.ownership) queueRevealCheck(); });
Hooks.on("updateUser", (user, changed) => {
  if (user !== game.user || !canvas.ready || !changed.flags?.[MODULE_ID]?.revealed) return;
  syncRevealHistory(changed.flags[MODULE_ID].revealed);
});
Hooks.on("canvasReady", () => {
  startIdleEyes();
  for (const pin of idlePins) warmPreview(pin.document);
  refreshRevealCandidates();
});
Hooks.on("canvasPan", () => { closeMenu(); hidePreview(); });
Hooks.on("canvasTearDown", () => {
  clearRevealEffects();
  clearPreviewPreparation();
  stopIdleEyes();
  idlePins.clear();
  scenePins.clear();
  closeMenu();
  hidePreview();
  closeViewer(undefined, true);
});
