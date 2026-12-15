import {element, mediaPath, readPin, readReveal, savePin} from "./journal.mjs";

const {ApplicationV2} = foundry.applications.api;
let activeConfig;

const FILE_TYPES = {
  images: {picker: "image", path: "Image path or URL", label: "Caption or alt text"},
  sounds: {picker: "audio", path: "Sound path or URL", label: "Track name"}
};

function bindFilePicker(button, input, type) {
  button.addEventListener("click", () => {
    new foundry.applications.apps.FilePicker.implementation({
      type,
      current: input.value,
      callback: selected => {
        input.value = selected;
        input.dispatchEvent(new Event("input", {bubbles: true}));
      }
    }).render({force: true});
  });
}

function assetRow(kind, asset, config) {
  const type = FILE_TYPES[kind];
  const row = element("div", `sy-asset-row${kind === "sounds" ? " sy-sound-row" : ""}`);
  row.innerHTML = `
    <input type="text" data-path placeholder="${type.path}" aria-label="${type.path}">
    <button type="button" class="sy-file" title="Browse files" aria-label="Browse files">
      <i class="fa-solid fa-folder-open" aria-hidden="true"></i>
    </button>
    ${kind === "sounds" ? '<span data-sound-preview></span>' : ""}
    <input type="text" data-label placeholder="${type.label}" aria-label="${type.label}">
    <button type="button" class="sy-remove" title="Remove" aria-label="Remove">
      <i class="fa-solid fa-xmark" aria-hidden="true"></i>
    </button>`;
  const path = row.querySelector("[data-path]");
  path.value = asset?.src ?? "";
  row.querySelector("[data-label]").value = asset?.label ?? "";
  bindFilePicker(row.querySelector(".sy-file"), path, type.picker);
  const preview = kind === "sounds" ? config.soundPreviewButton(path, "Preview sound") : null;
  if (preview) row.querySelector("[data-sound-preview]").replaceWith(preview);
  row.querySelector(".sy-remove").addEventListener("click", () => {
    if (preview) config.stopSoundPreview(preview);
    const section = row.closest("fieldset");
    (row.nextElementSibling?.querySelector("input") ?? section.querySelector("[data-add]")).focus();
    row.remove();
  });
  return row;
}

function readAssets(form, kind) {
  return Array.from(form.querySelector(`[data-assets='${kind}']`).children).flatMap(row => {
    const src = readMediaInput(row.querySelector("[data-path]"));
    return src ? [{src, label: row.querySelector("[data-label]").value.trim()}] : [];
  });
}

function readMediaInput(input) {
  const path = input.value.trim();
  const src = mediaPath(path);
  if (path && !src) {
    input.focus();
    throw new Error("Enter a Foundry file path or an HTTP(S) URL.");
  }
  return src;
}

