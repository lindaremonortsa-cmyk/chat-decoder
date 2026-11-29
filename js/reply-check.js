// "Check my reply before sending": reads a message you're about to send in a one-on-one chat
// and says how it comes across (its tone) and what might land badly, using the same rules as
// the rest of the analysis. Nothing is sent anywhere, and the message isn't rewritten.
(function (global) {
  "use strict";

  // A draft this many times longer than their usual message (and at least this many words) is "much longer".
  const MUCH_LONGER_RATIO = 3;
  const LONG_DRAFT_WORDS = 12;
  // Shorter than a third of their usual message, when they usually write at least this much.
  const MUCH_SHORTER_RATIO = 1 / 3;
  const CHATTY_AVERAGE_WORDS = 6;
  // Their usual length is only trusted once they've sent this many messages.
  const ENOUGH_MESSAGES = 3;
  const TOO_MANY_QUESTIONS = 3;
  const TOO_MANY_EXCLAMATIONS = /[!！]{3,}/;
  // Leaves the plan open instead of suggesting one.
  const VAGUE_PLAN = /\b(whenever|any ?time|some ?time|at some point|one of these days|one day)\b|随时|有空再|改天/i;

  const WORDS = {
    crush: { affectionateTone: "🥰 Sweet", affectionNote: "Says something sweet: a clear, warm sign." },
    friend: { affectionateTone: "🤗 Kind", affectionNote: "Says something kind: friends like hearing that." },
  };

  function plural(count, word) {
    return `${count} ${word}${count === 1 ? "" : "s"}`;
  }

  function countQuestions(text) {
    return (text.match(/[?？]+/g) || []).length;
  }

  // How the draft comes across, in a few words.
  function toneFor(details, questions, words) {
    if (details.sentiment === "negative") return "😟 Sounds upset";
    if (details.noncommittal) return "🤷 Sounds unsure";
    if (details.showsAffection) return words.affectionateTone;
    if (details.enthusiastic && questions >= TOO_MANY_QUESTIONS) return "🔥 Very eager";
    if (details.isDry) return "😐 A bit dry";
    if (details.enthusiastic || details.laughs || details.sentiment === "positive") return "😊 Warm and friendly";
    return "🙂 Calm and neutral";
  }

  // Checks `draft` against the chat. `kind` ("crush" or "friend") only changes the wording.
  // Returns { error } for an empty draft, otherwise { tone, notes, ok, timing }, where each note is
  // { kind: "good" | "bad", text } and `ok` means nothing needs a second look. `timing` is whether
  // `now` is a slow, best or unclear time to text them (js/best-time.js), or null. It's about when,
  // not what, so it doesn't change `ok` (Lanqi's choice, 2026-11-29).
  function checkReply(analysis, myName, draft, kind = "crush", now = new Date()) {
    const text = typeof draft === "string" ? draft.trim() : "";
    if (!text) return { error: "Write the message you want to send first." };
    const them = analysis.people.find((person) => person.name !== myName);
    if (!them || analysis.people.length !== 2) return { error: "Checking a reply works for a chat between you and one other person." };

    const words = WORDS[kind] || WORDS.crush;
    const details = global.ChatAnalyzer.analyzeMessage({ text, isMedia: false });
    const questions = countQuestions(text);
    const notes = [];
    const good = (noteText) => notes.push({ kind: "good", text: noteText });
    const bad = (noteText) => notes.push({ kind: "bad", text: noteText });

    const lastMessage = analysis.messages[analysis.messages.length - 1];
    if (lastMessage && lastMessage.sender === myName) {
      bad(`${them.name} hasn't answered your last message yet. Another one now can feel like pressure, so think about waiting.`);
    }

    if (them.messages >= ENOUGH_MESSAGES && them.averageWords > 0) {
      const usual = Math.max(1, Math.round(them.averageWords));
      const ratio = details.wordCount / them.averageWords;
      if (ratio >= MUCH_LONGER_RATIO && details.wordCount >= LONG_DRAFT_WORDS) {
        bad(`About ${Math.round(ratio)}× longer than ${them.name}'s usual message (${details.wordCount} words vs about ${usual}). Try cutting it down.`);
      } else if (ratio <= MUCH_SHORTER_RATIO && them.averageWords >= CHATTY_AVERAGE_WORDS) {
        bad(`Much shorter than ${them.name} usually writes (${plural(details.wordCount, "word")} vs about ${usual}). Add a little more so it doesn't feel cold.`);
      } else {
        good(`About the right length next to ${them.name}'s messages.`);
      }
    }

    if (questions >= TOO_MANY_QUESTIONS) {
      bad(`${questions} questions at once: people usually answer only one. Keep the one you care about most.`);
    } else if (questions >= 1) {
      good(`Asks ${them.name} something, which keeps the chat going.`);
    }
    if (VAGUE_PLAN.test(text)) {
      bad("\"Whenever\" or \"sometime\" leaves the plan open. Suggest a day and time instead.");
    } else if (details.makesPlans) {
      good("Suggests a plan: easy to say yes to.");
    }
    if (details.showsAffection) good(words.affectionNote);
    if (TOO_MANY_EXCLAMATIONS.test(text)) bad("Lots of !!! in a row. One or two reads more relaxed.");
    if (details.noncommittal) bad("Sounds unsure (\"maybe\", \"we'll see\"). If you mean yes, say yes clearly.");
    if (details.isDry) bad("Short and dry. Add a detail or a question back.");
    if (details.sentiment === "negative") bad("Sounds negative. If something bothers you, say it calmly, or wait until you've cooled down.");

    const timing = global.ChatTiming.timingAt(global.ChatTiming.bestTimeToText(analysis, myName), now);
    return { tone: toneFor(details, questions, words), notes, ok: !notes.some((note) => note.kind === "bad"), timing };
  }

  function createElement(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  // The "Check my reply before sending" box. Keeps what was typed when it's drawn again.
  // `kind` is "crush" or "friend"; `clock` gives the time Check was tapped (replaced in tests).
  // Returns false (and leaves `container` empty) for group chats.
  function renderReplyCheck(container, analysis, myName, kind, clock = () => new Date()) {
    const previousDraft = container.querySelector("textarea")?.value || "";
    container.replaceChildren();
    if (analysis.people.length !== 2) return false;

    const box = createElement("div", "reply-check");
    const label = createElement("label", "reply-check-label", "Check my reply before sending");
    const input = createElement("textarea");
    input.className = "reply-check-input";
    input.rows = 3;
    input.placeholder = "Write what you want to send, then tap Check.";
    input.value = previousDraft;
    label.append(input);
    const button = createElement("button", "secondary small reply-check-button", "Check");
    const output = createElement("div", "reply-check-result");
    output.setAttribute("aria-live", "polite");

    button.addEventListener("click", () => {
      output.replaceChildren();
      const result = checkReply(analysis, myName, input.value, kind, clock());
      if (result.error) {
        const error = createElement("p", "status", result.error);
        error.dataset.kind = "error";
        output.append(error);
        return;
      }
      output.append(createElement("p", "reply-check-tone", result.tone));
      if (result.ok) output.append(createElement("p", "reply-check-ok", "✅ Looks good to send"));
      const list = createElement("ul", "reply-check-notes");
      result.notes.forEach((note) => list.append(createElement("li", note.kind, `${note.kind === "good" ? "✅" : "⚠️"} ${note.text}`)));
      output.append(list);
      if (result.timing) {
        const timing = createElement("p", "reply-check-timing", `⏰ ${result.timing.text}`);
        timing.dataset.kind = result.timing.kind;
        output.append(timing);
      }
    });

    box.append(label, button, output, createElement("p", "hint", "🔒 Checked in your browser. Nothing is sent."));
    container.append(box);
    return true;
  }

  const api = { checkReply, renderReplyCheck };
  global.ChatReplyCheck = api;
  if (typeof module !== "undefined") {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
