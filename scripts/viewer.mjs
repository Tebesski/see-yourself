import {canViewPin, element, fileName, pinIsHidden, readPin} from "./journal.mjs";

const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const excerpts = new WeakMap();
const preparing = new Set();
const CLOSE_DURATION = 240;
let prepareRequest;
let preview;
let fadingPreview;
let viewer;

function iconButton(icon, label) {
  const button = element("button", "sy-arrow");
  button.type = "button";
  button.setAttribute("aria-label", label);
  const glyph = element("i", `fa-solid ${icon}`);
  glyph.setAttribute("aria-hidden", "true");
  button.append(glyph);
  return button;
}

function closeAnchor(label, action) {
  const anchor = element("a", "sy-close");
  anchor.tabIndex = 0;
  anchor.autofocus = true;
  anchor.setAttribute("role", "button");
  anchor.setAttribute("aria-label", label);
  const glyph = element("i", "fa-solid fa-xmark");
  glyph.setAttribute("aria-hidden", "true");
  anchor.append(glyph);
  anchor.addEventListener("click", event => {
    event.preventDefault();
    action();
  });
  anchor.addEventListener("keydown", event => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      anchor.click();
    }
  });
  return anchor;
}

function textContent(html) {
  const template = element("template");
  template.innerHTML = html;
  if (!game.user.isGM) template.content.querySelectorAll("section.secret:not(.revealed)").forEach(node => node.remove());
  return template.content;
}

function previewText(note, html) {
  const page = note.page;
  const cached = page && excerpts.get(page);
  if (cached?.html === html) return cached.content;
  if (!html) {
    if (page) excerpts.set(page, {html, content: null, source: page.text?.content});
    return null;
  }
  const content = textContent(html);
  content.querySelectorAll("audio, video, iframe, object, embed, button, input").forEach(node => node.remove());
  for (const image of content.querySelectorAll("img")) {
    image.decoding = "async";
    image.loading = "lazy";
  }
  if (page) excerpts.set(page, {html, content, source: page.text?.content});
  return content;
}

export function warmPreview(note) {
  if (pinIsHidden(note) || !canViewPin(note)) return;
  preparing.add(note);
  if (prepareRequest !== undefined) return;
  const prepare = deadline => {
    for (const next of preparing) {
      preparing.delete(next);
      const pin = next.parent === canvas.scene ? next.object : null;
      if (pin?.worldVisible && !canvas.isOffscreen(pin) && !pinIsHidden(next) && canViewPin(next)) {
        const page = next.page;
        const cached = page && excerpts.get(page);
        if (!cached || cached.source !== page.text?.content) previewText(next, readPin(next).text);
      }
      if (deadline.timeRemaining() < 4) break;
    }
    prepareRequest = preparing.size ? requestIdleCallback(prepare) : undefined;
  };
  prepareRequest = requestIdleCallback(prepare);
}

export function clearPreviewPreparation() {
  if (prepareRequest !== undefined) cancelIdleCallback(prepareRequest);
  prepareRequest = undefined;
  preparing.clear();
}

function gallery(images, onZoom, {compact = false} = {}) {
  const container = element("div", "sy-gallery");
  const slots = Math.min(images.length, 3);
  container.dataset.slots = slots;
  container.style.setProperty("--sy-slots", slots);
  const strip = element("div", "sy-strip");
  container.append(strip);
  let start = 0;
  let visibleCards = new Map();
  let fade;
  const position = images.length > (compact ? 1 : slots) ? element("span", "sy-gallery-position") : null;

  function createCard(index) {
    const asset = images[index];
    const thumbnail = element("img");
    thumbnail.decoding = "async";
    thumbnail.loading = "lazy";
    thumbnail.src = asset.src;
    thumbnail.alt = asset.label || `Image ${index + 1}`;
    const button = element("button", "sy-image");
    button.type = "button";
    button.setAttribute("aria-label", `Enlarge ${thumbnail.alt}`);
    button.append(thumbnail);
    button.addEventListener("click", () => onZoom(thumbnail));
    return button;
  }

  function draw(animate) {
    const cards = new Map();
    for (let offset = 0; offset < slots; offset++) {
      const index = (start + offset) % images.length;
      cards.set(index, visibleCards.get(index) ?? createCard(index));
    }
    for (const [index, card] of visibleCards) if (!cards.has(index)) card.remove();
    visibleCards = cards;
    let next = strip.firstElementChild;
    for (const card of cards.values()) {
      if (card === next) next = next.nextElementSibling;
      else strip.insertBefore(card, next);
    }
    if (position) position.textContent = `Image ${start + 1} of ${images.length}`;
    if (animate && !reducedMotion.matches) {
      fade?.cancel();
      fade = strip.animate([{opacity: 0.45}, {opacity: 1}], {duration: 220});
    }
  }

  function advance(step) {
    start = (start + step + images.length) % images.length;
    draw(true);
  }

  if (position) {
    container.classList.add("sy-gallery-scrollable");
    const previous = iconButton("fa-chevron-left", "Previous image");
    const next = iconButton("fa-chevron-right", "Next image");
    previous.addEventListener("click", () => advance(-1));
    next.addEventListener("click", () => advance(1));
    position.setAttribute("aria-live", "polite");
    strip.before(previous);
    strip.after(next, position);
    let lastScroll = -Infinity;
    container.addEventListener("wheel", event => {
      const scroll = event.shiftKey ? event.deltaY || event.deltaX : event.deltaX;
      if (!scroll) return;
      event.preventDefault();
      if (event.timeStamp - lastScroll < 240) return;
      lastScroll = event.timeStamp;
      advance(Math.sign(scroll));
    }, {passive: false});
  }

  draw(false);
  return container;
}

