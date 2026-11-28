// Turns what's saved about a person into the story the Game screen's scene tells, one line per click.
// Every line comes from something saved in My people (a counted chat, its score, stats and reasons, a
// mission checked, an achievement unlocked, the goal), so the story never invents a message or an event
// (docs/game-mode-spec.md, 7.2). Some lines are events (`memory: { title }`), listed in 🎞 Memories.
(function (global) {
  "use strict";

  // How a line feels, so the scene can react (the portrait glows on good news and dims on bad).
  const GOOD = "good";
  const BAD = "bad";
  const NEUTRAL = "neutral";

  // The same scores in crush or friend words.
  const WORDS = {
    crush: {
      title: "crush",
      level: (name, score) => `${name} likes you ${score}/100.`,
      more: (name) => `${name} likes you more than last time`,
      less: (name) => `${name} likes you less than last time`,
      same: (name) => `${name} likes you about as much as last time`,
    },
    friend: {
      title: "friend",
      level: (name, score) => `${name} is ${score}/100 close to you.`,
      more: (name) => `${name} is closer to you than last time`,
      less: (name) => `${name} is less close to you than last time`,
      same: (name) => `${name} is about as close to you as last time`,
    },
  };

  // ["a", "b", "c"] becomes "a, b and c".
  function joinList(items) {
    return items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
  }

  // "Suggested plans" becomes "suggested plans", to follow a name.
  function lowerFirst(text) {
    return text.charAt(0).toLowerCase() + text.slice(1);
  }

  function formatPoints(points) {
    return points > 0 ? `+${points}` : String(points);
  }

  function moodOf(change) {
    return change > 0 ? GOOD : change < 0 ? BAD : NEUTRAL;
  }

  // --- Events (phase 5; docs/game-mode-spec.md, 7.3) ---
  // A named moment, worked out each time from what's saved, so it always matches the story: a line
  // with `memory: { title }`, shown as a title card and listed in 🎞 Memories. Each one comes from a
  // real difference between counted chats, and says the numbers that earned it.
  const MEANINGFUL_ENGAGEMENT = 60;
  const MEANINGFUL_THEIR_MESSAGES = 5;
  const RECIPROCITY_RISE = 15;
  const QUIETER_DROP = 20;
  const MILESTONES = { 5: "Five", 10: "Ten", 25: "Twenty-Five", 50: "Fifty", 100: "A Hundred" };

  // The newest chat before `index` whose stats were measured, or null.
  function previousMeasured(person, index) {
    const earlier = person.history.slice(0, index).filter((entry) => entry.stats && !entry.stats.tooShort);
    return earlier[earlier.length - 1] || null;
  }

  // The events a counted chat earned: [{ title, text, mood }].
  function chapterEvents(person, index) {
    const { name } = person;
    const entry = person.history[index];
    const previous = index > 0 ? person.history[index - 1] : null;
    const stats = entry.stats && !entry.stats.tooShort ? entry.stats : null;
    const events = [];
    const add = (title, evidence, mood = GOOD) => events.push({ title, text: `✦ ${title}: ${evidence}`, mood });

    if (!previous) add("Where It Began", `your first counted chat with ${name}.`);
    if (stats && stats.engagement >= MEANINGFUL_ENGAGEMENT && stats.theirMessages >= MEANINGFUL_THEIR_MESSAGES) {
      add("A Conversation That Mattered", `Engagement ${stats.engagement}, with ${stats.theirMessages} messages from ${name}.`);
    }
    const before = previousMeasured(person, index);
    if (stats && before && stats.reciprocity - before.stats.reciprocity >= RECIPROCITY_RISE) {
      add("Meeting Halfway", `Reciprocity ${before.stats.reciprocity} → ${stats.reciprocity}.`);
    }
    const chapter = index + 1;
    if (MILESTONES[chapter]) add(`${MILESTONES[chapter]} Chapters In`, `your ${chapter}th counted chat with ${name}.`);
    // Gentle on purpose: one colder chat isn't rejection (the design's 5.4).
    if (previous && previous.liking - entry.liking >= QUIETER_DROP) {
      add("A Quieter Chapter", `${previous.liking} → ${entry.liking} since last time. One chat isn't the whole story.`, NEUTRAL);
    }
    return events;
  }

  // The lines for one counted chat: the chapter `index` (0 for the first chat) of the person's story.
  // Its events come first, like a chapter's title card.
  function chapterLines(person, index, settings) {
    const people = global.ChatPeople;
    const { name, kind } = person;
    const words = WORDS[kind] || WORDS.crush;
    const entry = person.history[index];
    const previous = index > 0 ? person.history[index - 1] : null;
    const label = `Chapter ${index + 1} · ${people.formatDay(entry.countedAt)}`;
    const lines = chapterEvents(person, index).map(({ title, text, mood }) => ({ label, text, mood, memory: { title } }));
    const add = (text, mood = NEUTRAL) => lines.push({ label, text, mood });

    const hearts = people.heartsFor(entry.liking, kind, people.iconFor(person, settings));
    if (!previous) {
      add(`Your story with ${name} begins. You counted your first chat together.`);
      // A low first score is where the story starts, not bad news.
      add(`${words.level(name, entry.liking)} ${hearts}`, entry.liking >= 50 ? GOOD : NEUTRAL);
    } else {
      add(`You counted another chat with ${name}.`);
      const change = entry.liking - previous.liking;
      const howItMoved = change > 0 ? words.more : change < 0 ? words.less : words.same;
      add(`${howItMoved(name)}: ${previous.liking} → ${entry.liking}. ${hearts}`, moodOf(change));
    }

    // The stats measured from this chat (js/game-progress.js), for chats counted since 2026-11-23.
    if (entry.stats && entry.stats.tooShort) {
      add(`📊 Too short to measure: only ${entry.stats.theirMessages} ${entry.stats.theirMessages === 1 ? "message" : "messages"} from ${name}.`);
    } else if (entry.stats) {
      const shown = global.ChatGameProgress.STATS.filter((stat) => entry.stats[stat.id] !== null);
      add(`📊 ${shown.map((stat) => `${stat.label} ${entry.stats[stat.id]}`).join(" · ")}`);
    }

    // What they did, from the reasons saved while a goal was active.
    const reasons = people.signalReasons(entry);
    const good = reasons.filter((reason) => reason.points > 0).map((reason) => lowerFirst(reason.text));
    const bad = reasons.filter((reason) => reason.points < 0).map((reason) => lowerFirst(reason.text));
    if (good.length > 0) add(`${name} ${joinList(good)}.`, GOOD);
    if (bad.length > 0) add(`${good.length > 0 ? "But " : ""}${name} ${joinList(bad)}.`, BAD);
    if (typeof entry.change === "number") {
      // Off Normal: "+15 (Casual; +10 on Normal)". The limit on one chat is the one at Normal.
      const pace = people.paceNote(entry);
      const limit = entry.capped ? "the most one chat can move it" : "";
      let note = "";
      if (pace) note = ` (${[pace, limit].filter(Boolean).join(", ")})`;
      else if (limit) note = `, ${limit}`;
      add(`Your goal moved ${formatPoints(entry.change)}${note}.`, moodOf(entry.change));
    }

    if (settings.missions) {
      person.missionLog
        .filter((mission) => mission.checkedAt === entry.countedAt)
        .forEach((mission) => add(mission.done ? `✅ Mission done: ${mission.text}.` : `❌ Mission missed: ${mission.text}.`, mission.done ? GOOD : BAD));
    }
    addUnlockedLine(person, entry.countedAt, settings, add);
    return lines;
  }

  // "🏆 Achievement unlocked: …" for the badges unlocked at `at`, when achievements are shown.
  function addUnlockedLine(person, at, settings, add) {
    if (!settings.achievements) return;
    const unlocked = global.ChatPeople.achievementList(person).filter((achievement) => achievement.unlockedAt === at);
    if (unlocked.length > 0) add(`🏆 Achievement unlocked: ${joinList(unlocked.map((achievement) => `${achievement.icon} ${achievement.name}`))}.`, GOOD);
  }

  // A mission you wrote and marked done with "I did this" (Game mode phase 4), at its own moment.
  function ownMissionLines(person, mission, settings) {
    const label = `Your mission · ${global.ChatPeople.formatDay(mission.checkedAt)}`;
    const lines = [];
    const add = (text, mood = NEUTRAL) => lines.push({ label, text, mood });
    add(`✋ You did your mission: ${mission.text}.`, GOOD);
    addUnlockedLine(person, mission.checkedAt, settings, add);
    return lines;
  }

  // The last lines: where things stand `now`, the goal (or how far it got, once its time is up), this
  // week's missions, and how to go on. When the game's time is up, the last line has `event: "timeUp"`,
  // so the scene offers a New Game instead of counting another chat.
  function endingLines(person, settings, now) {
    const people = global.ChatPeople;
    const { name, kind } = person;
    const label = "Now";
    const lines = [];
    const add = (text, mood = NEUTRAL, event) => lines.push(event ? { label, text, mood, event } : { label, text, mood });

    const affection = people.affectionOf(person);
    if (affection === null) {
      add(`You haven't counted a chat with ${name} yet.`);
    } else {
      const { level, stage, intoLevel, nextStage } = global.ChatGameProgress.levelFor(person);
      const toNext = `${global.ChatGameProgress.XP_PER_LEVEL - intoLevel} XP to ${nextStage || `level ${level + 1}`}`;
      add(`Where things stand: Lv ${level} · ${stage}, ${toNext}. ${people.heartsFor(affection, kind, people.iconFor(person, settings))} ${affection}/100`);
    }
    const day = people.gameDay(person, now);
    const timeUp = Boolean(day && day.ended);
    if (person.goal && person.complete) {
      add(`Goal complete: ${person.goal}! 🎉`, GOOD);
    } else if (timeUp) {
      const { noun } = people.durations.find((duration) => duration.id === person.duration);
      add(`Your ${noun} with ${name} ended on ${people.formatDay(day.endsAt)}. Your goal, “${person.goal}”, reached ${person.progress}/100.`);
    } else if (person.goal) {
      add(`Your goal: ${person.goal}. Progress: ${person.progress}/100.`);
      if (day) add(`Day ${day.day} of ${day.of}: this game ends on ${people.formatDay(day.endsAt)}.`);
    } else {
      add(`No goal yet. Start a ✦ New Game with ${name} to set one.`);
    }
    if (settings.missions && person.missions) {
      add(`This week's missions, due ${people.formatDay(person.missions.dueAt)}: ${person.missions.items.map((mission) => mission.text).join(" · ")}.`);
    }
    if (timeUp) {
      add(`To keep going, start a ✦ New Game with ${name}.`, NEUTRAL, "timeUp");
      return lines;
    }
    if (person.history.length === 0) add(`To begin your story, count your first chat with ${name} on the 💬 Analyzer.`);
    else add(`To go on with your story, count your next chat with ${name} on the 💬 Analyzer.`);
    // The story ends on a reflective choice (phase 5; the design's 7.4). The scene shows the answers.
    add(FOCUS_QUESTION, NEUTRAL, "focus");
    return lines;
  }

  // --- Dialogue choices (phase 5; the design's 7.4) ---
  // "What would you like to focus on next?": four answers, each a suggestion with an optional note from
  // their last measured chat, and a mission it can become. A suggestion only: it's not saved, it's not
  // part of the story, and nothing is ever sent (Lanqi's choices, 2026-11-25).
  const FOCUS_QUESTION = "What would you like to focus on next?";
  const FOCUS_CHOICES = [
    {
      id: "interests",
      label: "Learn more about their interests",
      suggestion: (name) => `Ask ${name} an open question about something they like, and follow up on what they say.`,
      mission: (name) => `Ask ${name} about something they like`,
      note: (name, stats) =>
        stats.engagement >= 60 ? `Engagement was ${stats.engagement} last time: ${name} answers when asked.` : `Engagement was ${stats.engagement} last time: an open question gives ${name} more to answer than a yes or no.`,
    },
    {
      id: "share",
      label: "Share something about yourself",
      suggestion: (name) => `Tell ${name} something about your day, or something you care about.`,
      mission: (name) => `Tell ${name} something about yourself`,
      note: (name, stats) =>
        stats.reciprocity < 50 ? `Reciprocity was ${stats.reciprocity} last time: sharing a bit more can even it out.` : `Reciprocity was ${stats.reciprocity} last time: you already share the talking well.`,
    },
    {
      id: "continue",
      label: "Continue an existing topic",
      suggestion: (name) => `Pick up something from your last chat with ${name} instead of starting fresh.`,
      mission: (name) => `Bring up something from your last chat with ${name}`,
      // This one goes by the last chat's date, not its stats.
      note: null,
    },
    {
      id: "space",
      label: "Give the conversation some space",
      suggestion: (name) => `There's no need to text right away. Let ${name} reach out, and count the next chat when it comes.`,
      mission: (name) => `Give ${name} some space and let them text first`,
      note: (name, stats) => (stats.momentum !== null && stats.momentum < 50 ? `Momentum was ${stats.momentum} last time: a little space is fine, and one quiet chat isn't the whole story.` : ""),
    },
  ];

  // The answer `id` for this person: { label, text, mission }. `text` is the suggestion, plus a note
  // from their last measured chat (or, to continue a topic, the last chat's date) when there is one.
  function focusSuggestion(person, id) {
    const choice = FOCUS_CHOICES.find((each) => each.id === id);
    const last = person.history[person.history.length - 1];
    const { latest } = global.ChatGameProgress.latestStats(person);
    let note = "";
    if (choice.note === null) note = last ? `Your last counted chat was on ${global.ChatPeople.formatDay(last.countedAt)}.` : "";
    else if (latest) note = choice.note(person.name, latest.stats);
    return { label: choice.label, text: [choice.suggestion(person.name), note].filter(Boolean).join(" "), mission: choice.mission(person.name) };
  }

  // The line for when the current goal was set: a New Game, or a goal set under a rating.
  // `event: "newGame"` lets the scene open right at it. Difficulty and length are only named off their defaults.
  function newGameLines(person) {
    const people = global.ChatPeople;
    const words = WORDS[person.kind] || WORDS.crush;
    const label = `New game · ${people.formatDay(person.goalSetAt)}`;
    const difficulty = people.difficulties.find((choice) => choice.id === person.difficulty);
    const onDifficulty = person.difficulty === people.DEFAULT_DIFFICULTY ? "" : `, on ${difficulty.label}`;
    const duration = people.durations.find((choice) => choice.id === person.duration);
    const forDuration = person.endsAt ? `, for ${duration.label.toLowerCase()} (until ${people.formatDay(person.endsAt)})` : "";
    return [{ label, text: `✦ A new game begins with ${person.name}, your ${words.title}${onDifficulty}${forDuration}. Your goal: ${person.goal}.`, mood: NEUTRAL, event: "newGame", memory: { title: "A New Goal" } }];
  }

  // Every line of the person's story, in the order things happened: { label, text, mood, event? }.
  // `settings` are the Game settings; with missions or achievements off, their lines are left out.
  // `now` decides whether a game with an end is still on.
  function storyFor(person, settings, now = new Date()) {
    const parts = person.history.map((entry, index) => ({ at: entry.countedAt, lines: chapterLines(person, index, settings) }));
    // Goals set before 2026-11-23 have no date, so they can't be placed and get no line.
    if (person.goal && person.goalSetAt) parts.push({ at: person.goalSetAt, lines: newGameLines(person) });
    if (settings.missions) {
      person.missionLog.filter((mission) => mission.byYou).forEach((mission) => parts.push({ at: mission.checkedAt, lines: ownMissionLines(person, mission, settings) }));
    }
    // Sorting keeps ties in order, so a goal set the moment a chat was counted comes after that chat.
    parts.sort((first, second) => new Date(first.at) - new Date(second.at));

    // A new relationship level goes at the end of the moment that reached it, since that moment's
    // badges and missions add to it too.
    let levelSoFar = 1;
    parts.forEach((part) => {
      const { level, stage } = global.ChatGameProgress.levelFor(person, part.at);
      if (level > levelSoFar) part.lines.push({ label: part.lines[0].label, text: `⬆️ Level ${level}: ${stage}!`, mood: GOOD, memory: { title: `A New Stage: ${stage}` } });
      levelSoFar = Math.max(levelSoFar, level);
    });
    return [...parts.flatMap((part) => part.lines), ...endingLines(person, settings, now)];
  }

  global.ChatGameNarrative = { GOOD, BAD, NEUTRAL, FOCUS_CHOICES, storyFor, focusSuggestion };
})(window);
