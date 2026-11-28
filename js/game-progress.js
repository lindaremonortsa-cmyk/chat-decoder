// Game mode's progression (phase 3 of docs/game-mode-spec.md, section 5): four stats measured from each
// counted chat, using only what the analyzer already found in it. They're kept with the chat in My
// people and shown in the story's 📊 Stats window, and a relationship level built from them. Neither
// changes the "likes you" score.
// Closeness and Trust need knowing what was shared, which rules can't read yet, so they aren't measured.
(function (global) {
  "use strict";

  // Fewer of their messages than this, and a chat is too short to tell anything (the design's
  // "do not fabricate progress when there is insufficient data").
  const MIN_THEIR_MESSAGES = 3;
  // How sure a stat is, by how many of their messages there were to go on.
  const MEDIUM_CONFIDENCE_FROM = 10;
  const HIGH_CONFIDENCE_FROM = 30;
  // Engagement: asking one question per this many of their messages counts as fully engaged.
  const MESSAGES_PER_QUESTION = 5;
  // Momentum: each point the score moved since the last chat moves Momentum this much from 50.
  const MOMENTUM_PER_POINT = 2.5;

  // The stats, in the order they're shown. `about` says how each is worked out, in plain words.
  const STATS = [
    { id: "warmth", label: "Warmth", about: "How many of their messages were warm: laughs, plans, sweet words, excitement, emoji." },
    { id: "reciprocity", label: "Reciprocity", about: "How evenly you both shared the messages, the conversation starts and the questions." },
    { id: "engagement", label: "Engagement", about: "How much they put in: few dry replies, and asking you things." },
    { id: "momentum", label: "Momentum", about: "Which way their score went since your last counted chat. 50 is no change." },
  ];
  const UNMEASURED = [
    { id: "closeness", label: "Closeness" },
    { id: "trust", label: "Trust" },
  ];

  function clamp(value, low, high) {
    return Math.min(high, Math.max(low, value));
  }

  // 100 when two counts are equal, lower as they drift apart; null with fewer than 2 between you,
  // since one conversation start or one question isn't a pattern.
  function balance(mine, theirs) {
    if (mine + theirs < 2) return null;
    return (100 * Math.min(mine, theirs)) / Math.max(mine, theirs);
  }

  function confidenceFor(theirMessages) {
    if (theirMessages >= HIGH_CONFIDENCE_FROM) return "high";
    if (theirMessages >= MEDIUM_CONFIDENCE_FROM) return "medium";
    return "low";
  }

  // The stats for one counted chat, from its rating (js/insights.js) and the score of the chat
  // counted before it (null for the first). Null if the rating has no counts to go on.
  function statsFor(result, previousLiking) {
    const counts = result.indicators;
    if (!counts) return null;
    const { me, them } = counts;
    if (them.messages < MIN_THEIR_MESSAGES) return { tooShort: true, theirMessages: them.messages };

    const balances = [balance(me.messages, them.messages), balance(me.initiations, them.initiations), balance(me.questions, them.questions)].filter(
      (value) => value !== null
    );
    const notDry = 1 - Math.min(them.messages, result.signals.dryReplies) / them.messages;
    const asking = Math.min(1, (them.questions * MESSAGES_PER_QUESTION) / them.messages);
    const liking = result.liking.score;
    return {
      warmth: them.warmth,
      reciprocity: Math.round(balances.reduce((sum, value) => sum + value, 0) / balances.length),
      engagement: Math.round(100 * (notDry + asking) / 2),
      momentum: previousLiking === null ? null : Math.round(clamp(50 + MOMENTUM_PER_POINT * (liking - previousLiking), 0, 100)),
      confidence: confidenceFor(them.messages),
      theirMessages: them.messages,
      // For the weekly challenge "Start one meaningful conversation" (js/game-challenges.js).
      youStarted: me.initiations > 0,
    };
  }

  // The newest counted chat with stats, and the one with stats before it (to show the change), or nulls.
  function latestStats(person) {
    const measured = person.history.filter((entry) => entry.stats && !entry.stats.tooShort);
    return { latest: measured[measured.length - 1] || null, previous: measured[measured.length - 2] || null };
  }

  // --- Relationship level (section 5.2) ---
  // Relationship points (XP) come only from evidence: counted chats, badges, missions done and a goal
  // reached. They only add up, so a level never goes down (Lanqi's choice, 2026-11-23); a colder chat
  // just adds little. Every 100 XP is a level, and levels 1-7 are the stages (section 5.3).
  const XP_PER_LEVEL = 100;
  // A chat earns its score ÷ 5 (0-20), plus (Reciprocity + Engagement) ÷ 20 (0-10) when they were
  // measured, so a balanced, engaged chat counts more than a long one-sided one.
  const SCORE_XP_DIVISOR = 5;
  const STATS_XP_DIVISOR = 20;
  const BADGE_XP = 10;
  const MISSION_XP = 5;
  const GOAL_XP = 25;
  // Crushes get the design's romantic labels; friends get the general ones.
  const LEVEL_STAGES = {
    crush: ["Stranger", "Acquaintance", "Initial Interest", "Mutual Familiarity", "Developing Connection", "Emotional Closeness", "Established Relationship"],
    friend: ["Stranger", "Acquaintance", "Initial Connection", "Growing Familiarity", "Comfortable Interaction", "Close Connection", "Deep Relationship"],
  };

  function chatXp(entry) {
    if (entry.stats && entry.stats.tooShort) return 0;
    const fromScore = Math.round(entry.liking / SCORE_XP_DIVISOR);
    const fromStats = entry.stats ? Math.round((entry.stats.reciprocity + entry.stats.engagement) / STATS_XP_DIVISOR) : 0;
    return fromScore + fromStats;
  }

  // The level from what's saved for a person, counting what happened up to `upTo` (an ISO date), or
  // everything when it's null: { xp, level, stage, intoLevel, nextStage, sources }.
  // `sources` says where the XP came from: chats, badges, missions and goals reached, each { count, xp }.
  function levelFor(person, upTo = null) {
    const happened = (date) => upTo === null || (date && date <= upTo);
    const chats = person.history.filter((entry) => happened(entry.countedAt));
    const badges = Object.values(person.achievements || {}).filter(happened);
    const missions = (person.missionLog || []).filter((mission) => mission.done && happened(mission.checkedAt));
    // Every goal ever reached (kept across new games). One reached before its date was saved (null)
    // only counts in the overall level.
    const goals = (person.goalsReached || []).filter(happened);
    const sources = {
      chats: { count: chats.length, xp: chats.reduce((sum, entry) => sum + chatXp(entry), 0) },
      badges: { count: badges.length, xp: badges.length * BADGE_XP },
      missions: { count: missions.length, xp: missions.length * MISSION_XP },
      goals: { count: goals.length, xp: goals.length * GOAL_XP },
    };
    const xp = Object.values(sources).reduce((sum, source) => sum + source.xp, 0);
    const level = Math.floor(xp / XP_PER_LEVEL) + 1;
    const stages = LEVEL_STAGES[person.kind] || LEVEL_STAGES.crush;
    return {
      xp,
      level,
      // Past level 7 the stage stays the last one.
      stage: stages[Math.min(level, stages.length) - 1],
      intoLevel: xp % XP_PER_LEVEL,
      nextStage: level < stages.length ? stages[level] : null,
      sources,
    };
  }

  global.ChatGameProgress = { STATS, UNMEASURED, MIN_THEIR_MESSAGES, XP_PER_LEVEL, MISSION_XP, statsFor, latestStats, chatXp, levelFor };
})(window);