function createPlayback(sounds) {
  const players = sounds.map(({src}) => {
    const player = element("audio");
    player.preload = "none";
    player.src = src;
    return player;
  });
  let active = false;
  let stopped = false;
  let autoplayIndex;

  function playFrom(index) {
    const player = players[index];
    if (!player || stopped) return;
    autoplayIndex = index;
    player.play().catch(error => {
      if (stopped || autoplayIndex !== index) return;
      autoplayIndex = undefined;
      if (["NotSupportedError", "NetworkError"].includes(error.name)) playFrom(index + 1);
    });
  }

  players.forEach((player, index) => {
    player.addEventListener("play", () => {
      active = true;
      if (autoplayIndex !== index) autoplayIndex = undefined;
      for (const other of players) if (other !== player) other.pause();
    });
    player.addEventListener("ended", () => {
      if (autoplayIndex === index) playFrom(index + 1);
    });
  });
  return {
    players,
    start: () => { if (!active && autoplayIndex === undefined) playFrom(0); },
    stop: () => {
      stopped = true;
      for (const player of players) player.pause();
      if (players.length) requestIdleCallback(() => {
        for (const player of players) {
          player.removeAttribute("src");
          player.load();
        }
      }, {timeout: 500});
    }
  };
}

function soundList(playback, sounds, compact = false) {
  const list = element("ul", "sy-sounds");
  playback.players.forEach((player, index) => {
    const {src, label} = sounds[index];
    const name = label || fileName(src);
    const row = element("li", "sy-sound");
    if (!compact) player.preload = "metadata";
    player.controls = true;
    player.setAttribute("aria-label", name);
    row.append(player);
    if (compact) player.title = name;
    else {
      player.removeAttribute("title");
      const tip = element("span", "sy-sound-tip");
      tip.setAttribute("aria-hidden", "true");
      tip.append(element("span", "", name));
      row.append(tip);
    }
    list.append(row);
  });
  return list;
}

function eventIsOverPin(event, pin) {
  if (event.target !== canvas.app?.view && event.relatedTarget !== canvas.app?.view) return false;
  const point = canvas.canvasCoordinatesFromClient({x: event.clientX, y: event.clientY});
  return pin.bounds.contains(point.x, point.y);
}

export function isPreviewOpenFor(pin) {
  return preview?.pin === pin;
}

export function leavePreviewAnchor(pin) {
  const state = preview;
  if (!state || state.pin !== pin) return;
  clearTimeout(state.dismissTimer);
  state.dismissTimer = setTimeout(() => {
    if (preview !== state || state.inside || state.zoom?.open || state.tooltip.contains(document.activeElement)) return;
    hidePreview(pin);
  }, 210);
}

export function dismissPreviewOutside(event) {
  const state = preview;
  if (state && !state.tooltip.contains(event.target) && !state.zoom?.contains(event.target)
    && !eventIsOverPin(event, state.pin)) hidePreview(state.pin);
}

