// Weekly challenges (Game mode phase 4; docs/game-mode-spec.md, 6.3): one suggestion at a time on the
// Game screen, a new one each Monday, with Skip. Two are proven by a chat counted this week, using its
// stats (js/game-progress.js); the other two you mark yourself. Finishing one only adds it to the
// record: no XP, no streak, nothing lost for skipping (Lanqi's choices, 2026-11-24). Kept in the browser.
(function (global) {
  "use strict";

  const STORAGE_KEY = "chatDecoder.challenges";
  const DAY_MS = 24 * 60 * 60 * 1000;
  // A Monday, to count weeks from.
  const FIRST_MONDAY = new Date(1970, 0, 5);
  const MEANINGFUL_ENGAGEMENT = 60;
  const BALANCED_RECIPROCITY = 60;

  // `check(stats)` says whether a counted chat's stats prove it; one without a check is marked by you.
  const CHALLENGES = [
    {
      id: "meaningful",
      title: "Start one meaningful conversation",
      how: `Count a chat this week where you started a conversation and their Engagement was ${MEANINGFUL_ENGAGEMENT} or more.`,
      check: (stats) => Boolean(stats.youStarted) && stats.engagement >= MEANINGFUL_ENGAGEMENT,
    },
    {
      id: "balanced",
      title: "Have a balanced conversation",
      how: `Count a chat this week with Reciprocity ${BALANCED_RECIPROCITY} or more: you both shared the talking.`,
      check: (stats) => stats.reciprocity >= BALANCED_RECIPROCITY,
    },
    { id: "sharedInterest", title: "Discover a new shared interest", how: "Find something you both like, then tap I did this. A chat can't show this yet." },
    { id: "reflect", title: "Reflect on a recent interaction", how: "Think back on a recent chat: what went well, and what you'd try next. Then tap I did this." },
  ];

  // Monday at midnight (local time) of the week `now` is in.
  function weekStart(now) {
    const daysSinceMonday = (now.getDay() + 6) % 7;
    return new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysSinceMonday);
  }

  // Which week it is, counting from 1970. Rounded, because a week with a clock change isn't exactly 7 days.
  function weekNumber(now) {
    return Math.round((weekStart(now) - FIRST_MONDAY) / (7 * DAY_MS));
  }

  // The earliest chat counted since `since` (an ISO date) whose stats prove `challenge`: { name, entry }, or null.
  function findProof(people, challenge, since) {
    const proofs = people.flatMap((person) =>
      person.history.filter((entry) => entry.countedAt >= since && entry.stats && !entry.stats.tooShort && challenge.check(entry.stats)).map((entry) => ({ name: person.name, entry }))
    );
    proofs.sort((first, second) => (first.entry.countedAt < second.entry.countedAt ? -1 : 1));
    return proofs[0] || null;
  }

  // The challenges saved in `storage` (localStorage, or a stand-in): this week's skips, and every one done,
  // each { id, week, doneAt, by: "chat" or "you", person }. `now` is a Date, today by default.
  function createStore(storage) {
    let memory = { week: null, skips: 0, done: [] };
    function read() {
      try {
        const saved = storage && JSON.parse(storage.getItem(STORAGE_KEY));
        if (saved && typeof saved === "object") {
          memory = { week: Number.isInteger(saved.week) ? saved.week : null, skips: Number.isInteger(saved.skips) ? saved.skips : 0, done: Array.isArray(saved.done) ? saved.done : [] };
        }
      } catch {
        // Unreadable or blocked storage: keep what's in memory.
      }
      return memory;
    }
    function write(state) {
      memory = state;
      try {
        if (storage) storage.setItem(STORAGE_KEY, JSON.stringify(state));
      } catch {
        // Can't save: it lasts until the page closes.
      }
    }
    // Skips start over each Monday, so each week begins on its own challenge.
    function thisWeek(now) {
      const state = read();
      const week = weekNumber(now);
      return state.week === week ? state : { ...state, week, skips: 0 };
    }
    function current(state) {
      return CHALLENGES[(state.week + state.skips) % CHALLENGES.length];
    }

    return {
      // The challenge you're on and how it went: { challenge, done }, `done` being its record or null.
      // A chat counted this week that proves it marks it done. `people` is everyone in My people.
      status(people, now = new Date()) {
        const state = thisWeek(now);
        const challenge = current(state);
        let done = state.done.find((entry) => entry.week === state.week && entry.id === challenge.id) || null;
        if (!done && challenge.check) {
          const proof = findProof(people, challenge, weekStart(now).toISOString());
          if (proof) {
            done = { id: challenge.id, week: state.week, doneAt: proof.entry.countedAt, by: "chat", person: proof.name };
            write({ ...state, done: [...state.done, done] });
          }
        }
        return { challenge, done };
      },
      // Moves on to the next challenge this week (or another one, after finishing).
      skip(now = new Date()) {
        const state = thisWeek(now);
        write({ ...state, skips: state.skips + 1 });
      },
      // "I did this", for a challenge no chat can show.
      markDone(now = new Date()) {
        const state = thisWeek(now);
        const challenge = current(state);
        if (challenge.check) return { error: "A counted chat shows this one." };
        if (state.done.some((entry) => entry.week === state.week && entry.id === challenge.id)) return { error: "Already done this week." };
        write({ ...state, done: [...state.done, { id: challenge.id, week: state.week, doneAt: now.toISOString(), by: "you", person: null }] });
        return {};
      },
      // Every challenge done, newest first, with its title.
      record() {
        return [...read().done].reverse().map((entry) => ({ ...entry, title: (CHALLENGES.find((challenge) => challenge.id === entry.id) || { title: entry.id }).title }));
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

  global.ChatGameChallenges = { CHALLENGES, weekStart, createStore, defaultStore };
})(window);
