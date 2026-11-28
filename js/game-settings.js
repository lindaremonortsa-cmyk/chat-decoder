// Game mode and its settings. With game mode off (the default), the app is the plain chat analyzer;
// turned on, it adds My people, goals, missions, achievements and weekly challenges. Kept in the
// browser (localStorage).
(function (global) {
  "use strict";

  const STORAGE_KEY = "chatDecoder.gameSettings";
  // Each setting's allowed values; the first is the default, except where `default` says otherwise.
  const OPTIONS = {
    enabled: { values: [false, true], label: "🎮 Game mode" },
    missions: { values: [true, false], label: "Weekly missions" },
    achievements: { values: [true, false], label: "Achievements" },
    challenges: { values: [true, false], label: "Weekly challenges" },
    missionsPerChat: { values: [1, 2, 3], default: 2, label: "Missions per chat" },
    missionDays: { values: [3, 7, 14], default: 7, label: "Days to finish them" },
    crushIcon: { values: ["❤️", "💖", "🌸", "🔥"], label: "Crush icon" },
    friendIcon: { values: ["⭐", "🌟", "🍀", "😊"], label: "Friend icon" },
  };

  function defaults() {
    const settings = {};
    Object.entries(OPTIONS).forEach(([key, option]) => (settings[key] = "default" in option ? option.default : option.values[0]));
    return settings;
  }

  // Saved values that aren't allowed (an old or hand-edited save) fall back to the default.
  function cleanUp(saved) {
    const settings = defaults();
    if (saved && typeof saved === "object") {
      Object.keys(OPTIONS).forEach((key) => {
        if (OPTIONS[key].values.includes(saved[key])) settings[key] = saved[key];
      });
    }
    return settings;
  }

  // Settings saved in `storage` (localStorage, or a stand-in); with null storage they last until the page closes.
  function createStore(storage) {
    let memory = defaults();
    return {
      get() {
        try {
          if (storage) memory = cleanUp(JSON.parse(storage.getItem(STORAGE_KEY)));
        } catch {
          // Unreadable or blocked storage: keep what's in memory.
        }
        return { ...memory };
      },
      // Changes some settings; returns all of them. Values that aren't allowed are ignored.
      update(changes) {
        memory = cleanUp({ ...this.get(), ...changes });
        try {
          if (storage) storage.setItem(STORAGE_KEY, JSON.stringify(memory));
        } catch {
          // Can't save: the change still applies until the page closes.
        }
        return { ...memory };
      },
    };
  }

  let browserStore = null;
  function defaultStore() {
    if (!browserStore) {
      let storage = null;
      try {
        storage = global.localStorage;
      } catch {
        // Some private windows block storage.
      }
      browserStore = createStore(storage);
    }
    return browserStore;
  }

  function createElement(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  // The settings form (everything except the game mode switch). Calls onChange after each change.
  function renderSettingsForm(container, store, onChange) {
    container.replaceChildren();
    const settings = store.get();
    const form = createElement("div", "game-settings-form");
    ["missions", "achievements", "challenges"].forEach((key) => {
      const label = createElement("label", "game-setting checkbox-setting");
      const box = createElement("input");
      box.type = "checkbox";
      box.checked = settings[key];
      box.dataset.setting = key;
      box.addEventListener("change", () => onChange(store.update({ [key]: box.checked })));
      label.append(box, ` ${OPTIONS[key].label}`);
      form.append(label);
    });
    ["missionsPerChat", "missionDays", "crushIcon", "friendIcon"].forEach((key) => {
      const label = createElement("label", "game-setting", OPTIONS[key].label);
      const select = createElement("select");
      select.dataset.setting = key;
      OPTIONS[key].values.forEach((value) => {
        const option = createElement("option", "", String(value));
        option.value = String(value);
        select.append(option);
      });
      select.value = String(settings[key]);
      select.addEventListener("change", () => {
        const value = typeof OPTIONS[key].values[0] === "number" ? Number(select.value) : select.value;
        onChange(store.update({ [key]: value }));
      });
      label.append(select);
      form.append(label);
    });
    container.append(form);
  }

  global.ChatGameSettings = { OPTIONS, defaults, createStore, defaultStore, renderSettingsForm };
})(window);
