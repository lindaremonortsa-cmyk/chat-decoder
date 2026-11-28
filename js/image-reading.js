// What a sticker, photo, screenshot or meme means, read two ways: from a description of it, when the
// chat has one, and from the text right next to it. When neither says, or the two disagree, it's marked
// "can't tell" instead of guessing. The app can't see pictures, and chat exports leave them out, so a
// description is typed into the chat by hand, like "Sam: [sticker: crying laughing cat]" (see
// js/parser.js), and every reading says so.
(function (global) {
  "use strict";

  const IMAGE_KINDS = new Set(["sticker", "photo", "screenshot", "meme"]);
  // Words in a description that say how a picture feels, checked in this order, so "crying laughing" is warm.
  const DESCRIPTION_TONES = [
    ["warm", /\b(laugh\w*|lol|lmao|haha\w*|giggl\w*|smil\w*|grin\w*|hearts?|love\w*|hug\w*|kiss\w*|blush\w*|cute|happy|excited|yay|danc\w*|celebrat\w*|cheers)\b|哈哈|笑|爱心|比心|抱抱|亲亲|开心|可爱/i],
    ["upset", /\b(angry|mad|cry\w*|sob\w*|sad|upset|tired|annoyed|sick|scared)\b|生气|哭|难过|伤心|累/i],
    ["dry", /\b(thumbs? up|ok(ay)?|shrug\w*|eye ?roll\w*|rolling eyes|sigh\w*|yawn\w*|bored|whatever|meh)\b|👍|无语|白眼|叹气|随便/i],
  ];
  const TONE_LABELS = {
    warm: "Read as warm",
    dry: "Read as dry",
    upset: "Read as upset",
    neutral: "No feeling either way",
    uncertain: "Can't tell what it means",
  };
  const TONE_TAG_KINDS = { warm: "good", dry: "bad", upset: "bad", neutral: "neutral", uncertain: "neutral" };
  const QUOTE_LENGTH = 40;

  function isImage(message) {
    return Boolean(message.isMedia) && IMAGE_KINDS.has(message.mediaKind);
  }

  // `messages` are analyzed messages (js/analyzer.js), so each one knows whether it's warm, dry or a question.
  // `weight` is how much a warm or dry reading adds to the score, so the explanation can say so.
  function readImage(messages, index, weight) {
    const image = messages[index];
    const fromPicture = readDescription(image.mediaDescription);
    const fromContext = readContext(messages, index);
    const tone = combine(fromPicture.tone, fromContext.tone);
    const disagree = tone === "uncertain" && fromPicture.tone !== "unknown" && fromContext.tone !== "unknown";
    const why = `${fromPicture.reason}${disagree ? ", but " : ", and "}${fromContext.reason}`;
    const effect =
      tone === "warm" ? `Counts as ${weight} of a warm message.` : tone === "dry" ? `Counts as ${weight} of a dry reply.` : "Doesn't change the score.";
    return {
      tone,
      label: TONE_LABELS[tone],
      tagKind: TONE_TAG_KINDS[tone],
      explanation: `${capitalize(image.mediaKind)}, ${TONE_LABELS[tone].toLowerCase()}: ${why}. ${effect}`,
    };
  }

  // The description was typed by a person, so the reading says so rather than claiming to see the picture.
  function readDescription(description) {
    if (!description) return { tone: "unknown", reason: "there's no description of it (the app can't see pictures)" };
    const described = `it's described as ${quote(description)} (typed in by hand; the app didn't see the picture)`;
    const match = DESCRIPTION_TONES.find(([, pattern]) => pattern.test(description));
    if (!match) return { tone: "neutral", reason: described };
    return { tone: match[0], reason: `${described}, which sounds ${match[0]}` };
  }

  // A picture's own context is its sender's text right before or right after it. Another picture in
  // between breaks the link, so one feeling doesn't spread to every picture sent together (Lanqi's
  // choice, 2026-11-23). With no text of its own next to it, the message it answers can still say something.
  function readContext(messages, index) {
    const image = messages[index];
    // Starting a conversation already counts as reaching out (js/analyzer.js), so it isn't also a feeling.
    // A pasted chat can begin in the middle of one, so its first message says nothing either.
    if (index === 0) return { tone: "unknown", reason: "the chat starts here, so there's nothing before it to go on" };
    if (image.startsConversation) return { tone: "unknown", reason: "it started a new conversation, which already counts as reaching out" };

    const before = messages[index - 1];
    const after = messages[index + 1];
    const isOwnText = (message) => Boolean(message) && message.sender === image.sender && !message.isMedia && !message.startsConversation;
    const neighbors = [];
    if (isOwnText(before)) neighbors.push({ message: before, where: "right after" });
    if (isOwnText(after)) neighbors.push({ message: after, where: "right before" });
    const nextTo = (neighbor) => `it came ${neighbor.where} ${quote(neighbor.message.text)}`;

    const warm = neighbors.find(({ message }) => isWarmText(message));
    if (warm) return { tone: "warm", reason: nextTo(warm) };
    const upset = neighbors.find(({ message }) => message.sentiment === "negative");
    if (upset) return { tone: "upset", reason: nextTo(upset) };
    const dry = neighbors.find(({ message }) => message.isDry || message.noncommittal);
    if (dry) return { tone: "dry", reason: nextTo(dry) };
    if (neighbors.length > 0) return { tone: "unknown", reason: `${nextTo(neighbors[0])}, which has no feeling either way` };

    if (before.sender === image.sender) return { tone: "unknown", reason: "it came right after another picture, with no words of its own next to it" };
    const answered = before;
    if (answered.isQuestion && !turnHasText(messages, index)) {
      if (image.mediaKind === "sticker" || image.mediaKind === "meme") {
        return { tone: "dry", reason: `it was the whole answer to ${quote(answered.text)}, like a one-word reply` };
      }
      return { tone: "unknown", reason: `it answered ${quote(answered.text)}` };
    }
    return { tone: "unknown", reason: `it was a reaction to ${quote(answered.text)}` };
  }

  // Whether the sender wrote any words from this picture until the other person's next message.
  function turnHasText(messages, index) {
    const sender = messages[index].sender;
    for (let next = index + 1; next < messages.length && messages[next].sender === sender && !messages[next].startsConversation; next++) {
      if (!messages[next].isMedia) return true;
    }
    return false;
  }

  function isWarmText(message) {
    return (
      message.makesPlans || message.showsAffection || message.laughs || message.enthusiastic || message.emojiCount > 0 || message.sentiment === "positive"
    );
  }

  // Neither way says anything: can't tell. One says how it feels: that. They say different feelings: can't tell.
  function combine(pictureTone, contextTone) {
    const known = [pictureTone, contextTone].filter((tone) => tone !== "unknown");
    if (known.length === 0) return "uncertain";
    const feelings = known.filter((tone) => tone !== "neutral");
    if (feelings.length === 0) return "neutral";
    return new Set(feelings).size === 1 ? feelings[0] : "uncertain";
  }

  function quote(text) {
    const oneLine = String(text).replace(/\s+/g, " ").trim();
    return `“${oneLine.length > QUOTE_LENGTH ? `${oneLine.slice(0, QUOTE_LENGTH - 1)}…` : oneLine}”`;
  }

  function capitalize(word) {
    return word.charAt(0).toUpperCase() + word.slice(1);
  }

  const api = { isImage, readImage };
  global.ImageReading = api;
  if (typeof module !== "undefined") {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
