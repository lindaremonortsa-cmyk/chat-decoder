// Turns a pasted chat or an exported file into a list of messages:
// [{ sender, text, time (Date or null), isMedia, mediaKind, mediaDescription }]
(function (global) {
  "use strict";

  // "10/12/26", "2026/10/12", or Chinese "2026年10月12日".
  const DATE = String.raw`(?:\d{1,4}[\/.\-]\d{1,2}[\/.\-]\d{1,4}|\d{4}年\d{1,2}月\d{1,2}日)`;
  // Chinese phones put the part of the day before the time: "下午9:41" is 9:41 PM.
  const CHINESE_DAY_PART = "上午|下午|凌晨|早上|中午|晚上";
  const TIME = String.raw`(?:(?:${CHINESE_DAY_PART})\s*)?\d{1,2}:\d{2}(?::\d{2})?(?:\s*[AaPp]\.?\s?[Mm]\.?)?`;

  // Chinese text uses a full-width colon ("小明：你好"), so names stop at either colon.
  // WhatsApp on iPhone: "[10/12/26, 9:41:03 PM] Name: message"
  const WHATSAPP_BRACKET = new RegExp(`^\\[(${DATE}),?\\s+(${TIME})\\]\\s*([^:：]{1,50})[:：]\\s?(.*)$`);
  // WhatsApp on Android: "10/12/26, 9:41 PM - Name: message"
  const WHATSAPP_DASH = new RegExp(`^(${DATE}),?\\s+(${TIME})\\s+[-–]\\s+([^:：]{1,50})[:：]\\s?(.*)$`);
  // Screen sharing writes "[?] Name: message" for a message whose time wasn't on screen, among timed ones.
  const UNKNOWN_TIME = /^\[\?\]\s*([^:：]{1,50})[:：]\s?(.*)$/;
  // A WhatsApp line with a timestamp but no sender is a system notice ("X added Y").
  const WHATSAPP_SYSTEM = new RegExp(`^(?:\\[${DATE},?\\s+${TIME}\\]|${DATE},?\\s+${TIME}\\s+[-–])`);
  // Some notices do have a colon ("Priya changed the subject to: Dinner"), which makes them look like a sender.
  const WHATSAPP_NOTICE_SENDER = /\bchanged (the subject|the group|this group)|(修改|更改)了?群/i;
  // Lines WhatsApp writes under someone's name, though that person didn't write them.
  const WHATSAPP_NOTICE_TEXT = /^(this message was deleted\.?|you deleted this message\.?|missed (voice|video|group voice|group video) call.*|此消息已删除。?|你删除了此消息。?|未接(语音|视频)通话.*)$/i;
  const WHATSAPP_EDITED_NOTE = /\s*<(this message was edited|此消息已编辑|已编辑此消息)>\s*$/i;
  // Plain "Name: message" lines, the format most people get when copying a chat.
  // An English colon needs a space after it (so "9:41" isn't a name); a Chinese one doesn't.
  const NAME_COLON = /^([^:：]{1,30})(?::\s+|：\s*)(.+)$/;
  // A line in an email thread that's a header, not the message. Also how a raw .eml file's headers look.
  const EMAIL_HEADER_NAMES = String.raw`To|Cc|Bcc|Date|Sent|Subject|Reply-To|In-Reply-To|References|Message-ID|MIME-Version|Content-[\w-]+|Received|Return-Path|DKIM-Signature|Thread-[\w-]+|X-[\w-]+`;
  const EMAIL_HEADER = new RegExp(`^(?:${EMAIL_HEADER_NAMES}):`, "i");
  // A "From:" line only means an email when another header follows it, so a chat can mention "From: Mom".
  const EMAIL_FROM_AND_HEADER = new RegExp(`^From:\\s.*\\n(?:${EMAIL_HEADER_NAMES}):`, "mi");
  // Words that start a line in forwarded text, never a person's name.
  const NOT_A_SENDER_NAME = /^(from|to|cc|bcc|subject|date|sent)$/i;
  // English and Chinese WhatsApp placeholders ("<Media omitted>", "图片已忽略"), photos and files exported
  // along with the chat ("<attached: 0012-PHOTO.jpg>", "IMG-01.jpg (file attached)"), and WeChat's "[图片]".
  const MEDIA_PLACEHOLDER =
    /^(<?(media omitted|(image|video|audio|sticker|gif|document) omitted)>?|<[^<>]*(省略|忽略)[^<>]*>|(图片|视频|音频|贴纸|文件|文档|GIF)已?(忽略|省略)|\[(图片|表情|动画表情|语音|视频|文件)\]|<(attached|附件)[:：][^<>]*>|\S.*[（(](file attached|文件已附加)[)）])$/i;
  // Which kind of media a placeholder is, in English and Chinese, including WhatsApp's attached file names
  // (STK- stickers are .webp, PTT- voice notes are .opus).
  const STICKER_PLACEHOLDER = /sticker|gif|贴纸|表情|\bSTK-|\.webp\b/i;
  const VOICE_PLACEHOLDER = /audio|voice|语音|音频|\bPTT-|\bAUD-|\.(opus|m4a|mp3|ogg)\b/i;
  const VIDEO_PLACEHOLDER = /video|视频|\bVID-|\.(mp4|mov)\b/i;
  const SCREENSHOT_PLACEHOLDER = /screenshot|截图|截屏/i;
  const MEME_PLACEHOLDER = /\bmeme\b|梗图/i;
  const PHOTO_PLACEHOLDER = /image|photo|\bpic(ture)?\b|图片|照片|\bIMG-|\.(jpe?g|png|heic)\b/i;
  const MEDIA_LABELS = {
    sticker: "[sticker]",
    voice: "[voice message]",
    video: "[video]",
    screenshot: "[screenshot]",
    meme: "[meme]",
    photo: "[photo]",
    media: "[media]",
  };
  // A picture described by hand, since exports leave the pictures out: "[sticker: crying laughing cat]",
  // "[截图：电影时间]". The word before the colon says what kind it is (see js/image-reading.js).
  const DESCRIBED_MEDIA = /^\[(sticker|photo|image|picture|pic|screenshot|meme|gif|表情包?|动画表情|贴纸|图片|照片|截图|截屏|梗图)\s*[:：]\s*([^[\]]+?)\s*\]$/i;
  const LIKELY_MY_NAME = /^(me|you|我)$/i;
  const INVISIBLE_MARKS = /[‎‏﻿]/g;

  class ChatParseError extends Error {}

  function parseConversation(rawInput) {
    const input = String(rawInput || "").replace(INVISIBLE_MARKS, "").replace(/\r\n?/g, "\n").trim();
    if (!input) {
      throw new ChatParseError("Paste a conversation first, or try the sample chat.");
    }

    let result;
    if (input.startsWith("{") || /^\[\s*\{/.test(input)) {
      result = parseJsonExport(input);
    } else if (!isWhatsAppChat(input) && (input.startsWith("From:") || EMAIL_FROM_AND_HEADER.test(input))) {
      result = parseEmailThread(input);
    } else {
      result = parseTextChat(input);
    }

    if (result.messages.length === 0) {
      throw new ChatParseError(
        "Couldn't find any messages. Put each message on its own line like \"Alex: hey!\", " +
          "or upload a WhatsApp .txt, Instagram/Discord .json, or email thread."
      );
    }
    result.participants = [...new Set(result.messages.map((message) => message.sender))];
    return result;
  }

  function isWhatsAppChat(input) {
    return input.split("\n").some((line) => WHATSAPP_BRACKET.test(line) || WHATSAPP_DASH.test(line));
  }

  function parseTextChat(input) {
    const lines = input.split("\n");
    return isWhatsAppChat(input) ? parseWhatsApp(lines) : parseNameColon(lines);
  }

  // Who "you" are in this chat, and why: { name, reason }. In order: the person you chose during this
  // visit ("chosen"), whoever's called Me, You or 我 ("likely"), the newest of the names you picked on
  // earlier visits (`rememberedNames`, newest first; "remembered"), else the first person ("first").
  function pickMyName(participants, chosenName, rememberedNames = []) {
    if (participants.includes(chosenName)) return { name: chosenName, reason: "chosen" };
    const likely = participants.find((name) => LIKELY_MY_NAME.test(name));
    if (likely) return { name: likely, reason: "likely" };
    const remembered = rememberedNames.find((name) => participants.includes(name));
    if (remembered) return { name: remembered, reason: "remembered" };
    return { name: participants[0], reason: "first" };
  }

  function parseWhatsApp(lines) {
    const { rawMessages, skippedCount } = collectMessages(lines, (line) => {
      const match = line.match(WHATSAPP_BRACKET) || line.match(WHATSAPP_DASH);
      if (match && !WHATSAPP_NOTICE_SENDER.test(match[3]) && !WHATSAPP_NOTICE_TEXT.test(match[4].trim())) {
        return { sender: match[3].trim(), text: match[4], rawDate: match[1], rawTime: match[2] };
      }
      const untimed = line.match(UNKNOWN_TIME);
      if (untimed) return { sender: untimed[1].trim(), text: untimed[2], rawDate: null, rawTime: null };
      return WHATSAPP_SYSTEM.test(line) ? "skip" : null;
    });

    // WhatsApp writes dates in the phone's locale; a first number over 12 means day/month order.
    const dayFirst = rawMessages.some((message) => message.rawDate && Number(message.rawDate.split(/[\/.\-年]/)[0]) > 12);
    const timeOf = (message) => (message.rawDate ? parseDateTime(message.rawDate, message.rawTime, dayFirst) : null);
    return {
      format: "WhatsApp",
      messages: rawMessages.map((message) => createMessage(message.sender, message.text.replace(WHATSAPP_EDITED_NOTE, ""), timeOf(message))),
      skippedCount,
    };
  }

  function parseNameColon(lines) {
    // Count possible names first, so a line like "Note: bring snacks" inside
    // a message isn't mistaken for a new sender called "Note".
    const nameCounts = new Map();
    lines.forEach((line) => {
      const match = line.match(NAME_COLON);
      if (match && !/https?$/i.test(match[1]) && !NOT_A_SENDER_NAME.test(match[1].trim())) {
        const name = match[1].trim();
        nameCounts.set(name, (nameCounts.get(name) || 0) + 1);
      }
    });
    const totalMatches = [...nameCounts.values()].reduce((sum, count) => sum + count, 0);
    // When every line starts with a name (like text read from a shared screen), none is part of
    // another message, so someone who wrote only once still counts. A forwarded "From: Sam" isn't a name.
    const nonEmptyLines = lines.filter((line) => line.trim() && !NOT_A_SENDER_NAME.test((line.match(NAME_COLON) || [])[1]?.trim() || ""));
    const everyLineNamed = totalMatches === nonEmptyLines.length;
    const senders = new Set(
      [...nameCounts].filter(([, count]) => count >= 2 || totalMatches <= 2 || everyLineNamed).map(([name]) => name)
    );

    const { rawMessages, skippedCount } = collectMessages(lines, (line) => {
      const match = line.match(NAME_COLON);
      return match && senders.has(match[1].trim()) ? { sender: match[1].trim(), text: match[2] } : null;
    });
    return {
      format: "Pasted text",
      messages: rawMessages.map((message) => createMessage(message.sender, message.text, null)),
      skippedCount,
    };
  }

  // Walks the lines; a line that doesn't start a new message continues the previous one.
  // Notices and lines before the first message belong to nobody, so they're only counted as skipped.
  function collectMessages(lines, matchLine) {
    const rawMessages = [];
    let skippedCount = 0;
    lines.forEach((line) => {
      const match = matchLine(line);
      if (match === "skip") {
        skippedCount++;
      } else if (match) {
        rawMessages.push(match);
      } else if (line.trim()) {
        if (rawMessages.length > 0) {
          rawMessages[rawMessages.length - 1].text += "\n" + line.trim();
        } else {
          skippedCount++;
        }
      }
    });
    return { rawMessages, skippedCount };
  }

  function parseJsonExport(input) {
    let data;
    try {
      data = JSON.parse(input);
    } catch {
      throw new ChatParseError("That looks like a JSON file, but it couldn't be read. Is the file complete?");
    }
    const rawMessages = Array.isArray(data) ? data : data.messages;
    if (!Array.isArray(rawMessages)) {
      throw new ChatParseError("This JSON file doesn't contain a list of messages.");
    }

    const isInstagram = rawMessages.some((item) => "sender_name" in item);
    const items = rawMessages.map((item) => {
      const author = item.author || {};
      let sender = item.sender_name || author.nickname || author.name || item.sender || item.from;
      let text = item.content ?? item.text ?? item.message ?? "";
      if (isInstagram) {
        sender = fixInstagramEncoding(sender);
        text = fixInstagramEncoding(text);
      }
      const hasAttachment = Boolean(
        item.sticker || (item.stickers || []).length || item.photos || item.videos || item.audio_files || item.share || (item.attachments || []).length
      );
      const time = toDate(item.timestamp_ms ?? item.timestamp ?? item.date ?? item.time);
      return { sender, text: String(text), time, hasAttachment, attachmentPlaceholder: attachmentPlaceholder(item) };
    });
    const itemsWithSender = items.filter((item) => typeof item.sender === "string" && item.sender.trim());
    const messages = itemsWithSender
      .filter((item) => !/^(reacted .+ to your message|liked a message)$/i.test(item.text))
      .filter((item) => item.text.trim() || item.hasAttachment)
      .map((item) => createMessage(item.sender.trim(), item.text || item.attachmentPlaceholder, item.time, !item.text));

    return {
      format: isInstagram ? "Instagram" : "JSON export",
      messages: sortByTimeIfPossible(messages),
      skippedCount: items.length - itemsWithSender.length,
    };
  }

  // Instagram exports store UTF-8 bytes as separate characters ("ðŸ˜‚" instead of "😂").
  function fixInstagramEncoding(value) {
    if (typeof value !== "string" || [...value].some((character) => character.charCodeAt(0) > 255)) {
      return value;
    }
    try {
      const bytes = Uint8Array.from(value, (character) => character.charCodeAt(0));
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return value;
    }
  }

  function parseEmailThread(input) {
    const blocks = input.split(/\n(?=From:\s)/).filter((block) => /^From:\s/.test(block.trim()));
    const messages = blocks
      .map((block) => {
        const lines = block.trim().split("\n");
        const fromMatch = lines[0].match(/^From:\s*"?([^"<]*?)"?\s*(?:<([^>]+)>)?\s*$/);
        const sender = (fromMatch && (fromMatch[1].trim() || fromMatch[2])) || lines[0].slice(5).trim();

        // Headers come first. A long header continues on indented lines; blank lines may sit between pasted headers.
        let lineIndex = 1;
        let time = null;
        let afterHeader = true;
        while (lineIndex < lines.length) {
          const line = lines[lineIndex];
          const isBlank = !line.trim();
          const continuesHeader = afterHeader && /^[ \t]/.test(line);
          if (!isBlank && !continuesHeader && !EMAIL_HEADER.test(line)) break;
          const dateMatch = line.match(/^(?:Date|Sent):\s*(.+)$/i);
          if (dateMatch) {
            time = toDate(dateMatch[1].replace(/\s+at\s+/i, " "));
          }
          afterHeader = !isBlank;
          lineIndex++;
        }

        const bodyLines = [];
        for (const line of lines.slice(lineIndex)) {
          if (/^On .+wrote:\s*$/.test(line) || /^-{2,}\s*Original Message/i.test(line) || line.startsWith(">")) {
            break;
          }
          bodyLines.push(line);
        }
        return createMessage(sender, bodyLines.join("\n").trim(), time);
      })
      .filter((message) => message.text);

    return { format: "Email thread", messages: sortByTimeIfPossible(messages), skippedCount: 0 };
  }

  function createMessage(sender, text, time, isMedia = false) {
    const cleanText = String(text).trim();
    const described = cleanText.match(DESCRIBED_MEDIA);
    if (described) {
      const mediaKind = mediaKindOf(described[1]);
      const mediaDescription = described[2];
      return { sender, text: `[${mediaKind}: ${mediaDescription}]`, time, isMedia: true, mediaKind, mediaDescription };
    }
    const looksLikeMedia = isMedia || MEDIA_PLACEHOLDER.test(cleanText);
    if (!looksLikeMedia) return { sender, text: cleanText, time, isMedia: false, mediaKind: null, mediaDescription: null };
    const mediaKind = mediaKindOf(cleanText);
    return { sender, text: MEDIA_LABELS[mediaKind], time, isMedia: true, mediaKind, mediaDescription: null };
  }

  // What a media placeholder stands for: "sticker", "voice", "video", "screenshot", "meme", "photo", or
  // "media" when it doesn't say. Stickers come first, since WeChat's "[动画表情]" and WhatsApp's sticker
  // files would also look like photos, and screenshots before photos, since they're .png files too.
  function mediaKindOf(placeholder) {
    if (STICKER_PLACEHOLDER.test(placeholder)) return "sticker";
    if (VOICE_PLACEHOLDER.test(placeholder)) return "voice";
    if (VIDEO_PLACEHOLDER.test(placeholder)) return "video";
    if (SCREENSHOT_PLACEHOLDER.test(placeholder)) return "screenshot";
    if (MEME_PLACEHOLDER.test(placeholder)) return "meme";
    if (PHOTO_PLACEHOLDER.test(placeholder)) return "photo";
    return "media";
  }

  // Instagram and Discord JSON say what was attached in fields, not text; this turns that into a placeholder.
  function attachmentPlaceholder(item) {
    if (item.sticker || (item.stickers || []).length) return "sticker omitted";
    if (item.audio_files) return "audio omitted";
    if (item.videos) return "video omitted";
    if (item.photos) return "image omitted";
    return "media omitted";
  }

  function parseDateTime(dateText, timeText, dayFirst) {
    const parts = dateText.split(/[\/.\-年月日]/).filter(Boolean).map(Number);
    let year;
    let month;
    let day;
    if (parts[0] > 31) {
      [year, month, day] = parts;
    } else if (dayFirst) {
      [day, month, year] = parts;
    } else {
      [month, day, year] = parts;
    }
    if (year < 100) {
      year += 2000;
    }
    const clock = parseClock(timeText);
    if (!clock) {
      return null;
    }
    const date = new Date(year, month - 1, day, clock.hours, clock.minutes, clock.seconds);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  // The time of day in "9:41 PM", "21:41:03" or "下午9:41", as 24-hour { hours, minutes, seconds }, or null.
  // A screen's text reader may also read the colon as "：" or ".".
  function parseClock(timeText) {
    const timeMatch = timeText.match(/(\d{1,2})[:：.](\d{2})(?:[:：.](\d{2}))?\s*([AaPp])?/);
    if (!timeMatch) {
      return null;
    }
    let hours = Number(timeMatch[1]);
    const minutes = Number(timeMatch[2]);
    if (hours > 23 || minutes > 59) {
      return null;
    }
    const meridiem = (timeMatch[4] || "").toLowerCase();
    const dayPart = (timeText.match(new RegExp(CHINESE_DAY_PART)) || [""])[0];
    // 中午 ("noon") covers 11:00 to 1:59, so 中午1:00 is 13:00 but 中午11:30 stays 11:30.
    const isAfternoon = meridiem === "p" || dayPart === "下午" || dayPart === "晚上" || (dayPart === "中午" && hours < 11);
    const isMorning = meridiem === "a" || dayPart === "上午" || dayPart === "早上" || dayPart === "凌晨";
    if (isAfternoon && hours < 12) {
      hours += 12;
    } else if (isMorning && hours === 12) {
      hours = 0;
    }
    return { hours, minutes, seconds: Number(timeMatch[3] || 0) };
  }

  function toDate(value) {
    if (value === undefined || value === null || value === "") {
      return null;
    }
    const date = new Date(typeof value === "number" && value < 1e12 ? value * 1000 : value);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  function sortByTimeIfPossible(messages) {
    if (messages.every((message) => message.time)) {
      return [...messages].sort((first, second) => first.time - second.time);
    }
    return messages;
  }

  const api = { parseConversation, pickMyName, parseClock, ChatParseError };
  global.ChatParser = api;
  if (typeof module !== "undefined") {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