class PinConfig extends ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: "see-yourself-config",
    classes: ["sy-config"],
    window: {title: "Configure See Yourself", icon: "fa-solid fa-eye", contentTag: "form", resizable: true},
    position: {width: 640, height: 740},
    form: {
      handler: async function (_event, form) {
        await this.save(form);
      }
    }
  };

  #target;
  #saving = false;
  #soundPreview;

  constructor(target) {
    super();
    this.#target = target;
  }

  async _renderHTML() {
    const data = readPin(this.#target.note, {configuration: true});
    const reveal = readReveal(this.#target.note);
    const fragment = element("template");
    fragment.innerHTML = `
      <div class="sy-config-fields">
        <label class="sy-field">Title<input type="text" name="title" placeholder="See Yourself"></label>
        <fieldset class="sy-text-field">
          <legend>Formatted text</legend>
          <div data-editor></div>
        </fieldset>
        <fieldset>
          <legend>Images</legend>
          <div class="sy-assets" data-assets="images"></div>
          <button type="button" data-add="images"><i class="fa-solid fa-plus" aria-hidden="true"></i> Add image</button>
        </fieldset>
        <fieldset>
          <legend>Sounds</legend>
          <div class="sy-assets" data-assets="sounds"></div>
          <button type="button" data-add="sounds"><i class="fa-solid fa-plus" aria-hidden="true"></i> Add sound</button>
          <label class="sy-check"><input type="checkbox" name="autoPlay"> Play sounds in the hover preview</label>
        </fieldset>
        <fieldset>
          <legend>Reveal</legend>
          <label class="sy-check"><input type="checkbox" name="revealEnabled"> Reveal animation</label>
          <fieldset class="sy-reveal-options" data-reveal-options aria-label="Reveal animation options">
            <label class="sy-check"><input type="checkbox" name="revealOnShow"> Play Reveal animation on Show</label>
            <label class="sy-check"><input type="checkbox" name="revealTextEnabled"> Show reveal text</label>
            <label class="sy-field">Reveal text <textarea name="revealText" rows="2"></textarea></label>
            <div class="sy-field">
              <label for="sy-reveal-sound">Reveal sound</label>
              <div class="sy-reveal-file">
                <input type="text" name="revealSound" id="sy-reveal-sound" placeholder="Sound path or URL">
                <button type="button" data-reveal-picker title="Browse reveal sounds" aria-label="Browse reveal sounds">
                  <i class="fa-solid fa-folder-open" aria-hidden="true"></i>
                </button>
                <span data-reveal-preview></span>
              </div>
            </div>
            <label class="sy-check"><input type="checkbox" name="revealRipple"> Reveal ripple animation</label>
            <label class="sy-field">Reveal distance<input type="number" name="revealDistance" min="0" step="any" required></label>
            <label class="sy-check"><input type="checkbox" name="revealPin"> Reveal pin animation</label>
            <label class="sy-check"><input type="checkbox" name="revealPan"> Pan to pin</label>
            <label class="sy-check"><input type="checkbox" name="revealZoom"> Zoom</label>
            <label class="sy-check"><input type="checkbox" name="revealVignette"> Vignette</label>
          </fieldset>
        </fieldset>
        <fieldset>
          <legend>Permission</legend>
          <label class="sy-field">Who can see it?
            <select name="access">
              <option value="everyone">Everyone</option>
              <option value="restricted">Selected users</option>
            </select>
          </label>
          <div class="sy-users" data-users></div>
        </fieldset>
      </div>
      <footer class="sy-config-actions">
        <button type="button" data-cancel>Cancel</button>
        <button type="submit">Save</button>
      </footer>`;
    const fields = fragment.content;
    fields.querySelector("[name='title']").value = data.title;
    const editor = foundry.applications.elements.HTMLProseMirrorElement.create({
      name: "text", value: data.text, height: 175
    });
    editor.setAttribute("aria-label", "Formatted text");
    fields.querySelector("[data-editor]").replaceWith(editor);
    fields.querySelector("[name='autoPlay']").checked = data.autoPlay;

    for (const kind of Object.keys(FILE_TYPES)) {
      const list = fields.querySelector(`[data-assets='${kind}']`);
      list.append(...data[kind].map(asset => assetRow(kind, asset, this)));
      fields.querySelector(`[data-add='${kind}']`).addEventListener("click", () => {
        const row = assetRow(kind, undefined, this);
        list.append(row);
        row.querySelector("input").focus();
      });
    }

    const revealOptions = fields.querySelector("[data-reveal-options]");
    const revealEnabled = fields.querySelector("[name='revealEnabled']");
    const revealSound = fields.querySelector("[name='revealSound']");
    revealEnabled.checked = reveal.enabled;
    fields.querySelector("[name='revealOnShow']").checked = reveal.onShow;
    const revealText = fields.querySelector("[name='revealText']");
    const revealTextEnabled = fields.querySelector("[name='revealTextEnabled']");
    revealText.value = reveal.text;
    revealTextEnabled.checked = reveal.textEnabled;
    revealText.disabled = !revealTextEnabled.checked;
    revealTextEnabled.addEventListener("change", () => { revealText.disabled = !revealTextEnabled.checked; });
    revealSound.value = reveal.sound;
    fields.querySelector("[name='revealRipple']").checked = reveal.ripple;
    fields.querySelector("[name='revealDistance']").value = reveal.distance;
    fields.querySelector("[name='revealPin']").checked = reveal.pinAnimation;
    fields.querySelector("[name='revealPan']").checked = reveal.pan;
    fields.querySelector("[name='revealZoom']").checked = reveal.zoom;
    fields.querySelector("[name='revealVignette']").checked = reveal.vignette;
    bindFilePicker(fields.querySelector("[data-reveal-picker]"), revealSound, "audio");
    const revealPreview = this.soundPreviewButton(revealSound, "Preview reveal sound");
    fields.querySelector("[data-reveal-preview]").replaceWith(revealPreview);
    const showRevealOptions = () => {
      revealOptions.hidden = revealOptions.disabled = !revealEnabled.checked;
      if (!revealEnabled.checked) this.stopSoundPreview(revealPreview);
    };
    showRevealOptions();
    revealEnabled.addEventListener("change", showRevealOptions);

    const access = fields.querySelector("[name='access']");
    const users = fields.querySelector("[data-users]");
    access.value = data.restricted ? "restricted" : "everyone";
    users.hidden = !data.restricted;
    for (const user of game.users.filter(user => !user.isGM)) {
      const label = element("label", "sy-check", user.name);
      const input = element("input");
      input.type = "checkbox";
      input.value = user.id;
      input.checked = data.restricted && data.userIds.includes(user.id);
      label.prepend(input);
      users.append(label);
    }
    if (!users.childElementCount) users.append(element("span", "", "No player users"));
    access.addEventListener("change", () => { users.hidden = access.value !== "restricted"; });
    fields.querySelector("[data-cancel]").addEventListener("click", () => this.close());
    return fields;
  }

  _replaceHTML(result, content) {
    this.stopSoundPreview();
    content.replaceChildren(result);
  }

  soundPreviewButton(input, label) {
    const button = element("button", "sy-sound-preview");
    button.type = "button";
    const icon = element("i", "fa-solid fa-play");
    icon.setAttribute("aria-hidden", "true");
    button.append(icon);
    const setPlaying = playing => {
      button.title = playing ? "Stop sound preview" : label;
      button.setAttribute("aria-label", button.title);
      icon.classList.toggle("fa-play", !playing);
      icon.classList.toggle("fa-stop", playing);
    };
    setPlaying(false);
    const sync = () => { button.disabled = !input.value.trim(); };
    sync();
    input.addEventListener("input", () => {
      this.stopSoundPreview(button);
      sync();
    });
    button.addEventListener("click", async () => {
      const playing = this.#soundPreview?.button === button;
      this.stopSoundPreview();
      if (playing) return;
      try {
        const src = readMediaInput(input);
        if (!src) return;
        const audio = new Audio(src);
        audio.volume = game.settings.get("core", "globalInterfaceVolume");
        this.#soundPreview = {audio, button, setPlaying};
        audio.addEventListener("ended", () => this.stopSoundPreview(button), {once: true});
        setPlaying(true);
        await audio.play();
      } catch (error) {
        if (error.name === "AbortError") return;
        this.stopSoundPreview(button);
        ui.notifications.warn(error.message);
      }
    });
    return button;
  }

  stopSoundPreview(button) {
    const preview = this.#soundPreview;
    if (!preview || (button && preview.button !== button)) return;
    this.#soundPreview = undefined;
    preview.setPlaying(false);
    preview.audio.pause();
    preview.audio.removeAttribute("src");
    preview.audio.load();
  }

  async save(form) {
    if (this.#saving) return;
    const button = form.querySelector("[type='submit']");
    const restricted = form.elements.access.value === "restricted";
    const {
      revealEnabled, revealOnShow, revealTextEnabled, revealText, revealSound, revealRipple, revealDistance, revealPin,
      revealPan, revealZoom, revealVignette
    } = form.elements;
    const data = {
      title: form.elements.title.value.trim() || "See Yourself",
      text: form.querySelector("prose-mirror").value,
      images: readAssets(form, "images"),
      sounds: readAssets(form, "sounds"),
      autoPlay: form.elements.autoPlay.checked,
      reveal: {
        enabled: revealEnabled.checked,
        onShow: revealOnShow.checked,
        textEnabled: revealTextEnabled.checked,
        text: revealText.value.trim(),
        sound: revealEnabled.checked ? readMediaInput(revealSound) : revealSound.value.trim(),
        ripple: revealRipple.checked,
        distance: Number.isFinite(revealDistance.valueAsNumber) ? revealDistance.valueAsNumber : 6,
        pinAnimation: revealPin.checked,
        pan: revealPan.checked,
        zoom: revealZoom.checked,
        vignette: revealVignette.checked
      },
      restricted,
      userIds: Array.from(form.querySelectorAll("[data-users] input:checked"), input => input.value)
    };
    this.#saving = button.disabled = true;
    try {
      await savePin(this.#target, data);
      await this.close({submitted: true});
    } finally {
      this.#saving = button.disabled = false;
    }
  }

  _onClose(options) {
    this.stopSoundPreview();
    if (activeConfig === this) activeConfig = null;
    super._onClose(options);
  }
}

export function openConfig(target) {
  if (activeConfig) return activeConfig.bringToFront();
  activeConfig = new PinConfig(target);
  activeConfig.render({force: true}).catch(error => {
    activeConfig = null;
    Hooks.onError(`${PinConfig.name}#render`, error, {log: "error", notify: "error"});
  });
}
