export const MODULE_ID = "see-yourself";
export const EYE_ICON = "icons/svg/eye.svg";
export const DEFAULT_REVEAL_SOUND = `modules/${MODULE_ID}/assets/reveal-drone.mp3`;
const pageContent = new WeakMap();
const pendingFolders = new Map();

export function isPin(note) {
  return note?.getFlag(MODULE_ID, "pin") === true;
}

export function pinIsHidden(note) {
  return note.getFlag(MODULE_ID, "hidden") === true;
}

export function canViewPin(note, user = game.user) {
  return user.isGM || !pinIsHidden(note) && hasPinPermission(note, user);
}

export function hasPinPermission(note, user = game.user) {
  if (user.isGM) return true;
  return !!note.page && !!note.entry?.testUserPermission(user, "OBSERVER")
    && note.page.testUserPermission(user, "OBSERVER");
}

export function readReveal(note) {
  return revealSettings(note?.getFlag(MODULE_ID, "reveal") ?? note?.page?.getFlag(MODULE_ID, "reveal"));
}

function revealSettings(saved) {
  return {
    enabled: saved?.enabled === true,
    onShow: saved?.onShow === true,
    textEnabled: saved?.textEnabled ?? Boolean(saved?.text),
    text: saved?.text ?? "",
    sound: saved?.sound ?? DEFAULT_REVEAL_SOUND,
    ripple: saved?.ripple !== false,
    distance: Number.isFinite(saved?.distance) ? Math.max(0, saved.distance) : 6,
    pinAnimation: saved?.pinAnimation !== false,
    vignette: saved?.vignette === true,
    pan: saved?.pan === true,
    zoom: saved?.zoom === true
  };
}

export function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

