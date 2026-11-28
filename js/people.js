// "My people": the people you're following, like characters in a dating game. Each has an
// affection level (how much they like you, from their latest counted chat) shown as hearts,
// a relationship stage, every chat you've counted, and an optional goal (a quest, like
// "Ask Jordan out") with a 0-100 progress bar that each counted chat moves up or down.
// Kept in the browser (localStorage).
(function (global) {
  "use strict";

  // The key is from when this held only quests; kept so quests saved then still load.
  const STORAGE_KEY = "chatDecoder.quests";
  const KIND_CHOICES_KEY = "chatDecoder.chatKinds";
  const START_PROGRESS = 50;
  const COMPLETE_PROGRESS = 100;
  // One chat can move a quest at most this much, so a single great (or awful) chat can't decide it.
  const MAX_CHANGE_PER_CHAT = 15;
  // First chat: every 5 points of liking above or below 50 is 1 point of progress.
  const STARTING_LIKING_DIVISOR = 5;
  // Later chats: every 2 points the liking changed since last time is 1 point of progress, up to 10.
  const LIKING_CHANGE_DIVISOR = 2;
  const MAX_LIKING_POINTS = 10;
  // Points for the signs in one chat. Each counts once per chat, however often it happens.
  const SIGNAL_POINTS = [
    { key: "plans", points: 6, text: "Suggested plans" },
    { key: "affection", points: 4, text: "Said something sweet", friendText: "Said something kind" },
    { key: "theyStartedMore", points: 3, text: "Started more conversations than you" },
    { key: "leftOnRead", points: -4, text: "Left a question of yours on read" },
    { key: "noncommittal", points: -4, text: "Gave a \"maybe\" answer" },
    { key: "dryReplies", points: -2, text: "Sent dry replies" },
  ];
  // A person is a crush or a friend. The score works the same way; only the words and icons differ.
  // Their stage comes from the relationship level (js/game-progress.js), not from the score.
  // `goalSuggestions` are offered when starting a New Game on the Game screen.
  const KINDS = {
    crush: {
      label: "Crush",
      emoji: "💘",
      addLabel: "Add as crush 💘",
      full: "❤️",
      empty: "🤍",
      goalExample: (name) => `Ask ${name} out`,
      goalSuggestions: (name) => [
        `Become closer to ${name}`,
        `Develop a romantic relationship with ${name}`,
        `Ask ${name} out`,
        `Have better conversations with ${name}`,
        "Start conversations more confidently",
      ],
      startingPoint: (name, liking) => `Starting point: ${name} likes you ${liking}/100`,
      likingChange: (up) => `Likes you ${up ? "more" : "less"} than last time`,
    },
    friend: {
      label: "Friend",
      emoji: "🤝",
      addLabel: "Add as friend 🤝",
      full: "⭐",
      empty: "☆",
      goalExample: (name) => `Hang out with ${name} this weekend`,
      // "Get to know" is for a new acquaintance, "Keep … going" for an old friend (Lanqi's design, 4.2).
      goalSuggestions: (name) => [
        `Become better friends with ${name}`,
        `Get to know ${name}`,
        `Keep the friendship with ${name} going`,
        `Hang out with ${name} this weekend`,
        "Start conversations more confidently",
      ],
      startingPoint: (name, liking) => `Starting point: ${name} is ${liking}/100 close to you`,
      likingChange: (up) => `${up ? "Closer" : "Less close"} than last time`,
    },
  };
  const DEFAULT_KIND = "crush";
  // A game's difficulty (New Game, Lanqi's choice 2026-11-23) changes how far each counted chat moves
  // the goal, never the "likes you" score. Gains and setbacks are scaled apart, so Casual is kinder both
  // ways and Challenging harder both ways.
  const DIFFICULTIES = {
    casual: { label: "Casual", emoji: "🌸", about: "Gains ×1.5, setbacks ×0.5", gains: 1.5, setbacks: 0.5 },
    normal: { label: "Normal", emoji: "⚖️", about: "Each chat moves your goal as usual", gains: 1, setbacks: 1 },
    challenging: { label: "Challenging", emoji: "🔥", about: "Gains ×0.5, setbacks ×1.5", gains: 0.5, setbacks: 1.5 },
  };
  const DEFAULT_DIFFICULTY = "normal";
  // How long a game lasts (New Game, 2026-11-23). When time's up the goal stops moving; chats still count.
  // `noun` finishes "Your … with Sam ended". A month is 30 days.
  const DURATIONS = {
    none: { label: "No end", days: null },
    week: { label: "One week", days: 7, noun: "week" },
    month: { label: "One month", days: 30, noun: "month" },
  };
  const DEFAULT_DURATION = "none";
  const DAY_MS = 24 * 60 * 60 * 1000;
  const MAX_NAME_LENGTH = 40;
  const MAX_GOAL_LENGTH = 80;
  const ICON_COUNT = 5;
  const POINTS_PER_ICON = 20;

  function clamp(value, low, high) {
    return Math.min(high, Math.max(low, value));
  }

  function kindOf(kind) {
    return KINDS[kind] || KINDS[DEFAULT_KIND];
  }

  // 47 becomes "❤️❤️🤍🤍🤍" for a crush or "⭐⭐☆☆☆" for a friend: one full icon per 20 points.
  // `fullIcon` is the icon chosen in Game settings, if any.
  function heartsFor(affection, kind = DEFAULT_KIND, fullIcon = kindOf(kind).full) {
    const { empty } = kindOf(kind);
    const full = fullIcon;
    const fullCount = clamp(Math.floor(affection / POINTS_PER_ICON), 0, ICON_COUNT);
    return full.repeat(fullCount) + empty.repeat(ICON_COUNT - fullCount);
  }

  // How much one chat moves a quest, and why. `previousLiking` is null for the first chat.
  // `kind` (crush or friend) only changes how the reasons are worded.
  function scoreChat(result, previousLiking, kind = result.kind || DEFAULT_KIND) {
    const words = kindOf(kind);
    const liking = result.liking.score;
    const reasons = [];
    if (previousLiking === null) {
      reasons.push({ text: words.startingPoint(result.them, liking), points: Math.round((liking - 50) / STARTING_LIKING_DIVISOR) });
    } else if (liking !== previousLiking) {
      const points = clamp(Math.round((liking - previousLiking) / LIKING_CHANGE_DIVISOR), -MAX_LIKING_POINTS, MAX_LIKING_POINTS);
      reasons.push({ text: `${words.likingChange(liking > previousLiking)} (${previousLiking} → ${liking})`, points });
    }
    SIGNAL_POINTS.forEach(({ key, points, text, friendText }) => {
      if (result.signals[key]) reasons.push({ text: kind === "friend" && friendText ? friendText : text, points });
    });
    const meaningful = reasons.filter((reason) => reason.points !== 0);
    const total = meaningful.reduce((sum, reason) => sum + reason.points, 0);
    const change = clamp(total, -MAX_CHANGE_PER_CHAT, MAX_CHANGE_PER_CHAT);
    return { change, reasons: meaningful, capped: change !== total };
  }

  // When a game of this length started `from` ends, or null for no end.
  function endsAtFor(duration, from = new Date()) {
    const days = (DURATIONS[duration] || DURATIONS[DEFAULT_DURATION]).days;
    return days ? new Date(from.getTime() + days * DAY_MS).toISOString() : null;
  }

  // Where a game with an end is: { day, of, ended, endsAt }, like day 3 of 7; null for a game with no end
  // or a goal already reached. Day 1 is the calendar day it started, so day 2 begins at midnight. It
  // ends exactly 7 (or 30) days after it started.
  function gameDay(person, now = new Date()) {
    if (!person.goal || !person.endsAt || person.complete) return null;
    const of = DURATIONS[person.duration].days;
    const midnight = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());
    // Rounded, because a day with a clock change isn't exactly 24 hours.
    const daysSinceStart = Math.round((midnight(now) - midnight(new Date(person.goalSetAt))) / DAY_MS);
    return { day: Math.min(of, daysSinceStart + 1), of, ended: now >= new Date(person.endsAt), endsAt: person.endsAt };
  }

  // "Day 3 of 7" or "Ended Nov 30"; "" for a game with no end.
  function gameDayLabel(person, now = new Date()) {
    const where = gameDay(person, now);
    if (!where) return "";
    return where.ended ? `Ended ${formatDay(where.endsAt)}` : `Day ${where.day} of ${where.of}`;
  }

  // Whether an unfinished goal's game ran out of time by `at` (an ISO date).
  function isTimeUp(person, at) {
    return Boolean(person.goal && !person.complete && person.endsAt && at >= person.endsAt);
  }

  // Adds `points` to the goal if its game is still on at `at`, and records the goal as reached at 100.
  function addToGoal(person, points, at) {
    if (!person.goal || person.complete || isTimeUp(person, at) || points === 0) return;
    person.progress = clamp(person.progress + points, 0, COMPLETE_PROGRESS);
    person.complete = person.progress >= COMPLETE_PROGRESS;
    // A goal reached is kept for good, even after a new game, so the level never loses it.
    if (person.complete) person.goalsReached.push(at);
  }

  // What one mission done adds to the goal: +5 on Normal, scaled like any gain.
  function missionReward(person) {
    return paceChange(MISSION_REWARD, person.difficulty);
  }

  // A goal change worked out at Normal, scaled for the game's difficulty: on Casual, +10 is +15 and −4 is −2.
  function paceChange(change, difficulty) {
    const { gains, setbacks } = DIFFICULTIES[difficulty] || DIFFICULTIES[DEFAULT_DIFFICULTY];
    return Math.round(change * (change > 0 ? gains : setbacks));
  }

  // "Casual; +10 on Normal", for a chat counted on a difficulty other than Normal; otherwise "".
  function paceNote(entry) {
    return entry.difficulty ? `${DIFFICULTIES[entry.difficulty].label}; ${formatPoints(entry.normalChange)} on Normal` : "";
  }

  // The reasons saved with a counted chat that came from what was said ("Suggested plans"), leaving out
  // the starting point and the score change. Only chats counted while a goal was active have reasons.
  const SIGNAL_TEXTS = new Set(SIGNAL_POINTS.flatMap(({ text, friendText }) => (friendText ? [text, friendText] : [text])));
  function signalReasons(entry) {
    return (entry.reasons || []).filter((reason) => SIGNAL_TEXTS.has(reason.text));
  }

  // A short code for a chat's messages, so the same chat isn't counted twice.
  function chatFingerprint(messages) {
    const text = messages.map((message) => `${message.sender}\u0000${message.text}`).join("\u0001");
    let hash = 5381;
    for (let index = 0; index < text.length; index++) {
      hash = ((hash * 33) ^ text.charCodeAt(index)) >>> 0;
    }
    return `${messages.length}-${hash.toString(16)}`;
  }

  // Affection is how much they liked you in the latest counted chat, or null before any chat is counted.
  function affectionOf(person) {
    const last = person.history[person.history.length - 1];
    return last ? last.liking : null;
  }

  function lastActivity(person) {
    const last = person.history[person.history.length - 1];
    return new Date(last ? last.countedAt : person.addedAt).getTime() || 0;
  }

  // Each person has the same achievements. `check` gets the person (with the new chat already in their
  // history), the rating of the chat just counted (null when only the saved history is known), and
  // their level before that chat (null when it isn't known).
  const REGULAR_CHATS = 5;
  const ACHIEVEMENTS = [
    { id: "firstChapter", icon: "💬", name: "First chapter", how: "Count your first chat with them.", check: (person) => person.history.length >= 1 },
    { id: "reachedOut", icon: "📩", name: "They reached out", how: "They start more of the conversations than you in a chat.", check: (person, result) => Boolean(result && result.signals.theyStartedMore) },
    { id: "makingPlans", icon: "📅", name: "Making plans", how: "They suggest meeting up or doing something together.", check: (person, result) => Boolean(result && result.signals.plans > 0) },
    {
      id: "sweetTalk",
      icon: "💌",
      name: "Sweet talk",
      how: "They say something sweet to you.",
      forFriend: { name: "Kind words", how: "They say something kind to you." },
      check: (person, result) => Boolean(result && result.signals.affection > 0),
    },
    {
      id: "warmingUp",
      icon: "📈",
      name: "Warming up",
      how: "Their score goes up two counted chats in a row.",
      check: (person) => person.history.some((entry, index) => index >= 2 && person.history[index - 2].liking < person.history[index - 1].liking && person.history[index - 1].liking < entry.liking),
    },
    {
      id: "levelUp",
      icon: "⬆️",
      name: "Level up",
      how: "Reach a new relationship level.",
      check: (person, result, levelBefore) => levelBefore !== null && global.ChatGameProgress.levelFor(person).level > levelBefore,
    },
    { id: "regular", icon: "🔥", name: "Regular", how: `Count ${REGULAR_CHATS} chats with them.`, check: (person) => person.history.length >= REGULAR_CHATS },
    { id: "goalReached", icon: "🎯", name: "Goal reached", how: "Get a goal to 100/100.", check: (person) => person.complete },
  ];

  // Weekly missions: after each counted chat, 2 small things to try, checked against the next counted chat.
  // `when` says whether a chat calls for the mission; `done` checks the next chat. Both get that chat's signals.
  const MISSION_REWARD = 5;
  const MISSIONS = [
    { id: "waitForPlans", text: (name) => `Let ${name} bring up plans`, when: (signals) => signals.noncommittal > 0, done: (signals) => signals.plans > 0 },
    { id: "oneQuestion", text: () => "Ask one question at a time", when: (signals) => signals.leftOnRead > 0, done: (signals) => signals.leftOnRead === 0 },
    { id: "letThemTextFirst", text: (name) => `Let ${name} text first`, when: (signals) => signals.iStartedMore, done: (signals) => signals.theyStartedMore },
    { id: "getAsked", text: (name) => `Get ${name} to ask you something`, when: (signals) => signals.theyAsked === 0, done: (signals) => signals.theyAsked > 0 },
    { id: "makeLaugh", text: (name) => `Make ${name} laugh`, when: (signals) => signals.dryReplies > 0, done: (signals) => signals.laughs > 0 },
    {
      id: "suggestPlan",
      text: (name, kind) => (kind === "friend" ? "Suggest hanging out" : "Suggest a plan to meet up"),
      when: (signals, liking) => liking >= 50 && signals.plans === 0 && signals.myPlans === 0,
      done: (signals) => signals.myPlans > 0,
    },
    { id: "sayNice", text: () => "Say something nice", when: (signals) => signals.mySweetWords === 0, done: (signals) => signals.mySweetWords > 0 },
  ];
  // Used to fill up to 2 when a chat calls for fewer missions.
  const FILLER_MISSIONS = ["suggestPlan", "sayNice", "makeLaugh"];

  // Missions you write yourself (Game mode phase 4): no deadline, marked done by you with "I did this".
  // At most 5 open at once, so they stay a short to-do list. These ideas are the design's objective
  // types (6.1), worded as things to do.
  const MAX_OPEN_OWN_MISSIONS = 5;
  const MAX_MISSION_LENGTH = 80;
  const OWN_MISSION_IDEAS = [
    {
      group: "Social",
      ideas: (name) => [`Start a conversation with ${name}`, `Have a longer conversation with ${name}`, `Ask ${name} a meaningful question`, `Find something you both like`, `Learn something new about ${name}`],
    },
    {
      group: "Relationship",
      ideas: (name) => [`Talk with ${name} a few times this week`, `Let ${name} share as much as you do`, `Keep a chat with ${name} going comfortably`],
    },
    {
      group: "Personal",
      ideas: (name) => ["Text first without overthinking it", "Send a reply without rewriting it", "Be yourself in a chat", `Really listen: ask about something ${name} said`],
    },
  ];

  function missionById(id) {
    return MISSIONS.find((mission) => mission.id === id);
  }

  // The missions a chat calls for (how many, and how many days to do them, come from Game settings).
  function pickMissions(name, result, setAt, { missionsPerChat, missionDays }, kind = DEFAULT_KIND) {
    const signals = result.signals;
    const ids = MISSIONS.filter((mission) => mission.when(signals, result.liking.score)).map((mission) => mission.id);
    // No point suggesting plans when someone just did.
    const plansMade = signals.plans > 0 || signals.myPlans > 0;
    FILLER_MISSIONS.forEach((id) => {
      if (!ids.includes(id) && !(id === "suggestPlan" && plansMade)) ids.push(id);
    });
    const dueAt = new Date(new Date(setAt).getTime() + missionDays * 24 * 60 * 60 * 1000).toISOString();
    return { setAt, dueAt, items: ids.slice(0, missionsPerChat).map((id) => ({ id, text: missionById(id).text(name, kind) })) };
  }

  // Checks the current missions against a newly counted chat and logs each as done or missed.
  // A chat counted after the due date misses them all.
  function checkMissions(person, result, countedAt) {
    if (!person.missions) return [];
    const late = countedAt > person.missions.dueAt;
    const checked = person.missions.items.map(({ id, text }) => ({ text, done: !late && Boolean(missionById(id) && missionById(id).done(result.signals)), checkedAt: countedAt }));
    person.missionLog.push(...checked);
    return checked;
  }

  // An achievement's name and how to get it, in friend words for a friend where those differ.
  function achievementWords(achievement, kind) {
    return kind === "friend" && achievement.forFriend ? achievement.forFriend : achievement;
  }

  // Level up is checked last, because the badges unlocked just before it add XP to the level too.
  const UNLOCK_ORDER = [...ACHIEVEMENTS.filter((achievement) => achievement.id !== "levelUp"), ACHIEVEMENTS.find((achievement) => achievement.id === "levelUp")];

  // Unlocks every achievement the person has now earned, one at a time, so each check sees the ones
  // before it. Returns the newly unlocked ones. Achievements are kept forever, even if a later chat
  // goes worse. `levelBefore` is their level before this chat, or null when it isn't known.
  function unlockAchievements(person, result, unlockedAt, levelBefore = null) {
    const unlocked = [];
    UNLOCK_ORDER.forEach((achievement) => {
      if (person.achievements[achievement.id] || !achievement.check(person, result, levelBefore)) return;
      person.achievements[achievement.id] = unlockedAt;
      unlocked.push(achievement);
    });
    return unlocked;
  }

  // Fills in what people saved by older versions don't have.
  function normalize(name, saved) {
    const person = {
      name,
      addedAt: saved.addedAt || saved.startedAt || new Date().toISOString(),
      // Quests saved before friends existed were all crushes.
      kind: KINDS[saved.kind] ? saved.kind : DEFAULT_KIND,
      goal: saved.goal || null,
      // When the current goal was set (a New Game started). Goals set before 2026-11-23 don't have one.
      goalSetAt: saved.goal && saved.goalSetAt ? saved.goalSetAt : null,
      difficulty: DIFFICULTIES[saved.difficulty] ? saved.difficulty : DEFAULT_DIFFICULTY,
      duration: DURATIONS[saved.duration] ? saved.duration : DEFAULT_DURATION,
      endsAt: saved.goal && saved.endsAt ? saved.endsAt : null,
      progress: Number.isFinite(saved.progress) ? saved.progress : START_PROGRESS,
      complete: Boolean(saved.complete),
      // When each goal was reached, kept across new games so the level never loses them. A goal
      // reached before 2026-11-23 has no date (null).
      goalsReached: Array.isArray(saved.goalsReached) ? saved.goalsReached : saved.complete ? [null] : [],
      history: Array.isArray(saved.history) ? saved.history : [],
      achievements: saved.achievements && typeof saved.achievements === "object" ? { ...saved.achievements } : null,
      missions: saved.missions && Array.isArray(saved.missions.items) ? saved.missions : null,
      missionLog: Array.isArray(saved.missionLog) ? saved.missionLog : [],
      // Missions you wrote that are still open: { id, text, addedAt }.
      ownMissions: Array.isArray(saved.ownMissions) ? saved.ownMissions : [],
      // Archived people are hidden from the Game screen's character select, but kept.
      archived: Boolean(saved.archived),
    };
    // Saved before achievements existed: unlock what the scores alone show, dated at the latest chat.
    if (!person.achievements) {
      person.achievements = {};
      const last = person.history[person.history.length - 1];
      // Everyone starts at level 1, so reaching level 2 or more in the saved history earns Level up.
      unlockAchievements(person, null, last ? last.countedAt : person.addedAt, 1);
    }
    return person;
  }

  // The people saved in `storage` (localStorage, or a stand-in). Works, without saving, if storage is unavailable.
  // `gameSettings` is a ChatGameSettings store; by default, unsaved default settings.
  function createStore(storage, gameSettings = global.ChatGameSettings.createStore(null)) {
    let memory = {};
    function readAll() {
      try {
        const saved = storage && JSON.parse(storage.getItem(STORAGE_KEY));
        if (saved && typeof saved === "object") memory = saved;
      } catch {
        // Unreadable or blocked storage: keep what's in memory.
      }
      const people = {};
      Object.entries(memory).forEach(([name, person]) => (people[name] = normalize(name, person)));
      return people;
    }
    function writeAll(people) {
      memory = people;
      try {
        if (storage) storage.setItem(STORAGE_KEY, JSON.stringify(people));
        return true;
      } catch {
        return false;
      }
    }

    // Crush or friend for names that aren't in My people, so the choice works with game mode off too.
    let kindChoices = {};
    function readKindChoices() {
      try {
        const saved = storage && JSON.parse(storage.getItem(KIND_CHOICES_KEY));
        if (saved && typeof saved === "object") kindChoices = saved;
      } catch {
        // Unreadable or blocked storage: keep what's in memory.
      }
      return kindChoices;
    }
    function saveKindChoices(choices) {
      kindChoices = choices;
      try {
        if (storage) storage.setItem(KIND_CHOICES_KEY, JSON.stringify(kindChoices));
      } catch {
        // Can't save: the choice lasts until the page closes.
      }
    }
    function writeKindChoice(name, kind) {
      saveKindChoices({ ...readKindChoices(), [name]: kind });
    }
    // A renamed person's crush/friend choice goes with them.
    function moveKindChoice(from, to) {
      const { [from]: kind, ...others } = readKindChoices();
      if (kind) saveKindChoices({ ...others, [to]: kind });
    }

    function count(name, result, fingerprint) {
      const people = readAll();
      const person = people[name];
      if (!person) return { error: `Add ${name} to your people first.` };
      if (person.history.some((entry) => entry.fingerprint === fingerprint)) return { error: "This chat was already counted. Analyze a newer chat to move things along." };
      const countedAt = new Date().toISOString();
      const levelBefore = global.ChatGameProgress.levelFor(person).level;
      const entry = { countedAt, liking: result.liking.score, fingerprint };
      // Game mode's stats (js/game-progress.js), measured from this chat and kept with it.
      const stats = global.ChatGameProgress.statsFor(result, affectionOf(person));
      if (stats) entry.stats = stats;
      let step = null;
      // A goal only moves while its game is on: set, not reached, and not past its end. The chat still
      // counts toward affection either way.
      const timeUp = isTimeUp(person, countedAt);
      if (person.goal && !person.complete && !timeUp) {
        step = scoreChat(result, affectionOf(person), person.kind);
        // Off Normal, the change is scaled, and the Normal one is kept so it can be shown next to it.
        if (person.difficulty !== DEFAULT_DIFFICULTY) {
          step = { ...step, change: paceChange(step.change, person.difficulty), normalChange: step.change, difficulty: person.difficulty };
        }
        addToGoal(person, step.change, countedAt);
        Object.assign(entry, step);
      }
      person.history.push(entry);
      const settings = gameSettings.get();
      // With missions turned off, none are checked or given out.
      const missions = settings.missions ? checkMissions(person, result, countedAt) : [];
      // Each mission done adds to an active goal, on top of the chat's own change. It's a gain, so it's paced too.
      addToGoal(person, missions.filter((mission) => mission.done).length * missionReward(person), countedAt);
      if (settings.missions) person.missions = pickMissions(name, result, countedAt, settings, person.kind);
      const unlocked = unlockAchievements(person, result, countedAt, levelBefore);
      return { person, step, missions, unlocked, timeUp, saved: writeAll(people) };
    }

    return {
      settings() {
        return gameSettings.get();
      },
      get(name) {
        return readAll()[name] || null;
      },
      // Everyone, most recently active first.
      list() {
        return Object.values(readAll()).sort((first, second) => lastActivity(second) - lastActivity(first));
      },
      // Adds the person as a crush or a friend, and counts this chat as their first.
      add(name, result, fingerprint, kind = DEFAULT_KIND) {
        const people = readAll();
        if (!people[name]) people[name] = normalize(name, { addedAt: new Date().toISOString(), kind });
        writeAll(people);
        return count(name, result, fingerprint);
      },
      count,
      // Adds someone by name, before any chat with them is counted (New Game on the Game screen).
      create(name, kind = DEFAULT_KIND) {
        const trimmed = typeof name === "string" ? name.trim() : "";
        if (!trimmed) return { error: "Write their name first." };
        if (trimmed.length > MAX_NAME_LENGTH) return { error: `Keep the name under ${MAX_NAME_LENGTH} characters.` };
        const people = readAll();
        if (people[trimmed]) return { error: `${trimmed} is already in your people. Pick them from the list.` };
        people[trimmed] = normalize(trimmed, { addedAt: new Date().toISOString(), kind });
        return { person: people[trimmed], saved: writeAll(people) };
      },
      // A new name, for a typo or when chats show them under another name. Everything saved about them
      // moves along. Missions not yet checked are reworded with the new name; past ones and the goal,
      // which are a record and the user's own words, stay as they were written.
      rename(name, newName) {
        const trimmed = typeof newName === "string" ? newName.trim() : "";
        if (!trimmed) return { error: "Write their new name first." };
        if (trimmed.length > MAX_NAME_LENGTH) return { error: `Keep the name under ${MAX_NAME_LENGTH} characters.` };
        if (trimmed === name) return { error: `That's already their name.` };
        const people = readAll();
        const person = people[name];
        if (!person) return { error: `${name} isn't in your people.` };
        if (people[trimmed]) return { error: `${trimmed} is already in your people.` };
        delete people[name];
        person.name = trimmed;
        if (person.missions) {
          person.missions.items = person.missions.items.map(({ id, text }) => ({ id, text: missionById(id) ? missionById(id).text(trimmed, person.kind) : text }));
        }
        people[trimmed] = person;
        moveKindChoice(name, trimmed);
        return { person, saved: writeAll(people) };
      },
      // A mission you write yourself, open until you mark it done or drop it.
      addOwnMission(name, text) {
        const trimmed = typeof text === "string" ? text.trim() : "";
        if (!trimmed) return { error: "Write the mission first, or pick an idea." };
        if (trimmed.length > MAX_MISSION_LENGTH) return { error: `Keep it under ${MAX_MISSION_LENGTH} characters.` };
        const people = readAll();
        const person = people[name];
        if (!person) return { error: `${name} isn't in your people.` };
        if (person.ownMissions.length >= MAX_OPEN_OWN_MISSIONS) return { error: `You have ${MAX_OPEN_OWN_MISSIONS} open. Mark one done or drop one first.` };
        const addedAt = new Date().toISOString();
        person.ownMissions.push({ id: `${addedAt}-${person.ownMissions.length}`, text: trimmed, addedAt });
        return { person, saved: writeAll(people) };
      },
      // "I did this": the mission goes to Past missions marked as done by you, and earns what the app's
      // missions earn: +5 to a goal still on (scaled by difficulty) and +5 XP (Lanqi's choice, 2026-11-23).
      completeOwnMission(name, id) {
        const people = readAll();
        const person = people[name];
        const mission = person && person.ownMissions.find((own) => own.id === id);
        if (!mission) return { error: "That mission isn't open anymore." };
        const doneAt = new Date().toISOString();
        const levelBefore = global.ChatGameProgress.levelFor(person).level;
        const progressBefore = person.progress;
        person.ownMissions = person.ownMissions.filter((own) => own.id !== id);
        person.missionLog.push({ text: mission.text, done: true, checkedAt: doneAt, byYou: true });
        addToGoal(person, missionReward(person), doneAt);
        const unlocked = unlockAchievements(person, null, doneAt, levelBefore);
        // What the goal actually moved: less than the reward near 100, nothing once it's reached or over.
        return { person, goalPoints: person.progress - progressBefore, unlocked, saved: writeAll(people) };
      },
      // Drops a mission you wrote, with nothing gained and no record.
      dropOwnMission(name, id) {
        const people = readAll();
        const person = people[name];
        if (!person) return { error: `${name} isn't in your people.` };
        person.ownMissions = person.ownMissions.filter((own) => own.id !== id);
        return { person, saved: writeAll(people) };
      },
      // Hides someone from the character select, or brings them back. Nothing about them is deleted,
      // and chats with them can still be counted.
      setArchived(name, archived) {
        const people = readAll();
        if (!people[name]) return { error: `${name} isn't in your people.` };
        people[name].archived = Boolean(archived);
        return { person: people[name], saved: writeAll(people) };
      },
      // Sets a goal from 50/100, replacing any goal they had: a new game. New Game also passes `kind` (who
      // they are to you), `difficulty` and `duration`; a goal set under a rating plays on Normal with no end.
      setGoal(name, goal, { kind = null, difficulty = DEFAULT_DIFFICULTY, duration = DEFAULT_DURATION } = {}) {
        const trimmed = typeof goal === "string" ? goal.trim() : "";
        if (!trimmed) return { error: "Write a goal first, like \"Ask them out\"." };
        if (trimmed.length > MAX_GOAL_LENGTH) return { error: `Keep the goal under ${MAX_GOAL_LENGTH} characters.` };
        const people = readAll();
        const person = people[name];
        if (!person) return { error: `Add ${name} to your people first.` };
        if (KINDS[kind]) {
          person.kind = kind;
          writeKindChoice(name, kind);
        }
        const setAt = new Date();
        const length = DURATIONS[duration] ? duration : DEFAULT_DURATION;
        Object.assign(person, {
          goal: trimmed,
          goalSetAt: setAt.toISOString(),
          difficulty: DIFFICULTIES[difficulty] ? difficulty : DEFAULT_DIFFICULTY,
          duration: length,
          endsAt: endsAtFor(length, setAt),
          progress: START_PROGRESS,
          complete: false,
        });
        return { person, saved: writeAll(people) };
      },
      // Whether a name is a crush or a friend: their kind in My people, else the last choice made
      // for that name on a rating, else crush.
      kindFor(name) {
        const person = readAll()[name];
        if (person) return person.kind;
        const choice = readKindChoices()[name];
        return KINDS[choice] ? choice : DEFAULT_KIND;
      },
      // Remembers the choice for this name, and changes their kind in My people if they're there.
      setKind(name, kind) {
        if (!KINDS[kind]) return;
        const people = readAll();
        if (people[name]) {
          people[name].kind = kind;
          writeAll(people);
        }
        writeKindChoice(name, kind);
      },
      endGoal(name) {
        const people = readAll();
        if (people[name]) Object.assign(people[name], { goal: null, goalSetAt: null, difficulty: DEFAULT_DIFFICULTY, duration: DEFAULT_DURATION, endsAt: null, progress: START_PROGRESS, complete: false });
        writeAll(people);
      },
      remove(name) {
        const people = readAll();
        delete people[name];
        writeAll(people);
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
        // Some private windows block storage; people then last until the page is closed.
      }
      browserStore = createStore(storage, global.ChatGameSettings.defaultStore());
    }
    return browserStore;
  }

  // Tells the page that someone was added, counted, given a goal or removed, so every view of them redraws.
  function announceChange(element) {
    element.dispatchEvent(new CustomEvent("peoplechange", { bubbles: true }));
  }

  function createElement(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function formatPoints(points) {
    return points > 0 ? `+${points}` : String(points);
  }

  function formatDay(isoDate) {
    return new Date(isoDate).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }

  function createMeter(label, value) {
    const meter = createElement("div", "meter");
    meter.setAttribute("role", "meter");
    meter.setAttribute("aria-valuemin", "0");
    meter.setAttribute("aria-valuemax", "100");
    meter.setAttribute("aria-valuenow", String(value));
    meter.setAttribute("aria-label", label);
    const fill = createElement("div", "meter-fill");
    fill.style.width = `${value}%`;
    meter.append(fill);
    return meter;
  }

  // The full icon for this person's kind, as chosen in Game settings.
  function iconFor(person, settings) {
    return person.kind === "friend" ? settings.friendIcon : settings.crushIcon;
  }

  // "Lv 2 · Acquaintance · ❤️❤️🤍🤍🤍 47": their relationship level and stage (js/game-progress.js),
  // then hearts for their latest score. "No chats counted yet" before any chat.
  // `tag` is "span" inside a button, where a paragraph isn't allowed.
  function createAffectionLine(person, settings, tag = "p") {
    const affection = affectionOf(person);
    const line = createElement(tag, "person-affection");
    if (affection === null) {
      line.textContent = "No chats counted yet";
      return line;
    }
    const hearts = createElement("span", "person-hearts", heartsFor(affection, person.kind, iconFor(person, settings)));
    hearts.setAttribute("role", "img");
    hearts.setAttribute("aria-label", `score ${affection} out of 100`);
    // Hearts and score stay together when a narrow card wraps the line.
    const score = createElement("span", "person-score");
    score.append(hearts, ` ${affection}`);
    const { level, stage } = global.ChatGameProgress.levelFor(person);
    line.append(createElement("span", "person-stage", `Lv ${level} · ${stage}`), " · ", score);
    return line;
  }

  // What an add or count also did: " ✅ Mission done: Make Jordan laugh (+5). 🏆 Unlocked: Sweet talk."
  function outcomeNotes(outcome, settings) {
    const reward = outcome.person && outcome.person.goal && !outcome.timeUp ? ` (+${missionReward(outcome.person)})` : "";
    const missions = (outcome.missions || []).map((mission) => (mission.done ? ` ✅ Mission done: ${mission.text}${reward}.` : ` ❌ Missed: ${mission.text}.`));
    const unlocked = settings.achievements && outcome.unlocked && outcome.unlocked.length > 0 ? ` 🏆 Unlocked: ${outcome.unlocked.map((achievement) => achievementWords(achievement, outcome.person.kind).name).join(", ")}.` : "";
    return missions.join("") + unlocked;
  }

  // The current missions the app picked from the last chat, and when they're due.
  function createMissions(person) {
    const section = createElement("div", "missions");
    section.append(
      createElement("h4", "missions-heading", "📋 This week's missions (from the chat)"),
      createElement("p", "hint", `Due ${formatDay(person.missions.dueAt)}. Count your next chat with ${person.name} before then to check them.`)
    );
    const list = createElement("ul", "mission-list");
    person.missions.items.forEach((mission) => list.append(createElement("li", "", `☐ ${mission.text}`)));
    section.append(list);
    return section;
  }

  // Past missions, newest first, each done or missed, and whether a chat showed it or you marked it.
  function createMissionLog(person) {
    const list = createElement("ol", "mission-log");
    [...person.missionLog].reverse().forEach((mission) => {
      const source = mission.byYou ? "✋ by you" : "📊 from the chat";
      list.append(createElement("li", mission.done ? "good" : "bad", `${mission.done ? "✅" : "❌"} ${mission.text} · ${formatDay(mission.checkedAt)} · ${source}`));
    });
    return list;
  }

  // Every achievement for this person, in crush or friend words, with when it was unlocked (or null).
  function achievementList(person) {
    return ACHIEVEMENTS.map((achievement) => ({ icon: achievement.icon, ...achievementWords(achievement, person.kind), unlockedAt: person.achievements[achievement.id] || null }));
  }

  // Every badge: unlocked ones in color with their date, locked ones grey with how to unlock them.
  function createAchievementList(person) {
    const list = createElement("ul", "achievements");
    achievementList(person).forEach(({ icon, name, how, unlockedAt }) => {
      const item = createElement("li", unlockedAt ? "achievement" : "achievement locked");
      item.append(
        createElement("span", "achievement-icon", icon),
        createElement("strong", "", name),
        createElement("span", "achievement-detail", unlockedAt ? `Unlocked ${formatDay(unlockedAt)}` : how)
      );
      list.append(item);
    });
    return list;
  }

  // The name with a small "Crush" or "Friend" tag. `tag` is "span" inside a button.
  function createNameHeading(person, tag = "h3") {
    const heading = createElement(tag, "person-name", person.name);
    heading.append(" ", createElement("span", `person-kind ${person.kind}`, kindOf(person.kind).label));
    return heading;
  }

  // Each counted chat, newest first: the affection then, and how it moved the goal.
  function createHistory(person, settings) {
    const list = createElement("ol", "quest-history");
    [...person.history].reverse().forEach((entry) => {
      const moved = typeof entry.change === "number";
      const item = createElement("li", !moved ? "" : entry.change > 0 ? "good" : entry.change < 0 ? "bad" : "");
      const pace = paceNote(entry);
      const goalNote = moved ? ` · goal ${formatPoints(entry.change)}${pace ? ` (${pace})` : ""}` : "";
      item.append(createElement("strong", "", `${formatDay(entry.countedAt)} · ${heartsFor(entry.liking, person.kind, iconFor(person, settings))} ${entry.liking}${goalNote}`));
      if (moved) {
        const reasons = createElement("ul", "quest-reasons");
        entry.reasons.forEach((reason) => reasons.append(createElement("li", "", `${formatPoints(reason.points)} ${reason.text}`)));
        if (entry.capped) reasons.append(createElement("li", "hint", `One chat moves a goal at most ${MAX_CHANGE_PER_CHAT} on Normal.`));
        if (entry.reasons.length === 0) reasons.append(createElement("li", "hint", "Nothing changed since last time."));
        item.append(reasons);
      }
      list.append(item);
    });
    return list;
  }

  // The goal, its progress, and off the defaults its difficulty and day: "Progress: 64/100 · 🌸 Casual · ⏳ Day 3 of 7".
  function createGoalProgress(person) {
    const notes = [`Progress: ${person.progress}/100`];
    if (person.difficulty !== DEFAULT_DIFFICULTY) notes.push(`${DIFFICULTIES[person.difficulty].emoji} ${DIFFICULTIES[person.difficulty].label}`);
    const day = gameDayLabel(person);
    if (day) notes.push(`⏳ ${day}`);
    const goal = createElement("div", "person-goal");
    goal.append(
      createElement("p", "quest-goal", person.complete ? `${person.goal}: complete! 🎉` : `Goal: ${person.goal}`),
      createElement("p", "quest-progress-label", notes.join(" · ")),
      createMeter("Quest progress", person.progress)
    );
    return goal;
  }

  // The panel under a one-on-one rating: add this person, count this chat, and set or follow a goal.
  function renderPersonPanel(container, result, fingerprint, store = defaultStore()) {
    // "game-only": hidden by the page while game mode is off.
    const panel = createElement("div", "quest game-only");
    container.append(panel);
    const name = result.them;

    function draw(message, kind) {
      const person = store.get(name);
      panel.replaceChildren();
      if (person) drawPerson(person);
      else drawAddPrompt();
      const status = createElement("p", "status", message || "");
      status.setAttribute("role", "status");
      if (kind) status.dataset.kind = kind;
      panel.append(status);
    }
    function update(message, kind) {
      draw(message, kind);
      announceChange(panel);
    }

    function drawAddPrompt() {
      panel.append(
        createElement("h3", "", `${name} isn't in your people yet`),
        createElement("p", "hint", "Add them as a crush or a friend to see your level and stage grow chat by chat, and to set a goal.")
      );
      const actions = createElement("div", "report-actions");
      // The kind picked on the rating ("They're my …") is the main button.
      const chosenKind = store.kindFor(name);
      Object.keys(KINDS).forEach((kind) => {
        const addButton = createElement("button", `${kind === chosenKind ? "primary" : "secondary"} small person-add`, KINDS[kind].addLabel);
        addButton.dataset.kind = kind;
        addButton.addEventListener("click", () => {
          const outcome = store.add(name, result, fingerprint, kind);
          const saved = outcome.saved ? `${name} added, with this chat counted.` : `${name} added, but this browser can't save it after you close the page.`;
          update(saved + outcomeNotes(outcome, store.settings()), "success");
        });
        actions.append(addButton);
      });
      panel.append(actions);
    }

    function drawPerson(person) {
      panel.append(createNameHeading(person), createAffectionLine(person, store.settings()));
      const alreadyCounted = person.history.some((entry) => entry.fingerprint === fingerprint);
      const countButton = createElement("button", "secondary small quest-count", alreadyCounted ? "Counted ✓" : "Count this chat");
      countButton.disabled = alreadyCounted;
      countButton.addEventListener("click", () => {
        const outcome = store.count(name, result, fingerprint);
        if (outcome.error) update(outcome.error, "error");
        else if (outcome.timeUp) {
          const ended = `Time's up for this game (it ended ${formatDay(outcome.person.endsAt)}), so the goal stays at ${outcome.person.progress}/100. Start a ✦ New Game on the 🎮 Game tab to keep playing.`;
          update(`Counted. ${name} is at ${affectionOf(outcome.person)}/100. ${ended}${outcomeNotes(outcome, store.settings())}`, "success");
        } else if (!outcome.step) update(`Counted. ${name} is at ${affectionOf(outcome.person)}/100.${outcomeNotes(outcome, store.settings())}`, "success");
        else {
          const done = outcome.person.complete ? " Goal complete! 🎉" : "";
          const pace = paceNote(outcome.step);
          const message = `Goal ${formatPoints(outcome.step.change)} from this chat${pace ? ` (${pace})` : ""}.${done}${outcomeNotes(outcome, store.settings())}`;
          update(message, outcome.step.change < 0 ? "error" : "success");
        }
      });
      const actions = createElement("div", "report-actions");
      actions.append(countButton);
      panel.append(actions);
      if (person.missions && store.settings().missions) panel.append(createMissions(person));

      if (person.goal) {
        panel.append(createGoalProgress(person));
        const endButton = createElement("button", "ghost small quest-end", person.complete ? "Set a new goal" : "End goal");
        endButton.addEventListener("click", () => {
          if (!person.complete && !global.confirm(`End the goal "${person.goal}"? Its progress will be reset.`)) return;
          store.endGoal(name);
          update();
        });
        const goalActions = createElement("div", "report-actions");
        goalActions.append(endButton);
        panel.append(goalActions);
      } else {
        drawGoalForm(person);
      }
      panel.append(createElement("p", "hint", `Every counted chat becomes part of ${name}'s story, on the 🎮 Game tab.`));
    }

    function drawGoalForm(person) {
      const label = createElement("label", "visually-hidden", "Your goal");
      const input = createElement("input", "quest-goal-input");
      input.type = "text";
      input.id = `quest-goal-${Math.random().toString(36).slice(2)}`;
      label.htmlFor = input.id;
      input.placeholder = `Set a goal, e.g. ${kindOf(person.kind).goalExample(name)}`;
      input.maxLength = MAX_GOAL_LENGTH;
      const goalButton = createElement("button", "primary small quest-start", "Set goal");
      const setGoal = () => {
        const outcome = store.setGoal(name, input.value);
        if (outcome.error) draw(outcome.error, "error");
        else update("Goal set at 50/100. Each chat you count from now on moves it.", "success");
      };
      goalButton.addEventListener("click", setGoal);
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter") setGoal();
      });
      const row = createElement("div", "quest-start-row");
      row.append(label, input, goalButton);
      panel.append(row);
    }

    draw();
  }

  // "Change to friend" and "Remove Jordan". Each tells the page, so every view of them redraws.
  function createPersonActions(person, store = defaultStore()) {
    const otherKind = person.kind === "friend" ? "crush" : "friend";
    const switchButton = createElement("button", "ghost small person-switch-kind", `Change to ${kindOf(otherKind).label.toLowerCase()}`);
    switchButton.addEventListener("click", () => {
      store.setKind(person.name, otherKind);
      announceChange(switchButton);
    });
    const removeButton = createElement("button", "ghost small person-remove", `Remove ${person.name}`);
    removeButton.addEventListener("click", () => {
      if (!global.confirm(`Remove ${person.name} and every chat counted for them?`)) return;
      store.remove(person.name);
      announceChange(removeButton);
    });
    const actions = createElement("div", "report-actions");
    actions.append(switchButton, removeButton);
    return actions;
  }

  // The parts of a person the Game screen shows (js/game-ui.js).
  const views = {
    meter: createMeter,
    nameHeading: createNameHeading,
    affectionLine: createAffectionLine,
    goalProgress: createGoalProgress,
    missions: createMissions,
    missionLog: createMissionLog,
    achievementList: createAchievementList,
    history: createHistory,
    personActions: createPersonActions,
  };

  global.ChatPeople = {
    scoreChat,
    chatFingerprint,
    heartsFor,
    affectionOf,
    iconFor,
    formatDay,
    signalReasons,
    achievementList,
    createStore,
    defaultStore,
    renderPersonPanel,
    views,
    announceChange,
    // For New Game: crush and friend, the goals to suggest for each, and how long a name or goal can be.
    kinds: Object.keys(KINDS).map((id) => ({ id, label: KINDS[id].label, emoji: KINDS[id].emoji })),
    goalSuggestions: (kind, name) => kindOf(kind).goalSuggestions(name),
    limits: { name: MAX_NAME_LENGTH, goal: MAX_GOAL_LENGTH, mission: MAX_MISSION_LENGTH, openOwnMissions: MAX_OPEN_OWN_MISSIONS },
    // Ideas for missions you write yourself, in the design's three groups.
    ownMissionIdeas: (name) => OWN_MISSION_IDEAS.map(({ group, ideas }) => ({ group, ideas: ideas(name) })),
    missionReward,
    difficulties: Object.keys(DIFFICULTIES).map((id) => ({ id, ...DIFFICULTIES[id] })),
    DEFAULT_DIFFICULTY,
    paceNote,
    durations: Object.keys(DURATIONS).map((id) => ({ id, ...DURATIONS[id] })),
    DEFAULT_DURATION,
    endsAtFor,
    gameDay,
    gameDayLabel,
  };
})(window);
