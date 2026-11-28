// Draws the relationship rating (one-on-one chats) or group roles (3+ people),
// and the reply ideas. Shared by the web page and the Chrome extension's side panel.
(function (global) {
  "use strict";

  const KEY_REASON_COUNT = 3;
  const MAX_EVIDENCE_SHOWN = 5;

  function createElement(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function createMeter(label, score) {
    const meter = createElement("div", "meter");
    meter.setAttribute("role", "meter");
    meter.setAttribute("aria-valuemin", "0");
    meter.setAttribute("aria-valuemax", "100");
    meter.setAttribute("aria-valuenow", String(score));
    meter.setAttribute("aria-label", label);
    const fill = createElement("div", "meter-fill");
    fill.style.width = `${score}%`;
    meter.append(fill);
    return meter;
  }

  // Fills `container` and returns the section title to show above it.
  // `peopleStore` (a ChatPeople store) defaults to the one saved in this browser.
  function renderInsights(container, analysis, myName, peopleStore = defaultPeopleStore()) {
    container.replaceChildren();
    if (analysis.people.length >= 3) {
      renderGroup(container, analysis, myName);
      return "Each person";
    }
    renderPair(container, analysis, myName, peopleStore);
    return "Relationship rating";
  }

  function renderPair(container, analysis, myName, peopleStore = defaultPeopleStore()) {
    const result = rateWithKind(analysis, myName, peopleStore);
    if (!result) {
      container.append(createElement("p", "hint", "A relationship rating needs a chat between you and one other person."));
      return;
    }
    if (peopleStore) {
      container.append(
        createKindPicker(result, peopleStore, () => {
          container.replaceChildren();
          renderPair(container, analysis, myName, peopleStore);
          // My people and "This chat in short" redraw on this too.
          container.dispatchEvent(new CustomEvent("peoplechange", { bubbles: true }));
        })
      );
    }
    renderRating(container, result);
    if (peopleStore) global.ChatPeople.renderPersonPanel(container, result, global.ChatPeople.chatFingerprint(analysis.messages), peopleStore);
  }

  function defaultPeopleStore() {
    return global.ChatPeople ? global.ChatPeople.defaultStore() : null;
  }

  // The rating in crush or friend words, whichever was chosen for the other person.
  function rateWithKind(analysis, myName, peopleStore) {
    const other = analysis.people.find((person) => person.name !== myName);
    const kind = peopleStore && other ? peopleStore.kindFor(other.name) : undefined;
    return global.ChatInsights.rateRelationship(analysis, myName, kind);
  }

  // "They're my: 💘 Crush / 🤝 Friend". Changes only the wording; remembered per name.
  function createKindPicker(result, peopleStore, onChange) {
    const label = createElement("label", "kind-picker", `${result.them} is my `);
    const select = createElement("select");
    select.className = "kind-select";
    [
      ["crush", "💘 Crush"],
      ["friend", "🤝 Friend"],
    ].forEach(([value, text]) => {
      const option = createElement("option", "", text);
      option.value = value;
      select.append(option);
    });
    select.value = result.kind;
    select.addEventListener("change", () => {
      peopleStore.setKind(result.them, select.value);
      onChange();
    });
    label.append(select);
    return label;
  }

  // The rating, how much they like you, and the key takeaways for one rateRelationship result.
  function renderRating(container, result) {
    const rating = createElement("div", "rating");
    rating.append(createElement("span", "rating-number", String(result.rating)), createElement("span", "rating-out-of", "/100"));
    container.append(rating, createElement("p", "headline", result.label), createMeter("Relationship rating", result.rating));

    const liking = createElement("div", "liking");
    liking.append(
      createElement("h3", "liking-heading", result.likingHeading),
      createElement("p", "liking-label", `${result.liking.label} · ${result.liking.score}/100`),
      createMeter(result.likingHeading, result.liking.score)
    );
    // The most important reasons come first; the rest wait behind "Show more" so it isn't a wall of stats.
    const keyReasons = result.reasons.slice(0, KEY_REASON_COUNT);
    const otherReasons = result.reasons.slice(KEY_REASON_COUNT);
    liking.append(
      createElement("h4", "reasons-heading", "Key takeaways"),
      createElement("p", "hint", "Tap one to see what it means and the messages behind it."),
      createReasonList(keyReasons)
    );
    if (otherReasons.length > 0) {
      const more = createElement("details", "more-reasons");
      more.append(createElement("summary", "", `Show ${plural(otherReasons.length, "more signal")}`), createReasonList(otherReasons));
      liking.append(more);
    }
    container.append(liking);

    if (result.fewMessages) {
      container.append(createElement("p", "hint", "Only a few messages were read, so this is a rough guess. More messages give a better read."));
    }

    const copyButton = createElement("button", "ghost small copy-summary", "Copy summary");
    copyButton.addEventListener("click", () => copyText(global.ChatInsights.formatRelationshipReport(result), copyButton));
    const saveButton = createElement("button", "ghost small save-report", "Save as file");
    saveButton.addEventListener("click", () => saveReport(result));
    const actions = createElement("div", "report-actions");
    actions.append(copyButton, saveButton);
    container.append(actions);
  }

  // Downloads the result as a .json file named after the person and today's date.
  function saveReport(result) {
    const json = global.ChatInsights.relationshipReportJson(result);
    const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
    const link = createElement("a");
    link.href = url;
    link.download = reportFileName(result.them, new Date());
    link.click();
    // Freed on the next tick, after the browser has started the download.
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  // "Jordan 💕" on Nov 7 becomes "chat-jordan-2026-11-07.json"; a name with no letters becomes "chat-2026-11-07.json".
  function reportFileName(name, date) {
    const safeName = name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "");
    const day = [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
    return `chat-${safeName ? safeName + "-" : ""}${day}.json`;
  }

  function createReasonList(reasons) {
    const list = createElement("ul", "reasons");
    reasons.forEach((reason) => {
      const item = createElement("li", `reason ${reason.kind}`);
      const details = createElement("details");
      details.append(
        createElement("summary", "", `${reason.kind === "good" ? "✅" : "⚠️"} ${reason.text}`),
        createElement("p", "reason-meaning", reason.meaning)
      );
      if (reason.evidence.length > 0) details.append(createEvidenceList(reason.evidence));
      item.append(details);
      list.append(item);
    });
    return list;
  }

  function createEvidenceList(messages) {
    const list = createElement("ol", "evidence");
    messages.slice(0, MAX_EVIDENCE_SHOWN).forEach((message) => {
      const item = createElement("li");
      const time = message.time ? ` · ${message.time.toLocaleString([], { dateStyle: "short", timeStyle: "short" })}` : "";
      item.append(createElement("span", "evidence-meta", `${message.sender}${time}`), createElement("span", "evidence-text", message.text));
      if (message.note) item.append(createElement("span", "evidence-meta", message.note));
      list.append(item);
    });
    const hiddenCount = messages.length - MAX_EVIDENCE_SHOWN;
    if (hiddenCount > 0) list.append(createElement("li", "evidence-meta", `…and ${plural(hiddenCount, "more message")}`));
    return list;
  }

  function plural(count, singular) {
    return `${count} ${count === 1 ? singular : singular + "s"}`;
  }

  function renderGroup(container, analysis, myName) {
    const highlights = createElement("dl", "highlights");
    global.ChatInsights.groupHighlights(analysis).forEach((highlight) => {
      const item = createElement("div", "highlight");
      item.append(createElement("dt", "", highlight.label), createElement("dd", "", highlight.value));
      highlights.append(item);
    });

    container.append(highlights, createMemberCards(analysis, myName));
  }

  // Everything about one person lives on one card, so nobody has to look in three places.
  function createMemberCards(analysis, myName) {
    const rolesByName = new Map(global.ChatInsights.assignGroupRoles(analysis).map((member) => [member.name, member.roles]));
    const ratingsByName = new Map(global.ChatInsights.rateGroupMembers(analysis, myName).map(({ name, result }) => [name, result]));
    const section = createElement("div", "member-cards");
    section.append(createElement("p", "hint", "Most messages first. Tap a person to see why. Ratings use only the messages between you and them."));
    [...analysis.people]
      .sort((first, second) => second.messages - first.messages)
      .forEach((person) => {
        const isMe = person.name === myName;
        section.append(createMemberCard(person, rolesByName.get(person.name), ratingsByName.get(person.name), isMe));
      });
    return section;
  }

  // Closed, a card shows the count, role and score; open, it adds the same rating a one-on-one chat gets.
  function createMemberCard(person, [mainRole, ...otherRoles], rating, isMe) {
    const card = createElement("details", "member-card");
    const summary = createElement("summary");
    summary.append(createMessageCount(person, isMe), createElement("span", "member-role", `${mainRole.emoji} ${mainRole.title}`));
    card.append(summary, createElement("p", "hint", mainRole.reason));
    if (otherRoles.length > 0) {
      card.append(createElement("p", "role-also", `Also: ${otherRoles.map((role) => `${role.emoji} ${role.title}`).join(", ")}`));
    }
    if (isMe) return card;

    if (rating) {
      summary.append(
        createElement("span", "member-score", `${rating.liking.label} · ${rating.liking.score}/100`),
        createMeter(`How much ${person.name} likes you`, rating.liking.score)
      );
      renderRating(card, rating);
    } else {
      summary.append(createElement("span", "member-score", "Not enough to rate"));
      card.append(createElement("p", "hint", `You and ${person.name} haven't both written in this chat yet.`));
    }
    return card;
  }

  // Screen sharing calls someone "Them" when their name wasn't on screen; that stays a separate row.
  function createMessageCount(person, isMe) {
    const row = createElement("span", "message-count");
    const name = createElement("span", "member-name");
    name.append(createElement("span", "message-count-name", person.name === "Them" ? "Them (name not seen)" : person.name));
    if (isMe && !/^(me|you|我)$/i.test(person.name)) name.append(" (you)");
    const total = createElement("span", "message-count-total");
    total.append(createElement("span", "message-count-number", String(person.messages)), person.messages === 1 ? " message" : " messages");
    row.append(name, total);
    return row;
  }

  // "This chat in short": a few plain sentences for a one-on-one chat, plus the quest's progress if there is one.
  // Returns false (and leaves `container` empty) for group chats.
  function renderChatSummary(container, analysis, myName, peopleStore = global.ChatPeople && global.ChatPeople.defaultStore()) {
    container.replaceChildren();
    const result = analysis.people.length === 2 ? rateWithKind(analysis, myName, peopleStore) : null;
    if (!result) return false;
    const summary = global.ChatInsights.summarizeChat(result);
    const sentences = createElement("div", "chat-summary");
    sentences.append(createElement("p", "chat-summary-overall", summary.overall));
    if (summary.watchOut) sentences.append(createElement("p", "", summary.watchOut));
    const nextTime = createElement("p", "chat-summary-next");
    nextTime.append(createElement("strong", "", "Next time: "), summary.nextTime);
    sentences.append(nextTime);
    const person = peopleStore && peopleStore.get(result.them);
    if (person && person.goal) sentences.append(createElement("p", "chat-summary-quest game-only", `Quest "${person.goal}": ${person.progress}/100${person.complete ? " 🎉" : ""}`));
    container.append(sentences);
    return true;
  }

  function renderReplyIdeas(container, analysis, myName) {
    const result = global.ReplySuggester.suggestReplies(analysis, myName);
    container.replaceChildren();
    if (result.replyingTo) {
      const quote = createElement("blockquote", "replying-to");
      quote.append(
        createElement("span", "replying-label", `${result.replyingTo.sender} said:`),
        createElement("span", "", result.replyingTo.text)
      );
      container.append(quote);
    }
    container.append(createElement("p", "situation", result.situation));

    const suggestions = createElement("div", "suggestions");
    result.suggestions.forEach((suggestion) => {
      const card = createElement("div", "suggestion");
      card.append(createElement("span", "tone", suggestion.tone), createElement("p", "", suggestion.text));
      if (suggestion.why) card.append(createElement("p", "hint", suggestion.why));
      const copyButton = createElement("button", "ghost small", "Copy");
      copyButton.addEventListener("click", () => copyText(suggestion.text, copyButton));
      card.append(copyButton);
      suggestions.append(card);
    });
    container.append(suggestions);
    const timing = global.ChatTiming.bestTimeToText(analysis, myName);
    if (timing) container.append(createBestTimeBox(timing));
  }

  // "⏰ Best time to text Jordan": a row per part of the day, the fastest one marked (js/best-time.js).
  function createBestTimeBox(timing) {
    const box = createElement("div", "best-time");
    box.append(
      createElement("h3", "best-time-heading", `⏰ Best time to text ${timing.them}`),
      createElement("p", "best-time-headline", timing.headline)
    );
    if (timing.status === "noTimes" || timing.status === "noReplies") return box;

    const list = createElement("ul", "best-time-parts");
    timing.parts.forEach((part) => {
      const isBest = Boolean(timing.best) && part.key === timing.best.key;
      const row = createElement("li", isBest ? "best-time-part is-best" : "best-time-part");
      const name = createElement("span", "best-time-name", part.name);
      name.append(createElement("span", "best-time-hours", part.hours));
      const wait = createElement("span", "best-time-wait");
      if (isBest) wait.append(createElement("span", "best-time-badge", "Best"));
      wait.append(global.ChatTiming.describeWait(part));
      row.append(name, wait);
      list.append(row);
    });
    box.append(
      list,
      createElement("p", "hint", `How long ${timing.them} took to answer, by when you sent your message. A fast time can also be when you two were already chatting.`)
    );
    return box;
  }

  // Shows "Copied ✓" or "Couldn't copy" on the button, then puts its own label back.
  async function copyText(text, button) {
    // Remembered once, so a second tap while it says "Copied ✓" still restores the real label.
    const label = (button.dataset.label ||= button.textContent);
    try {
      await navigator.clipboard.writeText(text);
      button.textContent = "Copied ✓";
    } catch {
      button.textContent = "Couldn't copy";
    }
    setTimeout(() => (button.textContent = label), 1500);
  }

  global.ChatInsightsView = { renderInsights, renderChatSummary, renderReplyIdeas, createMeter, reportFileName };
})(window);
