// Rule-based analysis: looks at every message, then sums things up per person.
(function (global) {
  "use strict";

  // Saved with each result (Save as file), so a change in scores can be told apart from a change
  // in the rules. Raise it by one whenever a weight or rule below changes how scores come out.
  // Files saved before this existed have no version.
  // Version 2: stickers and pictures count warm or dry from what they show and what's around them.
  // Version 3: only the text right next to a picture counts, and starting a conversation with one isn't also warm.
  const SCORING_VERSION = 3;

  const SESSION_GAP_MINUTES = 6 * 60;
  const DOUBLE_TEXT_GAP_MINUTES = 30;
  const QUICK_REPLY_MINUTES = 5;
  const SLOW_REPLY_MINUTES = 3 * 60;

  // Weights for the 0-100 interest score (see scoreInterest).
  // How much each kind of effort counts toward a person's share; they add up to 1.
  const EFFORT_WEIGHTS = { words: 0.35, messages: 0.2, questions: 0.25, initiations: 0.2 };
  // Points for warm or dry messages, scaled by how often they happen per message.
  const WARMTH_POINTS = 40;
  const DRY_POINTS = 40;
  // Warmth stops adding points once half of someone's messages are warm.
  const MAX_WARMTH_RATE = 0.5;
  // A message with an emoji, or a shared video or voice message, is a small sign of warmth: each is
  // worth half a plan, laugh or compliment.
  const EMOJI_WARMTH_WEIGHT = 0.5;
  const SHARED_MEDIA_WARMTH_WEIGHT = 0.5;
  const SHARED_MEDIA_KINDS = new Set(["video", "voice"]);
  // A sticker, photo, screenshot or meme is worth half a warm message or half a dry reply, but only when
  // its typed description or the text right next to it says which (js/image-reading.js). Otherwise it's
  // worth nothing. Its tone doesn't change its effort: a dry meme can still be a real contribution.
  const IMAGE_SIGNAL_WEIGHT = 0.5;
  const IMAGE_MOODS = { warm: "Warm", dry: "Dry", upset: "Upset" };
  // Points added or removed for how fast someone usually replies.
  const SCORE_FAST_REPLY_MINUTES = 10;
  const SCORE_SLOW_REPLY_MINUTES = 2 * 60;
  const SCORE_VERY_SLOW_REPLY_MINUTES = 6 * 60;
  const FAST_REPLY_BONUS = 5;
  const SLOW_REPLY_PENALTY = 5;
  const VERY_SLOW_REPLY_PENALTY = 10;

  const DRY_REPLIES = new Set([
    "k", "kk", "ok", "okay", "okk", "ya", "ye", "yea", "yeah", "yep", "yup", "sure", "cool", "nice",
    "hm", "hmm", "mhm", "true", "fr", "same", "np", "ig", "idk", "oh", "ah", "wow",
    "not much", "nm", "nothing", "nothing much",
  ]);
  const POSITIVE_WORDS = new Set([
    "love", "lovely", "great", "awesome", "amazing", "cute", "fun", "happy", "glad", "excited", "yay",
    "perfect", "beautiful", "sweet", "thanks", "thank", "best", "miss", "adorable", "obsessed", "favorite",
  ]);
  const NEGATIVE_WORDS = new Set([
    "sad", "bad", "hate", "annoyed", "angry", "tired", "ugh", "boring", "upset", "mad", "worst",
    "sick", "stressed", "awful", "terrible", "exhausted", "crying", "lonely",
  ]);
  const PLAN_PATTERN =
    /\b(we should|let'?s|wanna|want to (go|grab|get|hang|come)|tomorrow|tonight|this weekend|(mon|tues|wednes|thurs|fri|satur|sun)day|next week|are you free|you free|hang ?out|grab (food|coffee|lunch|dinner|a drink|boba)|meet up|see you)\b/i;
  const AFFECTION_PATTERN =
    /\b(you('| a)?re (so |really )?(cute|funny|sweet|smart|pretty|beautiful|handsome|amazing|the best)|you look (so |really )?(cute|good|great|nice|pretty|beautiful|gorgeous|handsome|amazing|hot)|proud of you|miss(ed)? you|thinking (about|of) you|love you|ily)\b|❤|♥|🥰|😍|😘|💕|💖/i;
  const NONCOMMITTAL_PATTERN =
    /\b(maybe|kinda busy|pretty busy|i'?ll (let you know|see)|we'?ll see|not sure|probably not|depends|another time|some other time)\b/i;
  const CONVERSATION_OPENER = /^(hey+|hi+|hello|yo|good morning|gm|morning|omg|wait|guess what|so+)\b/i;
  const LAUGH_PATTERN = /\b(a?ha(ha)+h?|lo+l+|lmf?ao+|hehe+|rofl)\b|😂|🤣|😆/i;
  const ENTHUSIASM_PATTERN = /!{2,}|\b[a-z]*([a-z])\1{2,}[a-z]*\b/i;
  const EMOJI_PATTERN = /\p{Extended_Pictographic}/gu;
  // iPhones type curly apostrophes, which would otherwise hide "you’re" and "I’ll" from the patterns above.
  const CURLY_APOSTROPHE = /[’‘ʼ]/g;
  // A link's letters and symbols aren't words the person wrote: "?v=abc" isn't a question.
  const LINK_PATTERN = /\b(?:https?:\/\/|www\.)\S+/g;
  // Stretching these out means thinking or trailing off, not excitement like "yesss".
  const FILLER_WORD = /\b(h+m+|m+h*m+|u+m+|u+h+|e+r+m*|u+g+h+|z+|w{3,})\b/g;
  const NEGATIONS = new Set([
    "not", "never", "hardly", "don't", "dont", "didn't", "didnt", "doesn't", "doesnt", "isn't", "isnt", "wasn't",
    "wasnt", "aren't", "arent", "weren't", "werent", "won't", "wont", "can't", "cant", "ain't", "aint",
  ]);
  // "Isn't it great" and "don't you love this" mean the opposite of a real "not".
  const NOT_A_REAL_NEGATION_AFTER = new Set(["it", "you", "this"]);
  const ENDS_WITH_NEGATION = new RegExp(String.raw`(?:^|\s)(?:${[...NEGATIONS].join("|")})\s+(?:[\w']+\s+)?$`);

  // Chinese versions of the signals above. Chinese has no spaces between words, so these
  // match anywhere in the text instead of word by word. "Not" (不/没/别) right before a
  // feeling word cancels it, so 不喜欢 isn't positive.
  const CHINESE_CHARACTER = /\p{Script=Han}/gu;
  // Most Chinese words are one or two characters long.
  const CHINESE_CHARACTERS_PER_WORD = 2;
  // 呵呵 reads as cold or sarcastic in Chinese chats, so it's a dry reply rather than a laugh.
  const CHINESE_DRY_REPLIES = new Set([
    "嗯", "嗯嗯", "嗯嗯嗯", "嗯呢", "哦", "哦哦", "哦哦哦", "噢", "喔", "好", "好的", "好吧", "行", "行吧", "可以", "是", "是的",
    "对", "对啊", "呵呵", "知道了", "随便", "都行", "没事", "还好", "还行", "没什么", "收到", "嗯好",
  ]);
  const CHINESE_POSITIVE_WORDS =
    /(?<![不没别]|不太|不怎么|不是很|没那么|没有很)(喜欢|开心|高兴|快乐|好玩|好看|可爱|棒|厉害|完美|期待|谢谢|感谢|太好了|幸福|好吃|有意思|有趣|爱)/g;
  // 麻烦 alone is often polite ("麻烦你了" means "thanks for the trouble"), so it doesn't count as 烦.
  const CHINESE_NEGATIVE_WORDS =
    /(?<![不没别])(难过|伤心|讨厌|生气|(?<!麻)烦|累|无聊|郁闷|难受|崩溃|哭|焦虑|压力大|失望|孤独|寂寞|不太开心|不开心|不太高兴|不高兴|不太舒服|不舒服|气死)/g;
  const CHINESE_QUESTION_PATTERN =
    /[吗嘛][\s!！~～。.，,]*$|为什么|怎么|是不是|有没有|要不要|好不好|能不能|可不可以|在不在|几点|多少|哪里|哪儿|(?<!没)什么/m;
  const CHINESE_PLAN_PATTERN =
    /一起|要不要(去|来|出来|吃|喝|看)|我们(去|吃|出去)|明天|今晚|今天晚上|周末|下周|星期[一二三四五六日天]|周[一二三四五六日]|有空|出来玩|约(饭|会|吗|一下)|见面|见个面|吃饭|喝奶茶|喝咖啡|看电影|逛街/;
  const CHINESE_AFFECTION_PATTERN =
    /(?<![不没])(想你|喜欢你|爱你|好想见你)|你(好|真|太)(可爱|好看|帅|美|好|聪明|厉害)|你最好了|宝贝|亲爱的|么么哒|亲亲|抱抱|心疼你|为你骄傲/;
  const CHINESE_NONCOMMITTAL_PATTERN = /再说|看情况|不一定|可能吧|也许吧|有点忙|比较忙|最近忙|改天|下次吧|到时候|不确定|再看看|不好说/;
  const CHINESE_CONVERSATION_OPENER = /^(在吗|在不在|在嘛|嗨|你好|哈喽|早上好|早安|早|晚上好|诶|欸|对了|跟你说|我跟你讲|突然想到)/;
  const CHINESE_LAUGH_PATTERN = /哈{2,}|嘿嘿|嘻嘻|笑死|好好笑|太好笑|\bh{3,}\b|2333+|xswl/i;
  // Exclamation marks, or one character repeated three times (啊啊啊), not counting laughs or a drawn-out 嗯 or 哦.
  const CHINESE_ENTHUSIASM_PATTERN = /[!！]{2,}|(?![哈呵嘿嘻嗯哦噢喔])(\p{Script=Han})\1{2,}/u;

  // The one word for how a message feels. A message can fit several moods, so the checks
  // run from most to least telling and the first match wins.
  function pickMood({ sentiment, noncommittal, showsAffection, enthusiastic, laughs, isDry }) {
    if (sentiment === "negative") return "Upset";
    if (noncommittal) return "Hesitant";
    if (showsAffection) return "Affectionate";
    if (enthusiastic) return "Excited";
    if (laughs) return "Playful";
    if (sentiment === "positive") return "Warm";
    if (isDry) return "Dry";
    return "Neutral";
  }

  // Whether the word at this position has a "not" just before it, allowing one word between ("not that great").
  function isNegated(words, index) {
    if (NEGATIONS.has(words[index - 1])) return true;
    return NEGATIONS.has(words[index - 2]) && !NOT_A_REAL_NEGATION_AFTER.has(words[index - 1]);
  }

  // The affection patterns match whole phrases, so "I don't love you" is checked by what comes before the match.
  function showsRealAffection(text) {
    const match = text.match(AFFECTION_PATTERN) || text.match(CHINESE_AFFECTION_PATTERN);
    return Boolean(match) && !ENDS_WITH_NEGATION.test(text.slice(0, match.index));
  }

  function analyzeMessage(message) {
    const fullText = message.isMedia ? "" : message.text.toLowerCase().replace(CURLY_APOSTROPHE, "'");
    const lowerText = fullText.replace(LINK_PATTERN, " ").trim();
    const hasLink = lowerText !== fullText.trim();
    // Any alphabet counts, so Russian or Korean messages have words too. Chinese is counted by character below.
    const words = lowerText.replace(CHINESE_CHARACTER, " ").match(/[\p{L}\p{M}']+/gu) || [];
    const chineseCharacters = (lowerText.match(CHINESE_CHARACTER) || []).length;
    const wordCount = words.length + Math.ceil(chineseCharacters / CHINESE_CHARACTERS_PER_WORD);
    const normalized = words.join(" ");
    // Only the letters and digits, so "嗯嗯。" and "好的~" match the dry-reply list.
    const compactText = lowerText.replace(/[^\p{L}\p{N}]/gu, "");
    const emojiCount = message.isMedia ? 0 : (message.text.match(EMOJI_PATTERN) || []).length;

    const isQuestion =
      !message.isMedia &&
      (/[?？]/.test(lowerText) || /^(wyd|wbu|hbu)\b/.test(normalized) || CHINESE_QUESTION_PATTERN.test(lowerText));
    const makesPlans = PLAN_PATTERN.test(lowerText) || CHINESE_PLAN_PATTERN.test(lowerText);
    const showsAffection = showsRealAffection(lowerText);
    const laughs = LAUGH_PATTERN.test(lowerText) || CHINESE_LAUGH_PATTERN.test(lowerText);
    const enthusiastic = ENTHUSIASM_PATTERN.test(lowerText.replace(FILLER_WORD, " ")) || CHINESE_ENTHUSIASM_PATTERN.test(lowerText);
    const noncommittal = NONCOMMITTAL_PATTERN.test(lowerText) || CHINESE_NONCOMMITTAL_PATTERN.test(lowerText);
    // A message counts one way only: a warm one (a laugh, plan, affection, excitement or emoji) or a soft
    // no ("maybe") is never also a dry reply, so it isn't added and taken away, or taken away twice.
    const isWarm = makesPlans || showsAffection || laughs || enthusiastic || emojiCount > 0;
    const isDry =
      !message.isMedia &&
      !isQuestion &&
      !hasLink &&
      !isWarm &&
      !noncommittal &&
      (DRY_REPLIES.has(normalized) || CHINESE_DRY_REPLIES.has(compactText) || wordCount <= 1);

    // "Not happy" is a bad sign, but "not sad" is only neutral, so a "not" never makes a message positive.
    const countWords = (wordSet, wanted) =>
      words.filter((word, index) => wordSet.has(word) && isNegated(words, index) === wanted).length;
    const positives =
      countWords(POSITIVE_WORDS, false) +
      (lowerText.match(CHINESE_POSITIVE_WORDS) || []).length +
      (laughs ? 1 : 0) +
      (showsAffection ? 1 : 0);
    const negatives =
      countWords(NEGATIVE_WORDS, false) + countWords(POSITIVE_WORDS, true) + (lowerText.match(CHINESE_NEGATIVE_WORDS) || []).length;
    let sentiment = "neutral";
    if (positives > negatives) {
      sentiment = "positive";
    } else if (negatives > positives) {
      sentiment = "negative";
    }

    let effort = "medium";
    if (isDry) {
      effort = "low";
    } else if (!noncommittal && (wordCount >= 15 || makesPlans || showsAffection || (isQuestion && wordCount >= 5))) {
      effort = "high";
    }

    const signals = [];
    if (isQuestion) signals.push({ label: "Asks a question", kind: "good" });
    if (makesPlans) signals.push({ label: "Makes plans", kind: "good" });
    if (showsAffection) signals.push({ label: "Affection", kind: "good" });
    if (laughs) signals.push({ label: "Laughing", kind: "good" });
    if (enthusiastic) signals.push({ label: "Enthusiastic", kind: "good" });
    if (isDry) signals.push({ label: "Dry reply", kind: "bad" });
    if (noncommittal) signals.push({ label: "Noncommittal", kind: "bad" });
    if (sentiment === "negative") signals.push({ label: "Upset / negative", kind: "bad" });

    return {
      wordCount,
      emojiCount,
      isQuestion,
      makesPlans,
      showsAffection,
      laughs,
      enthusiastic,
      noncommittal,
      isDry,
      sentiment,
      effort,
      mood: pickMood({ sentiment, noncommittal, showsAffection, enthusiastic, laughs, isDry }),
      signals,
    };
  }

  function emptyPersonStats(name) {
    return {
      name,
      messages: 0,
      words: 0,
      questions: 0,
      emojis: 0,
      emojiMessages: 0,
      warmImages: 0,
      dryImages: 0,
      sharedMedia: 0,
      plans: 0,
      affection: 0,
      laughs: 0,
      enthusiasm: 0,
      dryReplies: 0,
      noncommittal: 0,
      initiations: 0,
      doubleTexts: 0,
      replyMinutes: [],
    };
  }

  function analyzeConversation(messages) {
    const people = new Map();
    const statsFor = (name) => {
      if (!people.has(name)) people.set(name, emptyPersonStats(name));
      return people.get(name);
    };
    const hasTimes = messages.some((message) => message.time);

    const analyzedMessages = messages.map((message, index) => {
      const previous = messages[index - 1];
      const details = analyzeMessage(message);
      const minutesSincePrevious =
        previous && message.time && previous.time ? (message.time - previous.time) / 60000 : null;
      // After a long silence, a message only counts as starting a new conversation if it
      // follows the sender's own message or opens something new. Otherwise it's a slow reply.
      const afterLongGap = minutesSincePrevious !== null && minutesSincePrevious > SESSION_GAP_MINUTES;
      const trimmedText = message.text.trim();
      const opensSomethingNew =
        details.isQuestion || CONVERSATION_OPENER.test(trimmedText) || CHINESE_CONVERSATION_OPENER.test(trimmedText);
      const afterDayOfSilence = minutesSincePrevious !== null && minutesSincePrevious > 24 * 60;
      const startsConversation =
        !previous ||
        afterDayOfSilence ||
        (afterLongGap && (previous.sender === message.sender || opensSomethingNew));
      const isReply = Boolean(previous) && previous.sender !== message.sender && !startsConversation;
      const isDoubleText =
        Boolean(previous) &&
        previous.sender === message.sender &&
        minutesSincePrevious !== null &&
        minutesSincePrevious >= DOUBLE_TEXT_GAP_MINUTES;
      const replyMinutes = isReply ? minutesSincePrevious : null;

      if (startsConversation && index > 0) details.signals.unshift({ label: "Started the conversation", kind: "good" });
      if (isDoubleText) details.signals.push({ label: "Double text", kind: "neutral" });
      if (replyMinutes !== null && replyMinutes <= QUICK_REPLY_MINUTES) {
        details.signals.push({ label: "Quick reply", kind: "good" });
      } else if (replyMinutes !== null && replyMinutes >= SLOW_REPLY_MINUTES) {
        details.signals.push({ label: `Slow reply (${formatDuration(replyMinutes)})`, kind: "bad" });
      }

      const isSharedMedia = SHARED_MEDIA_KINDS.has(message.mediaKind);

      const stats = statsFor(message.sender);
      stats.messages++;
      stats.words += details.wordCount;
      stats.emojis += details.emojiCount;
      // A laughing emoji already counts as a laugh, so it isn't counted again here.
      if (details.emojiCount > 0 && !details.laughs) stats.emojiMessages++;
      if (isSharedMedia) stats.sharedMedia++;
      if (details.isQuestion) stats.questions++;
      if (details.makesPlans) stats.plans++;
      if (details.showsAffection) stats.affection++;
      if (details.laughs) stats.laughs++;
      if (details.enthusiastic) stats.enthusiasm++;
      if (details.isDry) stats.dryReplies++;
      if (details.noncommittal) stats.noncommittal++;
      if (startsConversation) stats.initiations++;
      if (isDoubleText) stats.doubleTexts++;
      if (replyMinutes !== null) stats.replyMinutes.push(replyMinutes);

      return { ...message, index, ...details, replyMinutes, startsConversation, isDoubleText, isSharedMedia };
    });

    // What a sticker or picture means depends on the messages around it, so they're read once every message is.
    analyzedMessages.forEach((message) => {
      if (!global.ImageReading.isImage(message)) return;
      const reading = global.ImageReading.readImage(analyzedMessages, message.index, IMAGE_SIGNAL_WEIGHT);
      message.imageReading = reading;
      message.isWarmImage = reading.tone === "warm";
      message.isDryImage = reading.tone === "dry";
      message.mood = IMAGE_MOODS[reading.tone] || message.mood;
      message.signals.push({ label: reading.label, kind: reading.tagKind });
      const stats = statsFor(message.sender);
      if (message.isWarmImage) stats.warmImages++;
      if (message.isDryImage) stats.dryImages++;
    });

    const peopleList = [...people.values()];
    peopleList.forEach((person) => {
      person.averageWords = person.messages ? person.words / person.messages : 0;
      person.medianReplyMinutes = median(person.replyMinutes);
    });
    scoreInterest(peopleList);

    return { messages: analyzedMessages, people: peopleList, hasTimes };
  }

  // A rough 0-100 "how invested is this person" score. 50 means an even share
  // of the effort; warmth (plans, affection, laughing, emoji, warm stickers and pictures, videos and voice
  // messages) raises it, dry replies and dry stickers or pictures lower it.
  function scoreInterest(peopleList) {
    const count = peopleList.length;
    const totals = { words: 0, messages: 0, questions: 0, initiations: 0 };
    peopleList.forEach((person) => Object.keys(totals).forEach((key) => (totals[key] += person[key])));

    const relativeShare = (value, total) => Math.min(1, (((value + 1) / (total + count)) * count) / 2);

    peopleList.forEach((person) => {
      const effortShare = Object.entries(EFFORT_WEIGHTS).reduce(
        (sum, [key, weight]) => sum + weight * relativeShare(person[key], totals[key]),
        0
      );
      const messageCount = Math.max(person.messages, 1);
      const warmSignals =
        person.plans +
        person.affection +
        person.laughs +
        person.enthusiasm +
        EMOJI_WARMTH_WEIGHT * person.emojiMessages +
        IMAGE_SIGNAL_WEIGHT * person.warmImages +
        SHARED_MEDIA_WARMTH_WEIGHT * person.sharedMedia;
      const warmthRate = Math.min(MAX_WARMTH_RATE, warmSignals / messageCount);
      // 0-100 for saved results: 100 means at least half of their messages were warm.
      person.warmth = Math.round((warmthRate / MAX_WARMTH_RATE) * 100);
      const dryRate = (person.dryReplies + person.noncommittal + IMAGE_SIGNAL_WEIGHT * person.dryImages) / messageCount;

      let speedAdjustment = 0;
      if (person.medianReplyMinutes !== null) {
        if (person.medianReplyMinutes <= SCORE_FAST_REPLY_MINUTES) speedAdjustment = FAST_REPLY_BONUS;
        else if (person.medianReplyMinutes >= SCORE_VERY_SLOW_REPLY_MINUTES) speedAdjustment = -VERY_SLOW_REPLY_PENALTY;
        else if (person.medianReplyMinutes >= SCORE_SLOW_REPLY_MINUTES) speedAdjustment = -SLOW_REPLY_PENALTY;
      }

      const score = effortShare * 100 + warmthRate * WARMTH_POINTS - dryRate * DRY_POINTS + speedAdjustment;
      person.score = Math.round(Math.max(0, Math.min(100, score)));
    });
  }

  // Plain-language takeaways, written from the point of view of `myName`.
  function summarize(analysis, myName) {
    const me = analysis.people.find((person) => person.name === myName);
    const others = analysis.people.filter((person) => person.name !== myName);

    if (!me || others.length !== 1) {
      const ranked = [...analysis.people].sort((first, second) => second.score - first.score);
      return {
        headline: `${ranked[0].name} is the most engaged person in this chat.`,
        details: ranked.map((person) => `${person.name}: ${person.messages} messages, interest score ${person.score}.`),
      };
    }

    const them = others[0];
    const difference = me.score - them.score;
    let headline;
    if (Math.abs(difference) <= 10) {
      headline = `Pretty balanced: you and ${them.name} are putting in similar effort.`;
    } else if (difference > 0) {
      headline = `You're putting in more effort than ${them.name} right now.`;
    } else {
      headline = `${them.name} is putting in more effort than you. Good sign!`;
    }

    const details = [
      `${them.name} asked ${plural(them.questions, "question")}; you asked ${me.questions}.`,
      `${them.name} started ${them.initiations} of ${me.initiations + them.initiations} conversations.`,
      `Average message length: ${them.name} ${them.averageWords.toFixed(1)} words, you ${me.averageWords.toFixed(1)}.`,
    ];
    if (them.medianReplyMinutes !== null && me.medianReplyMinutes !== null) {
      details.push(
        `Typical reply time: ${them.name} ${formatDuration(them.medianReplyMinutes)}, you ${formatDuration(me.medianReplyMinutes)}.`
      );
    }
    if (them.plans + them.affection > 0) {
      details.push(`${them.name} made plans or showed affection ${plural(them.plans + them.affection, "time")}.`);
    }
    if (them.dryReplies > 0) {
      details.push(`${them.name} sent ${plural(them.dryReplies, "dry reply", "dry replies")}.`);
    }
    if (them.noncommittal > 0) {
      details.push(`${them.name} gave ${plural(them.noncommittal, "noncommittal answer")} (like "maybe" or "I'll let you know").`);
    }
    if (them.doubleTexts > 0) {
      details.push(`${them.name} double-texted you ${plural(them.doubleTexts, "time")}.`);
    }
    return { headline, details };
  }

  function median(values) {
    if (values.length === 0) return null;
    const sorted = [...values].sort((first, second) => first - second);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  }

  function plural(count, singular, pluralForm = singular + "s") {
    return `${count} ${count === 1 ? singular : pluralForm}`;
  }

  function formatDuration(minutes) {
    if (minutes < 1) return "under a minute";
    if (minutes < 60) return `${Math.round(minutes)} min`;
    if (minutes < 24 * 60) return `${Math.round(minutes / 60)} h`;
    return plural(Math.round(minutes / (24 * 60)), "day");
  }

  const api = { analyzeMessage, analyzeConversation, summarize, formatDuration, median, SCORING_VERSION };
  global.ChatAnalyzer = api;
  if (typeof module !== "undefined") {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
