// Watches a shared chat window, reads its text with Tesseract.js, and turns what it sees
// into "Them: ..." / "Me: ..." lines that the parser already understands.
(function (global) {
  "use strict";

  const CHECK_INTERVAL_MS = 2000;
  // Average brightness change (0-255) across a tiny thumbnail that counts as "the chat changed".
  const CHANGE_THRESHOLD = 3;
  const THUMBNAIL_WIDTH = 48;
  const THUMBNAIL_HEIGHT = 32;
  const MIN_CONFIDENCE = 55;
  // A line counts as centered (timestamps, "You're now connected") when both side gaps are
  // at least this share of the width and differ by less than CENTER_TOLERANCE.
  const CENTER_MIN_GAP = 0.15;
  const CENTER_TOLERANCE = 0.08;
  // Lines of the same sender closer than this many line-heights belong to one bubble.
  const SAME_BUBBLE_GAP = 0.6;
  // Two readings of a bubble count as the same message when this share of characters match.
  const SAME_MESSAGE_SIMILARITY = 0.8;
  // A cut-off bubble must keep at least this many characters to be matched with its full reading.
  const MIN_CUT_OFF_LENGTH = 4;
  // A single matching message proves two screens overlap only if it's at least this long.
  const MIN_SINGLE_OVERLAP_LENGTH = 8;
  // About this many points are checked to find the chat's background color.
  const BACKGROUND_SAMPLES = 4000;
  // A color this close to the background (0-255 per channel) counts as background, allowing for video noise.
  const BACKGROUND_TOLERANCE = 7;
  // Pixels beside a line of text checked for the bubble's color.
  const BUBBLE_PADDING_SAMPLE = 3;
  // A bubble this colorful (0-255) is "Me": WeChat green is about 130, WhatsApp's pale green about 40, white 0.
  const MIN_BUBBLE_COLORFULNESS = 25;
  // Longer text outside a bubble isn't a group member's name.
  const MAX_NAME_LENGTH = 30;
  const WHOLE_WINDOW = { left: 0, top: 0, width: 1, height: 1 };
  // A sidebar's right edge is looked for between these shares of the window width.
  const SIDEBAR_MIN_WIDTH = 0.03;
  const SIDEBAR_MAX_WIDTH = 0.6;
  // A column is a panel edge when the brightness jumps by this much on this share of rows.
  const SIDEBAR_EDGE_CONTRAST = 6;
  const SIDEBAR_EDGE_ROW_SHARE = 0.8;
  const SIDEBAR_SKIP_EDGE_ROWS = 0.1;
  const SIDEBAR_SAMPLE_ROWS = 120;
  // A title bar's bottom line is looked for in this top share of the window, a typing box's top line
  // in this bottom share. WeChat's typing box takes up about a quarter of its window.
  const TITLE_BAR_MAX_HEIGHT = 0.25;
  const TYPING_BOX_MAX_HEIGHT = 0.45;
  // A window counts as a chat when at least this share of its text, not counting names above bubbles,
  // sits inside bubbles.
  const MIN_BUBBLE_TEXT_SHARE = 0.5;
  // With no bubbles at all, a chat is text that goes back and forth between the left and right sides
  // at least this many times.
  const MIN_SIDE_SWITCHES = 2;
  // Fewer messages than this don't show a pattern worth judging.
  const MIN_MESSAGES_FOR_VERDICT = 4;
  const NOT_A_CHAT_MESSAGE = "This doesn't look like a chat. Share your chat window, or drag a box over just the messages.";
  // A drag smaller than this share of the width or height was probably a click, so it isn't a new area.
  const MIN_PICKED_AREA_SIZE = 0.05;

  // A line that's only a time or date, like the ones chat apps show between messages ("昨天 21:41",
  // "星期三 下午3:20", "Yesterday 9:41 PM", "10/12/26 21:41", WhatsApp's "TODAY") or in a bubble's corner ("9:41 PM").
  const CLOCK = String.raw`(?:(?:上午|下午|凌晨|早上|中午|晚上)\s*)?\d{1,2}[:：.]\d{2}(?:\s*[ap]\.?\s?m\.?)?`;
  const WEEKDAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  const CHINESE_WEEKDAYS = "日一二三四五六";
  const MONTH_NAMES = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  const SCREEN_TIMESTAMP = new RegExp(
    "^(?:" +
      "(?<relative>today|yesterday|今天|昨天|前天)" +
      "|(?<weekday>(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tues?|wed|thur?s?|fri|sat)\\.?|(?:星期|周)[一二三四五六日天])" +
      String.raw`|(?<numericDate>\d{1,4}[\/-]\d{1,2}(?:[\/-]\d{2,4})?)` +
      String.raw`|(?<monthName>(?:january|february|march|april|may|june|july|august|september|sept|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|oct|nov|dec)\.?\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+\d{4})?)` +
      String.raw`|(?<chineseDate>(?:\d{4}年)?\d{1,2}月\d{1,2}日)` +
      String.raw`)?[\s,，]*(?<clock>${CLOCK})?$`,
    "i"
  );
  // A bubble's own time at the end of its last line, with WhatsApp's read ticks after it.
  const TRAILING_CLOCK = new RegExp(String.raw`(?:^|\s+)(${CLOCK})[\s✓✔√]*$`, "i");
  const READ_TICKS = /[\s✓✔√]+$/;
  // When at least this share of the bubbles on a screen end with a time, the app puts each message's time
  // in its bubble (WhatsApp). Otherwise a time at the end is part of what someone wrote ("meet at 7:30").
  const MIN_BUBBLES_WITH_TIME = 0.6;
  const HAS_LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
  // Tesseract puts a space between every Chinese character it reads; this finds those spaces.
  const CHINESE = String.raw`[\p{Script=Han}　-〿＀-￯]`;
  const SPACE_BETWEEN_CHINESE = new RegExp(`(?<=${CHINESE})\\s+(?=${CHINESE})`, "gu");
  const ENDS_IN_CHINESE = new RegExp(`${CHINESE}$`, "u");
  const STARTS_WITH_CHINESE = new RegExp(`^${CHINESE}`, "u");

  function isChatLine(text, confidence) {
    return text.length > 0 && confidence >= MIN_CONFIDENCE && HAS_LETTER_OR_DIGIT.test(text);
  }

  // The most recent date on or before `today` with this month and day, for dates shown without a year.
  function dateWithoutYear(month, day, today) {
    const thisYear = new Date(today.getFullYear(), month - 1, day);
    return thisYear > today ? new Date(today.getFullYear() - 1, month - 1, day) : thisYear;
  }

  function dateWithYear(year, month, day) {
    return new Date(year < 100 ? year + 2000 : year, month - 1, day);
  }

  // The day a time line means, as a Date at midnight, from the named parts of a SCREEN_TIMESTAMP match.
  function dayFromTimestamp(parts, today) {
    const daysBefore = (count) => new Date(today.getFullYear(), today.getMonth(), today.getDate() - count);
    if (parts.relative) {
      return daysBefore({ today: 0, 今天: 0, yesterday: 1, 昨天: 1, 前天: 2 }[parts.relative.toLowerCase()]);
    }
    if (parts.weekday) {
      const name = parts.weekday.toLowerCase();
      const weekday = /[一二三四五六日天]$/.test(name)
        ? CHINESE_WEEKDAYS.indexOf(name.slice(-1).replace("天", "日"))
        : WEEKDAY_NAMES.indexOf(name.slice(0, 3));
      // Apps say "today" for today, so a weekday name means the past week, never today.
      return daysBefore((today.getDay() - weekday + 7) % 7 || 7);
    }
    if (parts.numericDate) {
      const numbers = parts.numericDate.split(/[\/-]/).map(Number);
      if (numbers[0] >= 100) return dateWithYear(numbers[0], numbers[1], numbers[2]);
      // Month first, unless the first number can't be a month.
      const [month, day] = numbers[0] > 12 ? [numbers[1], numbers[0]] : [numbers[0], numbers[1]];
      return numbers.length === 3 ? dateWithYear(numbers[2], month, day) : dateWithoutYear(month, day, today);
    }
    if (parts.monthName) {
      const [, monthText, day, year] = parts.monthName.match(/^([a-z]+)\.?\s+(\d{1,2})\D*?(\d{4})?$/i);
      const month = MONTH_NAMES.indexOf(monthText.slice(0, 3).toLowerCase()) + 1;
      return year ? dateWithYear(Number(year), month, Number(day)) : dateWithoutYear(month, Number(day), today);
    }
    if (parts.chineseDate) {
      const [, year, month, day] = parts.chineseDate.match(/^(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日$/).map(Number);
      return year ? dateWithYear(year, month, day) : dateWithoutYear(month, day, today);
    }
    // Only a time, like "21:41": apps show that for today's messages.
    return parts.clock ? today : null;
  }

  // Reads a line that's only a time or date. Returns { day, clock, hasDate } (day a Date at midnight or
  // null, clock { hours, minutes } or null), or null when the line is something else.
  function readTimestamp(text, now) {
    const match = text.replace(READ_TICKS, "").match(SCREEN_TIMESTAMP);
    if (!match || !HAS_LETTER_OR_DIGIT.test(text)) return null;
    const parts = match.groups;
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const day = dayFromTimestamp(parts, today);
    const clock = parts.clock ? global.ChatParser.parseClock(parts.clock) : null;
    if (Number.isNaN(day?.getTime()) || (!day && !clock)) return null;
    const hasDate = Boolean(parts.relative || parts.weekday || parts.numericDate || parts.monthName || parts.chineseDate);
    return { day, clock, hasDate };
  }

  // Wrapped English lines need a space between them; wrapped Chinese lines don't.
  function joinWrappedLines(first, second) {
    return ENDS_IN_CHINESE.test(first) && STARTS_WITH_CHINESE.test(second) ? first + second : `${first} ${second}`;
  }

  // How far apart two colors are: the biggest difference in any of red, green and blue.
  function colorDistance(first, second) {
    return Math.max(...first.map((value, channel) => Math.abs(value - second[channel])));
  }

  // How colorful a color is: 0 for white, gray and black; high for WeChat green or iMessage blue.
  function colorfulness([red, green, blue]) {
    return Math.max(red, green, blue) - Math.min(red, green, blue);
  }

  // Reads the colors of a captured area: colorAt(x, y) returns [red, green, blue], and background is
  // the chat's own background color (the color seen most often, since bubbles cover less of the area).
  function createColorReader(pixels, width, height) {
    const colorAt = (x, y) => {
      const index = (Math.min(height - 1, Math.max(0, y)) * width + Math.min(width - 1, Math.max(0, x))) * 4;
      return [pixels[index], pixels[index + 1], pixels[index + 2]];
    };
    const counts = new Map();
    const step = Math.max(1, Math.floor(Math.sqrt((width * height) / BACKGROUND_SAMPLES)));
    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        // Rounded a little so slight video noise doesn't split one color into many.
        const key = colorAt(x, y)
          .map((value) => value >> 2)
          .join(",");
        counts.set(key, (counts.get(key) || 0) + 1);
      }
    }
    const [mostCommon] = [...counts.entries()].reduce((best, entry) => (entry[1] > best[1] ? entry : best));
    const background = mostCommon.split(",").map((value) => Number(value) * 4 + 2);
    return { colorAt, background };
  }

  // Where a line of text sits: inside a bubble or on the chat background (like a group member's
  // name above their bubble), and whether that bubble is colorful (green, blue) or plain (white, gray).
  // Looks at the color just left and right of the text, which is the bubble's padding.
  function describeBubble(line, colors) {
    const middle = Math.round((line.bbox.y0 + line.bbox.y1) / 2);
    const sides = [colors.colorAt(line.bbox.x0 - BUBBLE_PADDING_SAMPLE, middle), colors.colorAt(line.bbox.x1 + BUBBLE_PADDING_SAMPLE, middle)];
    const bubbleSides = sides.filter((color) => colorDistance(color, colors.background) > BACKGROUND_TOLERANCE);
    return {
      inBubble: bubbleSides.length > 0,
      colorful: bubbleSides.some((color) => colorfulness(color) >= MIN_BUBBLE_COLORFULNESS),
    };
  }

  // Two senders can be the same person: "Them" is someone whose name wasn't seen (say, cut off at the
  // top of the screen), so it matches any name except "Me".
  function isSameSender(first, second) {
    return first === second || (first !== "Me" && second !== "Me" && (first === "Them" || second === "Them"));
  }

  // Cleans up the lines the text reader found, from top to bottom, dropping centered notices and unsure
  // readings, and notes where each remaining line sits. A line that's only a time or date is kept, with
  // `timestamp` saying what it means (see readTimestamp); other lines have timestamp null.
  function readChatLines(lines, areaWidth, colors, now = new Date()) {
    return [...lines]
      .sort((first, second) => first.bbox.y0 - second.bbox.y0)
      .map((line) => {
        // OCR often reads a lone capital I as a vertical bar.
        const text = line.text
          .replace(/\s+/g, " ")
          .trim()
          .replace(/(^|\s)\|(?=\s|$)/g, "$1I")
          .replace(SPACE_BETWEEN_CHINESE, "");
        const leftGap = line.bbox.x0;
        const rightGap = areaWidth - line.bbox.x1;
        const isCentered =
          Math.min(leftGap, rightGap) > areaWidth * CENTER_MIN_GAP && Math.abs(leftGap - rightGap) < areaWidth * CENTER_TOLERANCE;
        const timestamp = line.confidence >= MIN_CONFIDENCE ? readTimestamp(text, now) : null;
        return { ...line, text, isCentered, timestamp };
      })
      .filter((line) => line.timestamp || (isChatLine(line.text, line.confidence) && !line.isCentered))
      .map((line) => ({
        ...line,
        onRight: areaWidth - line.bbox.x1 < line.bbox.x0,
        ...(colors ? describeBubble(line, colors) : { inBubble: true, colorful: false }),
      }));
  }

  // Whether a screen shows a chat: a web page or document has its text on the background, not in
  // bubbles, and doesn't go back and forth between the two sides like a chat without bubbles does.
  function looksLikeChatScreen(lines, areaWidth, colors) {
    const readLines = readChatLines(lines, areaWidth, colors).filter((line) => !line.timestamp);
    const linesInBubbles = readLines.filter((line) => line.inBubble).length;
    if (linesInBubbles === 0) {
      const sideSwitches = readLines.filter((line, index) => index > 0 && line.onRight !== readLines[index - 1].onRight).length;
      return sideSwitches >= MIN_SIDE_SWITCHES;
    }
    const namesAboveBubbles = readLines.filter((line, index) => {
      const nextLine = readLines[index + 1];
      return !line.inBubble && !line.onRight && line.text.length <= MAX_NAME_LENGTH && nextLine && nextLine.inBubble;
    }).length;
    return linesInBubbles >= (readLines.length - namesAboveBubbles) * MIN_BUBBLE_TEXT_SHARE;
  }

  // How many different people wrote these messages. "Them" may be someone also seen by name.
  function countPeople(messages) {
    const senders = new Set(messages.map((message) => message.sender));
    const someoneIsNamed = [...senders].some((sender) => sender !== "Me" && sender !== "Them");
    if (someoneIsNamed) senders.delete("Them");
    return senders.size;
  }

  // Why these messages aren't enough for a verdict yet, in words for the user, or null when they are.
  function findConversationProblem(messages) {
    if (messages.length < MIN_MESSAGES_FOR_VERDICT) {
      return `Found ${messages.length} ${messages.length === 1 ? "message" : "messages"} so far. Scroll through the chat to add more.`;
    }
    if (countPeople(messages) < 2) {
      return "Only one person's messages are visible so far. Scroll until both sides of the conversation are on screen.";
    }
    return null;
  }

  // lines: [{ text, confidence, bbox: { x0, y0, x1, y1 } }] in pixels of an area areaWidth wide.
  // colors (optional): a createColorReader result for the same area. now: when the screen was read,
  // for turning "yesterday" or "Tuesday" into a date.
  // Returns [{ sender, text, day, clock, startsSegment }] from top to bottom. With colors, colorful bubbles
  // (WeChat green, iMessage blue) are "Me" and plain ones (white, gray) are other people; a name written
  // on the background just above a plain bubble (a group chat) becomes its sender, and other text outside
  // bubbles (menus, read receipts) is skipped. Without colors, or when no bubble is colorful,
  // bubbles hugging the right edge are "Me" and bubbles hugging the left edge are "Them".
  // Times: day (a Date at midnight) and clock ({ hours, minutes }) come from the time line above the
  // message on this screen, or from the time in the bubble's corner; either can be null. startsSegment
  // says whether a time line comes right before the message: true, false (another message comes right
  // before it), or undefined (it's the first thing on screen, so it isn't known).
  function linesToMessages(lines, areaWidth, colors = null, now = new Date()) {
    const readLines = readChatLines(lines, areaWidth, colors, now);
    const textLines = readLines.filter((line) => !line.timestamp);

    // If no bubble differs from the background, or none is colorful, colors can't tell senders apart.
    const bubblesVisible = textLines.some((line) => line.inBubble);
    const useColor = bubblesVisible && textLines.some((line) => line.colorful);

    const messages = [];
    let currentBubble = null;
    let nameAbove = null;
    // The last time line above, and whether it came right before the next message.
    let shownTime = null;
    let afterTimeLine = false;
    readLines.forEach((line) => {
      const lineHeight = line.bbox.y1 - line.bbox.y0;
      if (line.timestamp) {
        // A time on its own line inside the bubble just above is that bubble's time (WhatsApp).
        const isBubbleTime =
          colors &&
          line.inBubble &&
          !line.isCentered &&
          !line.timestamp.hasDate &&
          line.timestamp.clock &&
          currentBubble &&
          line.bbox.y0 - currentBubble.bottom < lineHeight * SAME_BUBBLE_GAP;
        if (isBubbleTime) {
          currentBubble.ownClock = line.timestamp.clock;
          currentBubble.bottom = line.bbox.y1;
          return;
        }
        shownTime = line.timestamp;
        afterTimeLine = true;
        currentBubble = null;
        nameAbove = null;
        return;
      }

      if (bubblesVisible && !line.inBubble) {
        if (!line.onRight && line.text.length <= MAX_NAME_LENGTH) nameAbove = line.text.replace(/[:：]$/, "").trim();
        currentBubble = null;
        return;
      }

      const isMine = useColor ? line.colorful : line.onRight;
      const continuesBubble =
        currentBubble &&
        currentBubble.isMine === isMine &&
        !nameAbove &&
        line.bbox.y0 - currentBubble.bottom < lineHeight * SAME_BUBBLE_GAP;

      if (continuesBubble) {
        currentBubble.text = joinWrappedLines(currentBubble.text, line.text);
        currentBubble.bottom = line.bbox.y1;
      } else {
        const sender = isMine ? "Me" : nameAbove || "Them";
        const startsSegment = afterTimeLine ? true : messages.length > 0 ? false : undefined;
        currentBubble = { isMine, sender, text: line.text, bottom: line.bbox.y1, shownTime, startsSegment, ownClock: null };
        messages.push(currentBubble);
        nameAbove = null;
        afterTimeLine = false;
      }
    });

    const trailingClocks = messages.map((message) => message.text.match(TRAILING_CLOCK));
    const timedBubbles = messages.filter((message, index) => message.ownClock || trailingClocks[index]).length;
    const timesInBubbles = Boolean(colors) && messages.length > 0 && timedBubbles >= messages.length * MIN_BUBBLES_WITH_TIME;

    return messages.map((message, index) => {
      let { text, ownClock: clock } = message;
      const trailing = trailingClocks[index];
      if (timesInBubbles && !clock && trailing) {
        clock = global.ChatParser.parseClock(trailing[1]);
        text = text.slice(0, trailing.index).trim();
      }
      const shown = message.shownTime || { day: null, clock: null };
      return { sender: message.sender, text, day: shown.day, clock: clock || shown.clock, startsSegment: message.startsSegment };
    });
  }

  // Combines what's known about two readings of the same message: a time line seen right before it on
  // either screen wins, since the text reader can miss a time line but doesn't invent one.
  function mergeStartsSegment(first, second) {
    if (first === true || second === true) return true;
    if (first === false || second === false) return false;
    return undefined;
  }

  // Each message's time as a Date, or null when it isn't known. A message with no time line right before
  // it shares the time of the message above it, even when that time line scrolled off screen long ago.
  function resolveTimes(messages) {
    let previous = { day: null, clock: null };
    return messages.map((message) => {
      const sharesPreviousTime = message.startsSegment === false;
      const day = message.day || (sharesPreviousTime ? previous.day : null);
      const clock = message.clock || (sharesPreviousTime ? previous.clock : null);
      previous = { day, clock };
      return day && clock ? new Date(day.getFullYear(), day.getMonth(), day.getDate(), clock.hours, clock.minutes) : null;
    });
  }

  function formatChatTime(time) {
    const twoDigits = (value) => String(value).padStart(2, "0");
    return `${time.getFullYear()}/${time.getMonth() + 1}/${time.getDate()}, ${time.getHours()}:${twoDigits(time.getMinutes())}`;
  }

  // "Name: message" lines. When any time is known, each line starts with it the way a WhatsApp export does
  // ("[2026/10/12, 21:41] Name: message"), with "[?]" where it isn't, so the analysis gets the times.
  function messagesToChatText(messages) {
    const times = resolveTimes(messages);
    if (times.every((time) => !time)) {
      return messages.map((message) => `${message.sender}: ${message.text}`).join("\n");
    }
    return messages
      .map((message, index) => `${times[index] ? `[${formatChatTime(times[index])}]` : "[?]"} ${message.sender}: ${message.text}`)
      .join("\n");
  }

  function linesToChatText(lines, areaWidth, colors = null, now = new Date()) {
    return messagesToChatText(linesToMessages(lines, areaWidth, colors, now));
  }

  // Only letters and digits, lowercased, so small differences in how a line is read don't matter.
  function compactText(text) {
    return text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  }

  // Share of characters that stay the same (1 = identical), from the edit distance.
  function similarity(first, second) {
    const longest = Math.max(first.length, second.length);
    if (longest === 0) return 1;
    let previousRow = Array.from({ length: second.length + 1 }, (_, index) => index);
    for (let row = 1; row <= first.length; row += 1) {
      const currentRow = [row];
      for (let column = 1; column <= second.length; column += 1) {
        const substitution = previousRow[column - 1] + (first[row - 1] === second[column - 1] ? 0 : 1);
        currentRow.push(Math.min(previousRow[column] + 1, currentRow[column - 1] + 1, substitution));
      }
      previousRow = currentRow;
    }
    return 1 - previousRow[second.length] / longest;
  }

  // The same bubble read on two screens. A bubble cut off at the top or bottom of the screen is
  // read as only part of its text, so one containing the other also counts.
  function isSameMessage(first, second) {
    if (!isSameSender(first.sender, second.sender)) return false;
    const [shorter, longer] = [compactText(first.text), compactText(second.text)].sort((a, b) => a.length - b.length);
    return (
      shorter === longer ||
      (shorter.length >= MIN_CUT_OFF_LENGTH && longer.includes(shorter)) ||
      similarity(shorter, longer) >= SAME_MESSAGE_SIMILARITY
    );
  }

  // Lines up the messages on the screen with the ones read before, wherever they overlap, so
  // scrolling up adds older messages in front and scrolling down adds newer ones at the end.
  // Returns { messages, connected }; connected is false when nothing overlaps (another chat, or
  // a scroll too far to line up), and then only the screen's messages are kept.
  function mergeScreens(previous, screen) {
    if (previous.length === 0) return { messages: screen, connected: true };

    let best = null;
    // offset: where the screen's first message sits in the earlier messages (negative = before them).
    for (let offset = 1 - screen.length; offset < previous.length; offset += 1) {
      let overlap = 0;
      let overlapLength = 0;
      let allMatch = true;
      for (let index = 0; index < screen.length && allMatch; index += 1) {
        const earlier = previous[offset + index];
        if (!earlier) continue;
        allMatch = isSameMessage(earlier, screen[index]);
        overlap += 1;
        overlapLength += compactText(screen[index].text).length;
      }
      // One short message like "ok" is too common to prove two screens overlap.
      const convincing = overlap >= 2 || overlapLength >= MIN_SINGLE_OVERLAP_LENGTH;
      // On a tie, the later position wins, since new messages arrive at the bottom.
      if (allMatch && convincing && (!best || overlap >= best.overlap)) best = { offset, overlap };
    }
    if (!best) return { messages: screen, connected: false };

    const before = screen.slice(0, Math.max(0, -best.offset));
    const after = screen.slice(previous.length - best.offset);
    // Where both have a message, keep the longer reading, since the other may have been cut off,
    // a real name over "Them", and whatever each screen showed about its time.
    const middle = previous.map((message, index) => {
      const onScreen = screen[index - best.offset];
      if (!onScreen) return message;
      return {
        sender: message.sender === "Them" ? onScreen.sender : message.sender,
        text: compactText(onScreen.text).length > compactText(message.text).length ? onScreen.text : message.text,
        day: message.day || onScreen.day || null,
        clock: message.clock || onScreen.clock || null,
        startsSegment: mergeStartsSegment(message.startsSegment, onScreen.startsSegment),
      };
    });
    return { messages: [...before, ...middle, ...after], connected: true };
  }

  // Tesseract.js v5 returns a flat `lines` list; newer versions only nest them inside `blocks`.
  function collectLines(data) {
    if (Array.isArray(data.lines) && data.lines.length > 0) return data.lines;
    return (data.blocks || []).flatMap((block) => (block.paragraphs || []).flatMap((paragraph) => paragraph.lines || []));
  }

  function thumbnailOf(canvas) {
    const thumbnail = document.createElement("canvas");
    thumbnail.width = THUMBNAIL_WIDTH;
    thumbnail.height = THUMBNAIL_HEIGHT;
    const context = thumbnail.getContext("2d", { willReadFrequently: true });
    context.drawImage(canvas, 0, 0, THUMBNAIL_WIDTH, THUMBNAIL_HEIGHT);
    const pixels = context.getImageData(0, 0, THUMBNAIL_WIDTH, THUMBNAIL_HEIGHT).data;
    const brightness = new Uint8Array(THUMBNAIL_WIDTH * THUMBNAIL_HEIGHT);
    for (let index = 0; index < brightness.length; index += 1) {
      brightness[index] = (pixels[index * 4] + pixels[index * 4 + 1] + pixels[index * 4 + 2]) / 3;
    }
    return brightness;
  }

  function averageDifference(first, second) {
    let total = 0;
    for (let index = 0; index < first.length; index += 1) total += Math.abs(first[index] - second[index]);
    return total / first.length;
  }

  // Finds where a chat list sidebar ends (WeChat, WhatsApp, Messenger…), as a fraction of the width.
  // A panel edge is a column where the color changes on almost every row, which text and
  // bubbles never do. Returns the rightmost edge in the left part of the window, or null.
  function findSidebarEdge(pixels, width, height) {
    const brightnessAt = (x, y) => {
      const index = (y * width + x) * 4;
      return (pixels[index] + pixels[index + 1] + pixels[index + 2]) / 3;
    };
    // Skip the top and bottom, where a window title bar or status bar can cross the whole width.
    const firstRow = Math.floor(height * SIDEBAR_SKIP_EDGE_ROWS);
    const lastRow = Math.ceil(height * (1 - SIDEBAR_SKIP_EDGE_ROWS));
    const rowStep = Math.max(1, Math.floor((lastRow - firstRow) / SIDEBAR_SAMPLE_ROWS));
    const sampledRows = Math.ceil((lastRow - firstRow) / rowStep);

    let edge = null;
    const firstColumn = Math.max(1, Math.round(width * SIDEBAR_MIN_WIDTH));
    const lastColumn = Math.round(width * SIDEBAR_MAX_WIDTH);
    for (let x = firstColumn; x <= lastColumn; x += 1) {
      let changedRows = 0;
      for (let y = firstRow; y < lastRow; y += rowStep) {
        if (Math.abs(brightnessAt(x, y) - brightnessAt(x - 1, y)) >= SIDEBAR_EDGE_CONTRAST) changedRows += 1;
      }
      if (changedRows >= sampledRows * SIDEBAR_EDGE_ROW_SHARE) edge = x;
    }
    // Start just past the edge so a divider line itself isn't read.
    return edge === null ? null : Math.min(1, (edge + 2) / width);
  }

  // Finds the chat's title bar (contact name) and typing box, which are split from the messages by
  // a line across the whole chat. Looks at columns from `left` (a fraction) to the right edge.
  // Returns { top, bottom } as fractions of the height: where the messages start and end.
  function findMessageRows(pixels, width, height, left = 0) {
    const brightnessAt = (x, y) => {
      const index = (y * width + x) * 4;
      return (pixels[index] + pixels[index + 1] + pixels[index + 2]) / 3;
    };
    const firstColumn = Math.round(width * left);
    const columnStep = Math.max(1, Math.floor((width - firstColumn) / SIDEBAR_SAMPLE_ROWS));
    const isEdgeRow = (y) => {
      let sampled = 0;
      let changed = 0;
      for (let x = firstColumn; x < width; x += columnStep) {
        sampled += 1;
        if (Math.abs(brightnessAt(x, y) - brightnessAt(x, y - 1)) >= SIDEBAR_EDGE_CONTRAST) changed += 1;
      }
      return changed >= sampled * SIDEBAR_EDGE_ROW_SHARE;
    };

    let top = 0;
    for (let y = 1; y < height * TITLE_BAR_MAX_HEIGHT; y += 1) {
      if (isEdgeRow(y)) top = (y + 2) / height;
    }
    let bottom = 1;
    for (let y = height - 1; y > height * (1 - TYPING_BOX_MAX_HEIGHT); y -= 1) {
      if (isEdgeRow(y)) bottom = (y - 1) / height;
    }
    return { top, bottom };
  }

  // The part of a chat app window that holds just the messages, past any sidebar, title bar or typing box.
  // Returns an area as fractions of the window, or null when none of those were found.
  function findChatArea(pixels, width, height) {
    const sidebarEdge = findSidebarEdge(pixels, width, height);
    const left = sidebarEdge === null ? 0 : sidebarEdge;
    const { top, bottom } = findMessageRows(pixels, width, height, left);
    if (left === 0 && top === 0 && bottom === 1) return null;
    return { left, top, width: 1 - left, height: bottom - top };
  }

  // Lets the user drag a box on the preview to pick the part of the window to read. The box always
  // ends up showing the area really being read. onPick(area) gets fractions: { left, top, width, height }.
  // show(area) draws an area picked some other way; show(null) means no box.
  function createAreaPicker({ frame, box, onPick }) {
    let dragStart = null;
    let currentArea = null;

    function draw(area) {
      box.hidden = !area;
      if (!area) return;
      Object.assign(box.style, {
        left: `${area.left * 100}%`,
        top: `${area.top * 100}%`,
        width: `${area.width * 100}%`,
        height: `${area.height * 100}%`,
      });
    }

    function show(area) {
      currentArea = area;
      draw(area);
    }

    function pointerFraction(event) {
      const rect = frame.getBoundingClientRect();
      return {
        x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
        y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
      };
    }

    function areaBetween(start, end) {
      return {
        left: Math.min(start.x, end.x),
        top: Math.min(start.y, end.y),
        width: Math.abs(end.x - start.x),
        height: Math.abs(end.y - start.y),
      };
    }

    frame.addEventListener("pointerdown", (event) => {
      dragStart = pointerFraction(event);
      frame.setPointerCapture(event.pointerId);
    });
    frame.addEventListener("pointermove", (event) => {
      if (dragStart) draw(areaBetween(dragStart, pointerFraction(event)));
    });
    frame.addEventListener("pointerup", (event) => {
      if (!dragStart) return;
      const area = areaBetween(dragStart, pointerFraction(event));
      dragStart = null;
      if (area.width < MIN_PICKED_AREA_SIZE || area.height < MIN_PICKED_AREA_SIZE) {
        draw(currentArea);
        return;
      }
      show(area);
      onPick(area);
    });
    frame.addEventListener("pointercancel", () => {
      dragStart = null;
      draw(currentArea);
    });

    return { show };
  }

  // onChatText(text, { startedOver }) runs whenever the conversation read so far changes and is enough
  // for a verdict. It holds every message seen since watching started, in order, not just the ones on
  // screen; startedOver is true when a screen since the last result didn't overlap what was read before,
  // so only that screen's messages were kept. Until then, onStatus says what's missing and the last
  // result stands.
  // onStatus(message, kind) reports progress.
  // onStop() runs when watching ends, including when the browser's own "Stop sharing" bar is used.
  // onAreaFound(area) runs when the chat area is picked automatically: just the messages, past any sidebar,
  // title bar or typing box, or null when none of those were found and the whole window is read.
  // now() gives the current time, for turning "yesterday" into a date; tests pass a fixed one.
  function createScreenWatcher({ video, onChatText, onStatus, onStop, onAreaFound, now = () => new Date() }) {
    let stream = null;
    let timer = null;
    let workerPromise = null;
    let isReading = false;
    let lastThumbnail = null;
    let lastChatText = "";
    let messagesSoFar = [];
    // True while the status says why the current screen isn't giving a verdict.
    let isHoldingBack = false;
    // True when the chat started over but no result has said so yet, since a verdict can be held back.
    let hasUnreportedStartOver = false;
    // Area to read, as fractions of the shared window: { left, top, width, height }.
    let readArea = WHOLE_WINDOW;
    // Once the user picks an area (or the whole window) themselves, stop picking it automatically.
    let userPickedArea = false;
    // The frame size the sidebar was last found at, so it's found again after a resize.
    let sidebarCheckedAtSize = "";

    function isWatching() {
      return stream !== null;
    }

    async function start() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
        throw new Error("This browser can't share a window. Use Chrome or Edge on a computer.");
      }
      if (!global.Tesseract) throw new Error("The text reader didn't load. Check your internet connection and reload the page.");
      stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 5 }, audio: false });
      stream.getVideoTracks()[0].addEventListener("ended", stop);
      video.srcObject = stream;
      await video.play();
      readArea = WHOLE_WINDOW;
      userPickedArea = false;
      sidebarCheckedAtSize = "";
      messagesSoFar = [];
      lastChatText = "";
      isHoldingBack = false;
      hasUnreportedStartOver = false;

      onStatus("Loading the English and Chinese text reader (the first time can take up to a minute)…");
      workerPromise = workerPromise || global.Tesseract.createWorker("eng+chi_sim");
      try {
        await workerPromise;
      } catch (error) {
        // Forget the failed download so the next try starts a new one.
        workerPromise = null;
        console.error(error);
        throw new Error("The text reader couldn't download. Check your internet connection and try again.");
      }
      if (!isWatching()) return;
      onStatus("Watching. New messages are read automatically.", "success");
      timer = setInterval(checkForChanges, CHECK_INTERVAL_MS);
      checkForChanges();
    }

    function stop() {
      if (!isWatching()) return;
      clearInterval(timer);
      stream.getTracks().forEach((track) => track.stop());
      stream = null;
      video.srcObject = null;
      lastThumbnail = null;
      onStatus("Stopped watching.");
      if (onStop) onStop();
    }

    function setReadArea(area) {
      readArea = area;
      userPickedArea = true;
      lastThumbnail = null;
      checkForChanges();
    }

    function findChatAreaIfNeeded() {
      const size = `${video.videoWidth}x${video.videoHeight}`;
      if (userPickedArea || size === sidebarCheckedAtSize) return;
      sidebarCheckedAtSize = size;

      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      context.drawImage(video, 0, 0);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      const chatArea = findChatArea(pixels, canvas.width, canvas.height);
      readArea = chatArea || WHOLE_WINDOW;
      lastThumbnail = null;
      if (onAreaFound) onAreaFound(chatArea);
    }

    function captureReadArea() {
      const canvas = document.createElement("canvas");
      const sourceX = readArea.left * video.videoWidth;
      const sourceY = readArea.top * video.videoHeight;
      canvas.width = Math.max(1, Math.round(readArea.width * video.videoWidth));
      canvas.height = Math.max(1, Math.round(readArea.height * video.videoHeight));
      canvas.getContext("2d").drawImage(video, sourceX, sourceY, canvas.width, canvas.height, 0, 0, canvas.width, canvas.height);
      return canvas;
    }

    function holdBackVerdict(message, kind = "info") {
      isHoldingBack = true;
      onStatus(lastChatText ? `${message} The result shown is from the last chat that could be read.` : message, kind);
    }

    async function checkForChanges() {
      if (!isWatching() || isReading || !workerPromise || video.videoWidth === 0) return;

      findChatAreaIfNeeded();
      const canvas = captureReadArea();
      const thumbnail = thumbnailOf(canvas);
      if (lastThumbnail && averageDifference(thumbnail, lastThumbnail) < CHANGE_THRESHOLD) return;
      lastThumbnail = thumbnail;

      isReading = true;
      const streamBeingRead = stream;
      try {
        const worker = await workerPromise;
        const { data } = await worker.recognize(canvas, {}, { blocks: true });
        // Watching stopped, or started over on a new screen, while this was being read.
        if (stream !== streamBeingRead) return;
        const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
        const colors = createColorReader(pixels, canvas.width, canvas.height);
        const screenLines = collectLines(data);
        const screenMessages = linesToMessages(screenLines, canvas.width, colors, now());
        if (screenMessages.length === 0) {
          onStatus("Watching, but no chat messages are visible. Make sure the chat is on screen.");
          return;
        }
        if (!looksLikeChatScreen(screenLines, canvas.width, colors)) {
          holdBackVerdict(NOT_A_CHAT_MESSAGE, "error");
          return;
        }
        const merged = mergeScreens(messagesSoFar, screenMessages);
        if (!merged.connected) hasUnreportedStartOver = true;
        messagesSoFar = merged.messages;
        const problem = findConversationProblem(messagesSoFar);
        if (problem) {
          holdBackVerdict(problem);
          return;
        }
        const startedOver = hasUnreportedStartOver;
        hasUnreportedStartOver = false;
        const chatText = messagesToChatText(messagesSoFar);
        if (chatText !== lastChatText) {
          lastChatText = chatText;
          isHoldingBack = false;
          onChatText(chatText, { startedOver });
        } else if (isHoldingBack) {
          // Back on the chat already showing, so the reason for holding back no longer applies.
          isHoldingBack = false;
          onStatus("Watching. New messages are read automatically.", "success");
        }
      } catch (error) {
        console.error(error);
        onStatus("Couldn't read the screen just now. Still trying…", "error");
      } finally {
        isReading = false;
      }
    }

    return { start, stop, isWatching, setReadArea };
  }

  global.ScreenReader = {
    createScreenWatcher,
    createAreaPicker,
    createColorReader,
    linesToMessages,
    linesToChatText,
    looksLikeChatScreen,
    findConversationProblem,
    mergeScreens,
    findSidebarEdge,
    findChatArea,
  };
})(window);