export function fileName(path) {
  const name = path.split(/[?#]/, 1)[0].split("/").at(-1) || path;
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

export function mediaPath(path) {
  if (!path) return "";
  try {
    return ["https:", "http:"].includes(new URL(path, document.baseURI).protocol) ? path : "";
  } catch {
    return "";
  }
}

function readPage(page) {
  if (!page) return {text: "", images: [], sounds: []};
  const html = page.text?.content ?? "";
  const cached = pageContent.get(page);
  if (cached?.html === html) return cached.data;
  const fragment = element("template");
  fragment.innerHTML = foundry.utils.cleanHTML(html);
  const content = fragment.content;
  const text = content.querySelector(".see-yourself-journal-text");
  const gallery = content.querySelector(".see-yourself-journal-images");
  const playlist = content.querySelector(".see-yourself-journal-sounds");
  const images = [...(gallery?.querySelectorAll("img[src]") ?? [])].map(image => ({
    src: mediaPath(image.getAttribute("src")), label: image.alt
  })).filter(image => image.src);
  const sounds = [...(playlist?.querySelectorAll("figure") ?? [])].map(track => ({
    src: mediaPath(track.querySelector("audio")?.getAttribute("src")),
    label: track.querySelector("figcaption")?.textContent ?? ""
  })).filter(sound => sound.src);
  gallery?.remove();
  playlist?.remove();
  const richText = text?.innerHTML ?? fragment.innerHTML;
  const hasText = !!(text ?? content).textContent.trim() || !!(text ?? content).querySelector("img, hr, table");
  const data = {text: hasText ? richText : "", images, sounds};
  pageContent.set(page, {html, data});
  return data;
}

export function readPin(note, {configuration = false} = {}) {
  const journal = note?.entry;
  const page = note?.page;
  const data = {
    ...readPage(page),
    title: journal?.name ?? (note?.text || "See Yourself"),
    autoPlay: page?.getFlag(MODULE_ID, "autoPlay") === true
  };
  if (configuration) {
    data.restricted = !!journal && (journal.ownership.default ?? 0) < CONST.DOCUMENT_OWNERSHIP_LEVELS.OBSERVER;
    data.userIds = game.users.filter(user => !user.isGM && journal?.testUserPermission(user, "OBSERVER"))
      .map(user => user.id);
  }
  return data;
}

function makePage(data, reveal) {
  const content = element("div");
  const text = element("div", "see-yourself-journal-text");
  text.innerHTML = foundry.utils.cleanHTML(data.text);
  content.append(text);

  if (data.images.length) {
    const images = element("div", "see-yourself-journal-images");
    images.append(element("h2", "", "Images"));
    for (const {src, label} of data.images) {
      const figure = element("figure");
      const image = element("img");
      image.setAttribute("src", src);
      image.alt = label;
      figure.append(image);
      if (label) figure.append(element("figcaption", "", label));
      images.append(figure);
    }
    content.append(images);
  }

  if (data.sounds.length) {
    const sounds = element("div", "see-yourself-journal-sounds");
    sounds.append(element("h2", "", "Sounds"));
    for (const {src, label} of data.sounds) {
      const track = element("figure");
      const audio = element("audio");
      audio.setAttribute("src", src);
      audio.controls = true;
      track.append(element("figcaption", "", label), audio);
      sounds.append(track);
    }
    content.append(sounds);
  }

  return {
    name: data.title,
    type: "text",
    title: {show: false},
    text: {content: content.innerHTML, format: CONST.JOURNAL_ENTRY_PAGE_FORMATS.HTML},
    flags: {[MODULE_ID]: {pin: true, autoPlay: data.autoPlay, reveal}}
  };
}

function ensureFolder(key, matches, data) {
  const existing = game.folders.find(folder => folder.type === "JournalEntry" && matches(folder));
  if (existing) return existing;
  if (!pendingFolders.has(key)) {
    const request = foundry.documents.Folder.implementation.create({type: "JournalEntry", ...data})
      .finally(() => pendingFolders.delete(key));
    pendingFolders.set(key, request);
  }
  return pendingFolders.get(key);
}

async function journalFolder(scene) {
  const root = await ensureFolder("root", folder => folder.getFlag(MODULE_ID, "journalRoot"), {
    name: "See Yourself", flags: {[MODULE_ID]: {journalRoot: true}}
  });
  if (!scene) return root;
  return ensureFolder(scene.id, folder => folder.folder?.id === root.id && folder.getFlag(MODULE_ID, "sceneId") === scene.id, {
    name: scene.name, folder: root.id, flags: {[MODULE_ID]: {sceneId: scene.id}}
  });
}

async function journalLocation(entry, sourceScene) {
  const savedOrigin = entry?.getFlag(MODULE_ID, "originSceneId");
  const origin = savedOrigin ? game.scenes.get(savedOrigin) : sourceScene;
  const folder = savedOrigin && !origin && entry.folder ? entry.folder : await journalFolder(origin);
  const changes = {};
  if (entry?.folder?.id !== folder.id) changes.folder = folder.id;
  if (!savedOrigin && origin) changes[`flags.${MODULE_ID}.originSceneId`] = origin.id;
  return changes;
}

function isSavedPage(page) {
  // Older saved pages can have the retired autoSlide flag without a pin marker.
  return page.type === "text" && (page.getFlag(MODULE_ID, "pin") === true
    || page.getFlag(MODULE_ID, "autoSlide") !== undefined || page.getFlag(MODULE_ID, "autoPlay") !== undefined
    || (page.text?.content ?? "").includes('class="see-yourself-journal-text"'));
}

export function getSavedPinPage(document) {
  if (!document || document.inCompendium) return null;
  if (document.documentName === "JournalEntryPage") return isSavedPage(document) ? document : null;
  return document.pages.find(isSavedPage);
}

function legacySources() {
  const placements = new Map();
  for (const scene of game.scenes) for (const note of scene.notes) {
    if (!isPin(note)) continue;
    const page = note.page;
    if (!page) continue;
    const previous = placements.get(page.uuid);
    if (!previous || (note._stats?.createdTime ?? 0) < (previous._stats?.createdTime ?? 0)) placements.set(page.uuid, note);
  }
  return placements;
}

function libraryPageUpdate(page, source) {
  const flags = {};
  if (page.getFlag(MODULE_ID, "pin") !== true) flags.pin = true;
  if (source && page.getFlag(MODULE_ID, "reveal") === undefined) flags.reveal = readReveal(source);
  return Object.keys(flags).length ? {_id: page.id, flags: {[MODULE_ID]: flags}} : null;
}

export async function organizeSavedPins() {
  if (!game.user.isGM) return;
  const placements = legacySources();
  for (const entry of game.journal) {
    const pages = entry.pages.filter(page => isSavedPage(page) || placements.has(page.uuid));
    if (!pages.length) continue;
    const source = pages.map(page => placements.get(page.uuid)).filter(Boolean)
      .sort((a, b) => (a._stats?.createdTime ?? 0) - (b._stats?.createdTime ?? 0))[0];
    const changes = await journalLocation(entry, source?.parent);
    const updates = pages.map(page => libraryPageUpdate(page, placements.get(page.uuid))).filter(Boolean);
    if (updates.length) changes.pages = updates;
    if (Object.keys(changes).length) await entry.update(changes);
  }
}

async function archivePage(page, source, scene) {
  const entry = page.parent;
  const changes = await journalLocation(entry, source?.parent ?? scene);
  const update = libraryPageUpdate(page, source);
  if (update) changes.pages = [update];
  if (Object.keys(changes).length) await entry.update(changes);
}

export async function removePin(note) {
  if (note.page) await archivePage(note.page, note, note.parent);
  await note.delete();
}

async function createPlacement(scene, point, page, reveal) {
  const [note] = await scene.createEmbeddedDocuments("Note", [{
    ...point, entryId: page.parent.id, pageId: page.id, text: "",
    global: true, iconSize: 42, texture: {src: EYE_ICON}, flags: {[MODULE_ID]: {pin: true, reveal}}
  }]);
  if (!note) throw new Error("The See Yourself pin could not be placed.");
  return note;
}

export async function placeSavedPin(scene, point, page) {
  if (!game.user.isGM) return;
  const saved = page.getFlag(MODULE_ID, "reveal");
  const source = saved === undefined ? legacySources().get(page.uuid) : null;
  if (!page.parent.getFlag(MODULE_ID, "originSceneId") || page.getFlag(MODULE_ID, "pin") !== true || source) {
    await archivePage(page, source, scene);
  }
  return createPlacement(scene, point, page, saved === undefined && source ? readReveal(source) : revealSettings(saved));
}

export async function savePin({scene, point, note}, data) {
  if (!game.user.isGM) throw new Error("Only a GM can configure a See Yourself pin.");
  if (note && scene.notes.get(note.id) !== note) throw new Error("This pin has been deleted.");
  const {NONE, OBSERVER} = CONST.DOCUMENT_OWNERSHIP_LEVELS;
  const ownership = {default: data.restricted ? NONE : OBSERVER};
  if (data.restricted) for (const id of data.userIds) ownership[id] = OBSERVER;
  const reveal = data.reveal ?? readReveal(note);
  const pageData = makePage(data, reveal);
  const journal = note?.entry;

  if (journal) {
    const page = note.page;
    const pageId = page?.id ?? foundry.utils.randomID();
    await journal.update({
      name: data.title,
      ownership: foundry.data.operators.ForcedReplacement.create(ownership),
      pages: [{_id: pageId, ...pageData}],
      ...await journalLocation(journal, scene)
    });
    const changes = {};
    if (!page) changes.pageId = pageId;
    if (data.reveal) changes[`flags.${MODULE_ID}.reveal`] = data.reveal;
    if (Object.keys(changes).length) await note.update(changes);
    return journal;
  }

  const folder = await journalFolder(scene);
  const entry = await foundry.documents.JournalEntry.implementation.create({
    name: data.title, pages: [pageData], ownership, folder: folder.id,
    flags: {[MODULE_ID]: {originSceneId: scene.id}}
  });
  try {
    const link = {entryId: entry.id, pageId: entry.pages.contents[0].id, text: ""};
    if (note) {
      if (data.reveal) link[`flags.${MODULE_ID}.reveal`] = data.reveal;
      await note.update(link);
    }
    else await createPlacement(scene, point, entry.pages.contents[0], reveal);
  } catch (error) {
    await entry.delete().catch(() => {});
    throw error;
  }
  return entry;
}