export function showPreview(pin) {
  if (viewer || !pin.worldVisible || pinIsHidden(pin.document) || !canViewPin(pin.document)) return;
  if (preview?.pin === pin) {
    clearTimeout(preview.dismissTimer);
    return;
  }
  hidePreview();
  fadingPreview?.remove();
  const data = readPin(pin.document);
  const tooltip = element("div", "sy-preview sy-visible");
  tooltip.setAttribute("role", "region");
  tooltip.setAttribute("aria-label", data.title);
  const state = {pin, tooltip};
  preview = state;
  tooltip.append(element("div", "sy-preview-title", data.title));
  const excerpt = previewText(pin.document, data.text);
  if (excerpt?.childNodes.length) {
    const text = element("div", "sy-rich-text sy-excerpt");
    text.tabIndex = 0;
    text.setAttribute("aria-label", "Preview text");
    text.append(excerpt.cloneNode(true));
    tooltip.append(text);
  }
  const slides = data.images.length ? gallery(data.images, thumbnail => {
    state.zoom = zoomImage(thumbnail, document.body, () => { state.zoom = undefined; });
  }, {compact: true}) : null;
  if (slides) tooltip.append(slides);
  if (data.sounds.length) {
    state.playback = createPlayback(data.sounds);
    tooltip.append(soundList(state.playback, data.sounds, true));
  }

  tooltip.addEventListener("pointerenter", () => {
    state.inside = true;
    clearTimeout(state.dismissTimer);
  });
  tooltip.addEventListener("pointerleave", event => {
    state.inside = false;
    if (!eventIsOverPin(event, pin)) leavePreviewAnchor(pin);
  });
  tooltip.addEventListener("focusout", () => { if (!state.inside) leavePreviewAnchor(pin); });
  tooltip.addEventListener("wheel", event => event.stopPropagation(), {passive: true});
  tooltip.addEventListener("keydown", event => {
    event.stopPropagation();
    if (event.key === "Escape") hidePreview(pin);
  });
  const center = canvas.clientCoordinatesFromCanvas({x: pin.x, y: pin.y});
  const edge = canvas.clientCoordinatesFromCanvas({x: pin.x + pin.document.iconSize / 2, y: pin.y});
  const padding = 12;
  const width = Math.min(410, innerWidth - 2 * padding, Math.max(170, innerWidth * 0.67));
  const offset = Math.max(18, edge.x - center.x + padding);
  const right = center.x + offset;
  const left = center.x - offset - width;
  const onRight = right + width <= innerWidth - padding || (left < padding && center.x < innerWidth / 2);
  const x = Math.max(padding, Math.min(onRight ? right : left, innerWidth - width - padding));
  tooltip.dataset.side = onRight ? "right" : "left";
  tooltip.style.width = `${width}px`;
  tooltip.style.left = `${x}px`;
  state.observer = new ResizeObserver(([entry]) => {
    const height = entry.borderBoxSize[0].blockSize;
    const y = Math.max(padding, Math.min(center.y - height / 2, innerHeight - height - padding));
    tooltip.style.top = `${y}px`;
    tooltip.style.transformOrigin = `${onRight ? "left" : "right"} ${center.y - y}px`;
    pin.setEyeLook(x + width / 2 - center.x, y + height / 2 - center.y);
  });
  document.body.append(tooltip);
  state.observer.observe(tooltip);
  if (data.autoPlay && data.sounds.length) {
    // Let the preview paint before starting media that may need decoding.
    state.mediaFrame = requestAnimationFrame(() => {
      state.mediaFrame = requestAnimationFrame(() => {
        state.playback.start();
      });
    });
  }
}

export function hidePreview(pin, keepPlayback = false) {
  if (!preview || (pin && preview.pin !== pin)) return;
  const {pin: anchor, tooltip, observer, mediaFrame, playback, dismissTimer, zoom} = preview;
  preview = undefined;
  observer.disconnect();
  clearTimeout(dismissTimer);
  cancelAnimationFrame(mediaFrame);
  if (zoom?.open) zoom.close();
  anchor.setEyeLook();
  if (!keepPlayback) playback?.stop();
  if (keepPlayback || reducedMotion.matches || pinIsHidden(anchor.document)) tooltip.remove();
  else {
    fadingPreview?.remove();
    fadingPreview = tooltip;
    tooltip.classList.remove("sy-visible");
    setTimeout(() => {
      tooltip.remove();
      if (fadingPreview === tooltip) fadingPreview = undefined;
    }, 125);
  }
  if (keepPlayback) return playback;
}

function bindDismiss(dialog, dismiss) {
  dialog.addEventListener("click", event => { if (event.target === dialog) dismiss(); });
  dialog.addEventListener("cancel", event => {
    if (event.target !== dialog) return;
    event.preventDefault();
    dismiss();
  });
  dialog.addEventListener("keydown", event => event.stopPropagation());
}

