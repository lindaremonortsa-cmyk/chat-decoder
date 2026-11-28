// "Best time to text": in a one-on-one chat, the part of the day when the other person answers you
// fastest. Their replies are grouped by when you sent the message they answered, and each part of the
// day's typical (median) wait is compared. Every reply counts, even in the middle of a lively
// back-and-forth (Lanqi's choice, 2026-11-28): a fast part of the day is when they're around and chatty.
(function (global) {
  "use strict";

  // A part of the day needs this many of their replies before it can be called the best.
  const MIN_REPLIES_TO_COMPARE = 2;

  const MORNING_START_HOUR = 6;
  const AFTERNOON_START_HOUR = 12;
  const EVENING_START_HOUR = 17;
  const LATE_NIGHT_START_HOUR = 22;
  const PARTS_OF_DAY = [
    { key: "morning", name: "Morning", hours: "6 AM–noon" },
    { key: "afternoon", name: "Afternoon", hours: "noon–5 PM" },
    { key: "evening", name: "Evening", hours: "5–10 PM" },
    { key: "lateNight", name: "Late night", hours: "10 PM–6 AM" },
  ];

  function partOfDayKey(time) {
    const hour = time.getHours();
    if (hour >= LATE_NIGHT_START_HOUR || hour < MORNING_START_HOUR) return "lateNight";
    if (hour < AFTERNOON_START_HOUR) return "morning";
    if (hour < EVENING_START_HOUR) return "afternoon";
    return "evening";
  }

  // Returns null for anything but a chat between you and one other person. Otherwise
  // { them, status, best, parts, headline }, where status is "ready", "oneTime" (every reply was to
  // messages sent in the same part of the day), "tooFew", "noReplies" or "noTimes"; best is the
  // fastest part of the day with enough replies (or null); and parts has every part of the day,
  // in order, with { key, name, hours, replies, medianMinutes }.
  function bestTimeToText(analysis, myName) {
    const other = analysis.people.find((person) => person.name !== myName);
    if (analysis.people.length !== 2 || !other) return null;
    const them = other.name;
    if (!analysis.hasTimes) {
      return result(them, "noTimes", null, [], `This chat has no times, so the best time to text ${them} can't be worked out. A WhatsApp export or a shared screen gives each message its time.`);
    }

    // A reply's wait is counted from your message just before it, so it goes under that message's time.
    const waitsByPart = new Map(PARTS_OF_DAY.map((part) => [part.key, []]));
    analysis.messages.forEach((message) => {
      if (message.sender !== them || message.replyMinutes === null) return;
      const answered = analysis.messages[message.index - 1];
      waitsByPart.get(partOfDayKey(answered.time)).push(message.replyMinutes);
    });
    const parts = PARTS_OF_DAY.map((part) => {
      const waits = waitsByPart.get(part.key);
      return { ...part, replies: waits.length, medianMinutes: global.ChatAnalyzer.median(waits) };
    });

    const answeredParts = parts.filter((part) => part.replies > 0);
    if (answeredParts.length === 0) {
      return result(them, "noReplies", null, parts, `${them} hasn't answered a message of yours in this chat yet, so there's no reply to time.`);
    }
    const best = parts
      .filter((part) => part.replies >= MIN_REPLIES_TO_COMPARE)
      .reduce((fastest, part) => (!fastest || part.medianMinutes < fastest.medianMinutes ? part : fastest), null);
    if (!best) {
      return result(them, "tooFew", null, parts, `Not enough replies to tell yet: a time of day needs at least ${MIN_REPLIES_TO_COMPARE} of ${them}'s replies to count.`);
    }
    const wait = `${them} usually answered in ${global.ChatAnalyzer.formatDuration(best.medianMinutes)} (${plural(best.replies, "reply", "replies")})`;
    if (answeredParts.length === 1) {
      return result(them, "oneTime", best, parts, `So far ${them} has only answered messages you sent in the ${best.name.toLowerCase()} (${best.hours}): ${wait}. Text at other times to compare.`);
    }
    return result(them, "ready", best, parts, `${best.name} (${best.hours}): ${wait}.`);
  }

  function result(them, status, best, parts, headline) {
    return { them, status, best, parts, headline };
  }

  function plural(count, singular, pluralForm) {
    return `${count} ${count === 1 ? singular : pluralForm}`;
  }

  // One row per part of the day: how long they took, or that there's nothing yet.
  function describeWait(part) {
    if (part.replies === 0) return "no replies yet";
    const replies = plural(part.replies, "reply", "replies");
    const tooFew = part.replies < MIN_REPLIES_TO_COMPARE ? ", too few to count" : "";
    return `${global.ChatAnalyzer.formatDuration(part.medianMinutes)} · ${replies}${tooFew}`;
  }

  global.ChatTiming = { bestTimeToText, describeWait };
})(window);
