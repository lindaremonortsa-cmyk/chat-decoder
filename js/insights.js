// Higher-level reads built on ChatAnalyzer results: a rating for a one-on-one
// chat (including how much the other person seems to like you), and a
// Wrapped-style role for each member of a group chat.
(function (global) {
  "use strict";

  const LEFT_ON_READ_MINUTES = 3 * 60;
  const FEW_MESSAGES = 10;

  // Scoring weights for a one-on-one chat. Scores run from 0 to 100.
  const STRONG_SCORE = 65;
  const GOOD_SCORE = 50;
  const FRIENDLY_SCORE = 40;
  const LUKEWARM_SCORE = 30;
  // An effort gap bigger than this makes the chat "one-sided".
  const ONE_SIDED_GAP = 20;
  // An effort gap up to this size is normal; beyond it, the rating drops.
  const ALLOWED_EFFORT_GAP = 10;
  const IMBALANCE_PENALTY_PER_POINT = 0.5;
  const UNANSWERED_QUESTION_PENALTY = 5;
  const MAX_UNANSWERED_PENALTY = 20;
  // Their messages count as "about as long as yours" at this fraction of your length or more.
  const SIMILAR_LENGTH_RATIO = 0.8;
  const FAST_REPLY_MINUTES = 10;
  const SLOW_REPLY_MINUTES = 2 * 60;

  const EMOJI_PATTERN = /\p{Extended_Pictographic}/gu;

  // Back-to-back messages from the same sender, grouped together.
  function toRuns(messages) {
    const runs = [];
    messages.forEach((message) => {
      const lastRun = runs[runs.length - 1];
      if (lastRun && lastRun.sender === message.sender) {
        lastRun.messages.push(message);
      } else {
        runs.push({ sender: message.sender, messages: [message] });
      }
    });
    return runs;
  }

  // A question is "left on read" when the next reply from someone else takes
  // longer than LEFT_ON_READ_MINUTES. A question at the very end of the chat is
  // still waiting for an answer, so it isn't counted.
  function countUnansweredQuestions(messages) {
    const counts = new Map();
    const runs = toRuns(messages);
    runs.forEach((run, index) => {
      const lastQuestion = [...run.messages].reverse().find((message) => message.isQuestion);
      const nextRun = runs[index + 1];
      if (!lastQuestion || !nextRun) return;

      const entry = counts.get(run.sender) || { asked: 0, unanswered: 0, leftOnRead: [] };
      entry.asked++;
      const reply = nextRun.messages[0];
      const waitMinutes = lastQuestion.time && reply.time ? (reply.time - lastQuestion.time) / 60000 : null;
      if (waitMinutes !== null && waitMinutes > LEFT_ON_READ_MINUTES) {
        entry.unanswered++;
        entry.leftOnRead.push({ ...lastQuestion, note: `Answered ${global.ChatAnalyzer.formatDuration(waitMinutes)} later` });
      }
      counts.set(run.sender, entry);
    });
    return counts;
  }

  // Credits a laugh ("lol", "😂", ...) to whoever sent the messages just before it.
  function countLaughsReceived(messages) {
    const counts = new Map();
    const runs = toRuns(messages);
    runs.forEach((run, index) => {
      if (index === 0 || !run.messages.some((message) => message.laughs)) return;
      const funnyPerson = runs[index - 1].sender;
      counts.set(funnyPerson, (counts.get(funnyPerson) || 0) + 1);
    });
    return counts;
  }

  function clampScore(value) {
    return Math.round(Math.max(0, Math.min(100, value)));
  }

  function plural(count, singular, pluralForm = singular + "s") {
    return `${count} ${count === 1 ? singular : pluralForm}`;
  }

  function relationshipLabel(rating, myScore, theirScore) {
    if (myScore - theirScore > ONE_SIDED_GAP) return "😬 One-sided: you're carrying this chat";
    if (theirScore - myScore > ONE_SIDED_GAP) return "👀 They're putting in more than you are";
    if (rating >= STRONG_SCORE) return "🔥 Strong mutual vibes";
    if (rating >= GOOD_SCORE) return "😊 Good two-way connection";
    if (rating >= FRIENDLY_SCORE) return "🙂 Friendly, nothing special yet";
    return "🥶 Pretty cold right now";
  }

  // The same scores read differently for a crush and a friend. Each list follows the score bands
  // strong, good, friendly, lukewarm and lower (see likingBand).
  const WORDS = {
    crush: {
      likingHeading: (name) => `How much ${name} likes you`,
      likingLabels: ["Seems really into you", "Seems to like you", "Friendly, hard to tell", "Lukewarm", "Not showing much interest"],
      likingSentences: ["seems really into you", "seems to like you", "is friendly, but it's hard to tell yet", "seems lukewarm", "isn't showing much interest"],
      saidNice: "Said something sweet",
      saidNicePhrase: "said something sweet",
      niceBackTip: "They're open with you: say something sweet back.",
      defaultTip: "Keep the chat going, and try suggesting a plan to meet up.",
    },
    friend: {
      likingHeading: (name) => `How close ${name} is to you`,
      likingLabels: ["Really close", "Good friends", "Friendly", "Drifting apart", "Not very close right now"],
      likingSentences: ["feels really close to you", "feels like a good friend", "is friendly", "seems to be drifting apart", "doesn't feel very close right now"],
      saidNice: "Said something kind",
      saidNicePhrase: "said something kind",
      niceBackTip: "They're open with you: tell them you appreciate them too.",
      defaultTip: "Keep the chat going, and try suggesting something to do together.",
    },
  };
  const DEFAULT_KIND = "crush";

  function wordsFor(kind) {
    return WORDS[kind] || WORDS[DEFAULT_KIND];
  }

  // 0 for the strongest band up to 4 for the lowest.
  function likingBand(score) {
    if (score >= STRONG_SCORE) return 0;
    if (score >= GOOD_SCORE) return 1;
    if (score >= FRIENDLY_SCORE) return 2;
    if (score >= LUKEWARM_SCORE) return 3;
    return 4;
  }

  // For a chat between exactly two people. Returns null otherwise.
  // `kind` ("crush" or "friend") only changes the wording, never the scores.
  function rateRelationship(analysis, myName, kind = DEFAULT_KIND) {
    const words = wordsFor(kind);
    const me = analysis.people.find((person) => person.name === myName);
    const others = analysis.people.filter((person) => person.name !== myName);
    if (!me || others.length !== 1) return null;
    const them = others[0];

    const myQuestions = countUnansweredQuestions(analysis.messages).get(myName) || { asked: 0, unanswered: 0, leftOnRead: [] };
    const laughsFromThem = countLaughsReceived(analysis.messages).get(myName) || 0;
    const theirMessages = analysis.messages.filter((message) => message.sender === them.name);
    const theirMessagesWhere = (property) => theirMessages.filter((message) => message[property]);
    const withReplyTime = (message) => ({
      ...message,
      note: `Replied after ${global.ChatAnalyzer.formatDuration(message.replyMinutes)}`,
    });

    // Two people who both put in effort score high; a big gap between them pulls the rating down.
    const mutualEffort = (me.score + them.score) / 2;
    const imbalancePenalty = Math.max(0, Math.abs(me.score - them.score) - ALLOWED_EFFORT_GAP) * IMBALANCE_PENALTY_PER_POINT;
    const rating = clampScore(mutualEffort - imbalancePenalty);
    const unansweredPenalty = Math.min(MAX_UNANSWERED_PENALTY, myQuestions.unanswered * UNANSWERED_QUESTION_PENALTY);
    const likingScore = clampScore(them.score - unansweredPenalty);

    // Each reason says what was seen (text), what it means, how much it matters
    // (importance, 1-5), and the messages it's based on (evidence).
    const reasons = [];
    const add = (id, kind, importance, text, meaning, evidence = []) => reasons.push({ id, kind, importance, text, meaning, evidence });
    const conversations = me.initiations + them.initiations;
    if (conversations > 1) {
      const theyReachOut = them.initiations >= me.initiations;
      add(
        "startedChats",
        theyReachOut ? "good" : "bad",
        4,
        `Started ${them.initiations} of ${conversations} conversations`,
        theyReachOut
          ? "They reach out on their own, not only when you text first. That's one of the clearest signs someone wants to talk to you."
          : "You're usually the one who reaches out. Try giving it a little time and see whether they text first.",
        theirMessagesWhere("startsConversation")
      );
    }
    if (them.questions > 0) {
      add("asksQuestions", "good", 3, `Asked you ${plural(them.questions, "question")}`, "Questions mean they're curious about you and want the conversation to keep going.", theirMessagesWhere("isQuestion"));
    } else {
      add("noQuestions", "bad", 3, "Hasn't asked you any questions", "Without questions from them, keeping the conversation alive is all on you.");
    }
    if (them.plans > 0) {
      add("plans", "good", 5, `Suggested plans ${plural(them.plans, "time")}`, "Wanting to meet up means they want time with you outside the chat. That's a strong sign.", theirMessagesWhere("makesPlans"));
    }
    if (them.affection > 0) {
      add("affection", "good", 5, `${words.saidNice} ${plural(them.affection, "time")}`, "Compliments and sweet words are a direct sign they feel warmly toward you.", theirMessagesWhere("showsAffection"));
    }
    if (laughsFromThem > 0) {
      const laughsAtMe = theirMessages.filter((message) => message.laughs && analysis.messages[message.index - 1]?.sender === myName);
      add("laughs", "good", 2, `Laughed at your messages ${plural(laughsFromThem, "time")}`, "They enjoy your humor, and people laugh more with people they like.", laughsAtMe);
    }
    // Each sticker or picture opens with why it was read that way.
    const withImageReading = (message) => ({ ...message, note: message.imageReading.explanation });
    if (them.warmImages > 0) {
      add(
        "warmImages",
        "good",
        2,
        `Sent ${plural(them.warmImages, "sticker or picture", "stickers or pictures")} that read as warm`,
        "Judged by the description typed for each one and the text right next to it, not just because it was sent.",
        theirMessagesWhere("isWarmImage").map(withImageReading)
      );
    }
    if (them.dryImages > 0) {
      add(
        "dryImages",
        "bad",
        2,
        `Sent ${plural(them.dryImages, "sticker or picture", "stickers or pictures")} that read as dry`,
        "A sticker on its own as the whole answer to a question, or next to a dry reply, works like a one-word answer.",
        theirMessagesWhere("isDryImage").map(withImageReading)
      );
    }
    if (them.sharedMedia > 0) {
      add(
        "media",
        "good",
        2,
        `Shared ${plural(them.sharedMedia, "video or voice message", "videos or voice messages")}`,
        "Sending videos or voice messages means they want to show you their day, not just answer you.",
        theirMessagesWhere("isSharedMedia")
      );
    }
    if (them.doubleTexts > 0) {
      add("doubleTexts", "good", 2, `Double-texted you ${plural(them.doubleTexts, "time")}`, "Texting again before you replied means you were on their mind.", theirMessagesWhere("isDoubleText"));
    }
    if (them.averageWords >= me.averageWords * SIMILAR_LENGTH_RATIO) {
      add("similarLength", "good", 2, "Writes messages about as long as yours", "They put about as much into each message as you do.");
    } else {
      add(
        "shorterMessages",
        "bad",
        2,
        `Writes shorter messages than you (${them.averageWords.toFixed(1)} vs ${me.averageWords.toFixed(1)} words)`,
        "Short messages can just mean busy, but if it keeps up, they may be less invested than you."
      );
    }
    if (them.medianReplyMinutes !== null) {
      const typical = global.ChatAnalyzer.formatDuration(them.medianReplyMinutes);
      const theirReplies = theirMessages.filter((message) => message.replyMinutes !== null);
      if (them.medianReplyMinutes <= FAST_REPLY_MINUTES) {
        add("fastReplies", "good", 3, `Usually replies fast (${typical})`, "Quick replies mean you're a priority when your message pops up.", theirReplies.map(withReplyTime));
      } else if (them.medianReplyMinutes >= SLOW_REPLY_MINUTES) {
        add(
          "slowReplies",
          "bad",
          3,
          `Usually slow to reply (${typical})`,
          "Slow replies can be a busy schedule, but together with other signs they can mean lower interest.",
          theirReplies.filter((message) => message.replyMinutes >= SLOW_REPLY_MINUTES).map(withReplyTime)
        );
      }
    }
    if (myQuestions.unanswered > 0) {
      add(
        "leftOnRead",
        "bad",
        4,
        `Left ${myQuestions.unanswered} of your ${plural(myQuestions.asked, "question")} on read for 3+ hours`,
        "Long silences after your questions can mean they were busy, or that they're not as engaged as you are.",
        myQuestions.leftOnRead
      );
    }
    if (them.dryReplies > 0) {
      add("dryReplies", "bad", 3, `Sent ${plural(them.dryReplies, "dry reply", "dry replies")}`, "One-word replies like \"ok\" or \"k\" close a conversation instead of building it.", theirMessagesWhere("isDry"));
    }
    if (them.noncommittal > 0) {
      add("noncommittal", "bad", 4, `Gave ${plural(them.noncommittal, "noncommittal answer")}`, "\"Maybe\" or \"we'll see\" about plans is often a soft no.", theirMessagesWhere("noncommittal"));
    }
    reasons.sort((first, second) => second.importance - first.importance);

    return {
      them: them.name,
      kind: WORDS[kind] ? kind : DEFAULT_KIND,
      likingHeading: words.likingHeading(them.name),
      rating,
      label: relationshipLabel(rating, me.score, them.score),
      liking: { score: likingScore, label: words.likingLabels[likingBand(likingScore)] },
      reasons,
      // Raw counts behind the reasons, for quest progress (js/people.js).
      signals: {
        plans: them.plans,
        affection: them.affection,
        theyStartedMore: conversations > 1 && them.initiations > me.initiations,
        leftOnRead: myQuestions.unanswered,
        noncommittal: them.noncommittal,
        dryReplies: them.dryReplies,
        // For weekly missions (js/people.js), which also check what you did.
        iStartedMore: conversations > 1 && me.initiations > them.initiations,
        theyAsked: them.questions,
        laughs: laughsFromThem,
        myPlans: me.plans,
        mySweetWords: me.affection,
      },
      fewMessages: analysis.messages.length < FEW_MESSAGES,
      indicators: chatIndicators(analysis, me, them),
    };
  }

  // Numbers kept in a saved result so two saves can be compared later: each side's counts and
  // warmth, and when the chat itself ran (which can differ from when it was saved).
  function chatIndicators(analysis, me, them) {
    const person = ({ messages, initiations, questions, warmth }) => ({ messages, initiations, questions, warmth });
    const times = analysis.messages.map((message) => message.time).filter(Boolean);
    let chatStart = null;
    let chatEnd = null;
    let messagesPerDay = null;
    if (times.length > 0) {
      const first = Math.min(...times);
      const last = Math.max(...times);
      chatStart = new Date(first).toISOString();
      chatEnd = new Date(last).toISOString();
      const days = Math.max(1, (last - first) / (24 * 60 * 60 * 1000));
      messagesPerDay = Math.round((analysis.messages.length / days) * 10) / 10;
    }
    return { them: person(them), me: person(me), chatStart, chatEnd, messagesPerDay };
  }

  // How each reason reads inside a summary sentence. Good ones follow "They …"; bad ones are whole clauses after "But …".
  const GOOD_PHRASES = {
    startedChats: "started most of your conversations",
    asksQuestions: "asked you questions",
    plans: "suggested plans",
    laughs: "laughed at your messages",
    warmImages: "sent stickers or pictures that read as warm",
    media: "shared videos or voice messages",
    doubleTexts: "double-texted you",
    similarLength: "wrote about as much as you",
    fastReplies: "replied fast",
  };
  const BAD_PHRASES = {
    startedChats: "you started most of the conversations",
    noQuestions: "they didn't ask you any questions",
    shorterMessages: "their messages were shorter than yours",
    slowReplies: "they were slow to reply",
    leftOnRead: "they left a question of yours on read",
    dryReplies: "they sent some dry replies",
    noncommittal: "they answered plans with a \"maybe\"",
  };
  // Advice for the most fixable bad sign first; with no bad signs, advice that builds on the best good sign.
  // A null tip is one whose words depend on crush or friend (see WORDS).
  const BAD_SIGN_TIPS = [
    ["noncommittal", "Give it a few days and see if they bring up plans themselves, instead of asking again."],
    ["leftOnRead", "Ask one question at a time and give them room to answer before sending more."],
    ["startedChats", "Wait a little before texting first, and see whether they reach out."],
    ["noQuestions", "Share something about yourself instead of asking more questions, and see if they ask back."],
    ["dryReplies", "Send something easy and fun to answer, like a photo or a quick story, rather than a yes/no question."],
    ["slowReplies", "Match their pace instead of replying instantly."],
    ["shorterMessages", "Keep your messages a bit shorter, closer to their length."],
  ];
  const GOOD_SIGN_TIPS = [
    ["plans", "They want to meet up, so lock in a day and time."],
    ["affection", null],
    ["startedChats", "They keep reaching out, so it's a good moment to suggest a plan."],
  ];
  const SUMMARY_SIGNS_SHOWN = 2;

  function joinWithAnd(phrases) {
    return phrases.length <= 1 ? phrases.join("") : `${phrases.slice(0, -1).join(", ")} and ${phrases[phrases.length - 1]}`;
  }

  // A few plain sentences about a rateRelationship result: how it went, what to watch, what to do next time.
  function summarizeChat(result) {
    const words = wordsFor(result.kind);
    const goodPhrases = { ...GOOD_PHRASES, affection: words.saidNicePhrase };
    const phrasesFor = (kind, table, compare) =>
      result.reasons
        .filter((reason) => reason.kind === kind && table[reason.id])
        .sort(compare)
        .slice(0, SUMMARY_SIGNS_SHOWN)
        .map((reason) => table[reason.id]);
    const good = phrasesFor("good", goodPhrases, (first, second) => second.importance - first.importance);
    // Bad signs in the same order as the advice, so the sign "Next time" is about is always mentioned.
    const tipRank = (reason) => BAD_SIGN_TIPS.findIndex(([id]) => id === reason.id);
    const bad = phrasesFor("bad", BAD_PHRASES, (first, second) => tipRank(first) - tipRank(second));
    const signs = good.length > 0 ? `They ${joinWithAnd(good)}.` : "They didn't show clear signs of interest in this chat.";
    const has = (kind, id) => result.reasons.some((reason) => reason.kind === kind && reason.id === id);
    const badTip = BAD_SIGN_TIPS.find(([id]) => has("bad", id));
    const goodTip = GOOD_SIGN_TIPS.find(([id]) => has("good", id));
    const tip = badTip ? badTip[1] : goodTip ? goodTip[1] || words.niceBackTip : words.defaultTip;
    return {
      overall: `${result.them} ${words.likingSentences[likingBand(result.liking.score)]} (${result.liking.score}/100). ${signs}`,
      watchOut: bad.length > 0 ? `But ${joinWithAnd(bad)}.` : null,
      nextTime: tip,
    };
  }

  // A plain-text version of a rateRelationship result, for pasting into a message or a note.
  function formatRelationshipReport(result) {
    const summary = summarizeChat(result);
    const lines = [
      `Chat with ${result.them}`,
      `Rating: ${result.rating}/100 · ${result.label}`,
      `${result.likingHeading}: ${result.liking.score}/100 · ${result.liking.label}`,
      "",
      "In short",
      summary.overall,
      ...(summary.watchOut ? [summary.watchOut] : []),
      `Next time: ${summary.nextTime}`,
    ];
    const addSection = (heading, kind, icon) => {
      const matching = result.reasons.filter((reason) => reason.kind === kind);
      if (matching.length === 0) return;
      lines.push("", heading, ...matching.map((reason) => `${icon} ${reason.text}`));
    };
    addSection("Good signs", "good", "✅");
    addSection("Watch out for", "bad", "⚠️");
    if (result.fewMessages) lines.push("", "Only a few messages were read, so this is a rough guess.");
    return lines.join("\n");
  }

  // The same result as JSON, for saving to a file and comparing later. Only the
  // summary is kept, not the messages themselves.
  function relationshipReportJson(result, savedAt = new Date()) {
    const report = {
      savedAt: savedAt.toISOString(),
      scoringVersion: global.ChatAnalyzer.SCORING_VERSION,
      chatWith: result.them,
      rating: result.rating,
      label: result.label,
      liking: { score: result.liking.score, label: result.liking.label },
      reasons: result.reasons.map(({ kind, importance, text, meaning }) => ({ kind, importance, text, meaning })),
      fewMessages: result.fewMessages,
      indicators: result.indicators,
    };
    return JSON.stringify(report, null, 2);
  }

  // Each role goes to the person with the highest value, if they meet the minimum.
  // Order matters: a person's first role is their headline title.
  const ROLE_DEFINITIONS = [
    {
      emoji: "🎤",
      title: "The Main Character",
      value: (person, group) => person.messages / group.totalMessages,
      qualifies: (share, person, group) => person.messages >= 3 && share >= 1.3 / group.size,
      reason: (share) => `Sent ${Math.round(share * 100)}% of all messages`,
    },
    {
      emoji: "😂",
      title: "The Comedian",
      value: (person, group) => group.laughsReceived.get(person.name) || 0,
      qualifies: (laughs) => laughs >= 2,
      reason: (laughs) => `Made the group laugh ${plural(laughs, "time")}`,
    },
    {
      emoji: "📅",
      title: "The Planner",
      value: (person) => person.plans,
      qualifies: (plans) => plans >= 2,
      reason: (plans) => `Suggested plans ${plural(plans, "time")}`,
    },
    {
      emoji: "📣",
      title: "The Conversation Starter",
      value: (person) => person.initiations,
      qualifies: (starts) => starts >= 2,
      reason: (starts) => `Started ${plural(starts, "conversation")}`,
    },
    {
      emoji: "🎉",
      title: "The Hype Person",
      value: (person) => (person.enthusiasm + person.emojis) / Math.max(person.messages, 1),
      qualifies: (rate, person) => person.messages >= 3 && rate >= 0.3,
      reason: () => "Brings the most emojis and !!! energy",
    },
    {
      emoji: "🤔",
      title: "The Curious One",
      value: (person) => person.questions,
      qualifies: (questions) => questions >= 3,
      reason: (questions) => `Asked ${plural(questions, "question")}`,
    },
    {
      emoji: "💖",
      title: "The Sweetheart",
      value: (person) => person.affection,
      qualifies: (affection) => affection >= 2,
      reason: (affection) => `Said something sweet ${plural(affection, "time")}`,
    },
  ];

  const LURKER = { emoji: "👀", title: "The Lurker" };
  const REGULAR = { emoji: "🙂", title: "The Regular" };

  function assignGroupRoles(analysis) {
    const group = {
      size: analysis.people.length,
      totalMessages: Math.max(analysis.messages.length, 1),
      laughsReceived: countLaughsReceived(analysis.messages),
    };
    const rolesByName = new Map(analysis.people.map((person) => [person.name, []]));

    ROLE_DEFINITIONS.forEach((role) => {
      let winner = null;
      let bestValue = -Infinity;
      analysis.people.forEach((person) => {
        const value = role.value(person, group);
        if (value > bestValue && role.qualifies(value, person, group)) {
          winner = person;
          bestValue = value;
        }
      });
      if (winner) {
        rolesByName.get(winner.name).push({ emoji: role.emoji, title: role.title, reason: role.reason(bestValue) });
      }
    });

    return [...analysis.people]
      .sort((first, second) => second.messages - first.messages)
      .map((person) => {
        const roles = rolesByName.get(person.name);
        if (roles.length === 0) {
          const share = person.messages / group.totalMessages;
          const quiet = share < 0.5 / group.size;
          const fallback = quiet ? LURKER : REGULAR;
          roles.push({
            ...fallback,
            reason: quiet ? `Only sent ${plural(person.messages, "message")}, but they're watching` : "Shows up and keeps the chat going",
          });
        }
        return { name: person.name, messages: person.messages, roles };
      });
  }

  function groupHighlights(analysis) {
    const highlights = [];
    const totalMessages = Math.max(analysis.messages.length, 1);
    const topTalker = [...analysis.people].sort((first, second) => second.messages - first.messages)[0];
    highlights.push({
      label: "Talks the most",
      value: `${topTalker.name} (${Math.round((topTalker.messages / totalMessages) * 100)}% of messages)`,
    });

    const laughs = [...countLaughsReceived(analysis.messages)].sort((first, second) => second[1] - first[1]);
    if (laughs.length > 0) {
      highlights.push({ label: "Funniest", value: `${laughs[0][0]} (${plural(laughs[0][1], "laugh")})` });
    }

    const emojiCounts = new Map();
    analysis.messages.forEach((message) => {
      if (message.isMedia) return;
      (message.text.match(EMOJI_PATTERN) || []).forEach((emoji) => emojiCounts.set(emoji, (emojiCounts.get(emoji) || 0) + 1));
    });
    const topEmoji = [...emojiCounts].sort((first, second) => second[1] - first[1])[0];
    if (topEmoji) {
      highlights.push({ label: "Most-used emoji", value: `${topEmoji[0]} (${plural(topEmoji[1], "time")})` });
    }

    if (analysis.hasTimes) {
      const hourCounts = new Array(24).fill(0);
      analysis.messages.forEach((message) => message.time && hourCounts[message.time.getHours()]++);
      const busiestHour = hourCounts.indexOf(Math.max(...hourCounts));
      const hourText = new Date(2000, 0, 1, busiestHour).toLocaleTimeString([], { hour: "numeric" });
      highlights.push({ label: "Busiest hour", value: hourText });
    }
    return highlights;
  }

  // In a group chat, rates each other member the way a one-on-one chat is rated, using only the
  // messages between you and them, so it reads as "how this person is with you".
  // Returns [{ name, result }], most into you first; result is null if one of you never wrote.
  function rateGroupMembers(analysis, myName) {
    return analysis.people
      .filter((person) => person.name !== myName)
      .map((person) => {
        const ourMessages = analysis.messages.filter((message) => message.sender === myName || message.sender === person.name);
        const result = rateRelationship(global.ChatAnalyzer.analyzeConversation(ourMessages), myName);
        return { name: person.name, result };
      })
      .sort((first, second) => (second.result ? second.result.liking.score : -1) - (first.result ? first.result.liking.score : -1));
  }

  const api = { rateRelationship, summarizeChat, formatRelationshipReport, relationshipReportJson, rateGroupMembers, assignGroupRoles, groupHighlights, countUnansweredQuestions, countLaughsReceived };
  global.ChatInsights = api;
  if (typeof module !== "undefined") {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