function zoomOrigin(thumbnail, image) {
  const rect = thumbnail.getBoundingClientRect();
  const ratio = thumbnail.naturalWidth / thumbnail.naturalHeight;
  if (!ratio || !rect.width || !image.offsetWidth) return "scale(0.85)";
  const width = Math.min(rect.width, rect.height * ratio);
  const x = rect.left + rect.width / 2 - innerWidth / 2;
  const y = rect.top + rect.height / 2 - innerHeight / 2;
  return `translate(${x}px, ${y}px) scale(${width / image.offsetWidth})`;
}

function zoomImage(thumbnail, outer, onClose) {
  if (outer.classList.contains("sy-closing") || outer.querySelector(".sy-zoom")) return;
  const dialog = element("dialog", "sy-zoom");
  const image = element("img", "sy-enlarged");
  image.alt = thumbnail.alt;
  image.decoding = "async";
  dialog.setAttribute("aria-label", image.alt);
  let animation;

  function dismiss() {
    if (dialog.classList.contains("sy-closing")) return;
    dialog.classList.add("sy-closing");
    if (reducedMotion.matches) dialog.close();
    else {
      const current = getComputedStyle(image).transform;
      animation?.cancel();
      animation = image.animate([{transform: current}, {transform: zoomOrigin(thumbnail, image)}], {
        duration: CLOSE_DURATION, easing: "cubic-bezier(.4, 0, .35, 1)", fill: "forwards"
      });
      setTimeout(() => { if (dialog.open) dialog.close(); }, CLOSE_DURATION);
    }
  }

  function enlarge(source) {
    if (!dialog.open || dialog.classList.contains("sy-closing")) return;
    image.style.setProperty("--sy-image-ratio", source.naturalWidth / source.naturalHeight);
    if (!reducedMotion.matches) {
      animation = image.animate([{transform: zoomOrigin(thumbnail, image)}, {transform: "none"}], {
        duration: 285, easing: "cubic-bezier(.2, .7, .25, 1)"
      });
    }
  }

  dialog.append(image, closeAnchor("Close image", dismiss));
  bindDismiss(dialog, dismiss);
  dialog.addEventListener("close", () => {
    animation?.cancel();
    dialog.remove();
    if (thumbnail.isConnected && !outer.classList.contains("sy-closing")) thumbnail.parentElement?.focus({preventScroll: true});
    onClose?.();
  }, {once: true});
  outer.append(dialog);
  dialog.showModal();
  image.src = thumbnail.currentSrc || thumbnail.src;
  if (thumbnail.naturalWidth) enlarge(thumbnail);
  else image.addEventListener("load", () => enlarge(image), {once: true});
  return dialog;
}

export function showViewer(pin) {
  if (viewer || !canViewPin(pin.document)) return;
  const data = readPin(pin.document);
  const playback = hidePreview(pin, true) ?? createPlayback(data.sounds);
  hidePreview();
  const dialog = element("dialog", "sy-viewer");
  dialog.setAttribute("aria-labelledby", "see-yourself-viewer-title");
  const details = element("div", "sy-details");
  const title = element("h2", "sy-viewer-title", data.title);
  title.id = "see-yourself-viewer-title";
  const sections = [];
  if (data.text) {
    const text = element("div", "sy-rich-text sy-reading");
    text.tabIndex = 0;
    text.setAttribute("aria-label", "Formatted text");
    text.append(textContent(data.text));
    sections.push(text);
  }
  if (data.images.length) sections.push(gallery(data.images, thumbnail => zoomImage(thumbnail, dialog)));
  if (data.sounds.length) sections.push(soundList(playback, data.sounds));
  details.append(title);
  for (const [index, section] of sections.entries()) {
    if (index) details.append(element("hr"));
    details.append(section);
  }
  dialog.append(details, closeAnchor("Close See Yourself", () => closeViewer()));
  document.body.append(dialog);
  viewer = {pin, dialog, playback};
  bindDismiss(dialog, () => closeViewer());
  dialog.showModal();
  if (data.autoPlay) playback.start();
}

export function closeViewer(pin, immediate = false) {
  if (!viewer || (pin && viewer.pin !== pin)) return;
  const {dialog, playback} = viewer;
  const closing = dialog.classList.contains("sy-closing");
  if (!closing) {
    dialog.classList.add("sy-closing");
    dialog.querySelector("dialog[open]")?.close();
    playback.stop();
  }
  const remove = () => {
    if (viewer?.dialog === dialog) viewer = undefined;
    if (dialog.open) dialog.close();
    dialog.remove();
  };
  if (immediate || reducedMotion.matches) remove();
  else if (!closing) setTimeout(remove, CLOSE_DURATION);
}
