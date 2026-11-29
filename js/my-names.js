// The names you've picked as yourself in "Which one is you?", kept in this browser (localStorage), so a
// new chat picks you on its own (see pickMyName in js/parser.js). Several names are kept because you can
// show up differently in different apps (your name in WhatsApp, "Me" when sharing the screen, "我" in
// WeChat). Only names are saved, never messages.
(function (global) {
  "use strict";

  const STORAGE_KEY = "chat-decoder-my-names";
  const MAX_REMEMBERED_NAMES = 5;

  function cleanUp(saved) {
    if (!Array.isArray(saved)) return [];
    return saved.filter((name) => typeof name === "string" && name.trim()).slice(0, MAX_REMEMBERED_NAMES);
  }

  // Names saved in `storage` (localStorage, or a stand-in); with null storage they last until the page closes.
  function createStore(storage) {
    let memory = [];
    return {
      // Newest first.
      names() {
        try {
          if (storage) memory = cleanUp(JSON.parse(storage.getItem(STORAGE_KEY)));
        } catch {
          // Unreadable or blocked storage: keep what's in memory.
        }
        return [...memory];
      },
      // Puts `name` first (moving it if it was already there) and keeps the newest MAX_REMEMBERED_NAMES.
      remember(name) {
        if (typeof name !== "string" || !name.trim()) return this.names();
        memory = cleanUp([name, ...this.names().filter((saved) => saved !== name)]);
        try {
          if (storage) storage.setItem(STORAGE_KEY, JSON.stringify(memory));
        } catch {
          // Can't save: it's still remembered until the page closes.
        }
        return [...memory];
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

  global.MyNames = { createStore, defaultStore };
})(window);
