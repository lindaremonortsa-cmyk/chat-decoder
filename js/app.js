// Connects the page to the parser, analyzer and reply suggester.
(function () {
  "use strict";

  const MAX_MESSAGES_SHOWN = 300;

  const elements = {
    chatInput: document.getElementById("chat-input"),
    analyzeButton: document.getElementById("analyze-button"),
    fileInput: document.getElementById("file-input"),
    sampleButton: document.getElementById("sample-button"),
    sampleGroupButton: document.getElementById("sample-group-button"),
    clearButton: document.getElementById("clear-button"),
    status: document.getElementById("status"),
    results: document.getElementById("results"),
    chatSummaryCard: document.getElementById("chat-summary-card"),
    chatSummary: document.getElementById("chat-summary"),
    analyzerScreen: document.getElementById("analyzer-screen"),
    gameScreen: document.getElementById("game-screen"),
    modeTabs: document.getElementById("mode-tabs"),
    analyzerTab: document.getElementById("analyzer-tab"),
    gameTab: document.getElementById("game-tab"),
    gameToggle: document.getElementById("game-toggle"),
    gameSettingsForm: document.getElementById("game-settings-form"),
    meSelect: document.getElementById("me-select"),
    meRemembered: document.getElementById("me-remembered"),
    headline: document.getElementById("headline"),
    insights: document.getElementById("insights"),
    peopleDetails: document.getElementById("people-details"),
    people: document.getElementById("people"),
    relationshipHeading: document.getElementById("relationship-heading"),
    relationship: document.getElementById("relationship"),
    replyIdeas: document.getElementById("reply-ideas"),
    claudeReplies: document.getElementById("claude-replies"),
    replyCheck: document.getElementById("reply-check"),
    messagesNote: document.getElementById("messages-note"),
    messageList: document.getElementById("message-list"),
    watchCard: document.getElementById("watch-card"),
    inputHeading: document.getElementById("input-heading"),
    watchButton: document.getElementById("watch-button"),
    sideWindowButton: document.getElementById("side-window-button"),
    watchStatus: document.getElementById("watch-status"),
    preview: document.getElementById("preview"),
    previewFrame: document.getElementById("preview-frame"),
    previewVideo: document.getElementById("preview-video"),
    readAreaBox: document.getElementById("read-area-box"),
    previewHint: document.getElementById("preview-hint"),
    wholeWindowButton: document.getElementById("whole-window-button"),
    trendInput: document.getElementById("trend-input"),
    trend: document.getElementById("trend"),
  };

  let currentAnalysis = null;
  // Who the user said they are, kept when the chat is analyzed again.
  let chosenMyName = null;
  // Crush or friend when the Claude replies box was last drawn, so it's only redrawn when that changes.
  let claudeRepliesKind = null;

  function createElement(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function showStatus(message, kind = "info") {
    elements.status.textContent = message;
    elements.status.dataset.kind = kind;
  }

  // source names where the chat came from in the status line; by default, the format the parser recognized.
  function analyzeInput({ scrollToResults = true, source = null } = {}) {
    let parsed;
    try {
      parsed = window.ChatParser.parseConversation(elements.chatInput.value);
    } catch (error) {
      elements.results.hidden = true;
      showStatus(error instanceof window.ChatParser.ChatParseError ? error.message : "Something went wrong reading that chat.", "error");
      return;
    }

    currentAnalysis = window.ChatAnalyzer.analyzeConversation(parsed.messages);
    fillMePicker(parsed.participants);

    const peopleCount = parsed.participants.length;
    const warning = peopleCount < 2 ? " Only one person was found; check that each line starts with a name." : "";
    const skippedNote =
      parsed.skippedCount > 0
        ? ` ${parsed.skippedCount} ${parsed.skippedCount === 1 ? "line" : "lines"} not counted: notices (like "Sam joined") or no clear sender.`
        : "";
    showStatus(
      `Read ${parsed.messages.length} messages from ${peopleCount} ${peopleCount === 1 ? "person" : "people"} (${source || parsed.format}).${skippedNote}${warning}`,
      peopleCount < 2 ? "error" : "success"
    );
    renderResults();
    elements.results.hidden = false;
    if (scrollToResults) elements.results.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function fillMePicker(participants) {
    elements.meSelect.replaceChildren(
      ...participants.map((name) => {
        const option = createElement("option", "", name);
        option.value = name;
        return option;
      })
    );
    const me = window.ChatParser.pickMyName(participants, chosenMyName, window.MyNames.defaultStore().names());
    elements.meSelect.value = me.name;
    // Says so when you were picked from an earlier visit, so a wrong pick is easy to spot and fix.
    elements.meRemembered.textContent = `Picked ${me.name} because you chose that name before. Not you? Pick yourself above.`;
    elements.meRemembered.hidden = me.reason !== "remembered";
  }

  function renderResults() {
    const myName = elements.meSelect.value;
    renderChatSummary(myName);
    renderSummary(myName);
    const insightsTitle = window.ChatInsightsView.renderInsights(elements.relationship, currentAnalysis, myName);
    elements.relationshipHeading.textContent = `3. ${insightsTitle}`;
    window.ChatInsightsView.renderReplyIdeas(elements.replyIdeas, currentAnalysis, myName);
    renderClaudeReplies(myName);
    renderReplyCheck(myName);
    renderMessages(myName);
  }

  // "crush" or "friend", as chosen on the rating; undefined in a group chat.
  function kindFor(myName) {
    const other = currentAnalysis.people.find((person) => person.name !== myName);
    return other ? window.ChatPeople.defaultStore().kindFor(other.name) : undefined;
  }

  // One-on-one chats only. Drawing it again clears replies already shown.
  function renderClaudeReplies(myName) {
    claudeRepliesKind = kindFor(myName);
    window.ClaudeReplies.renderClaudeReplies(elements.claudeReplies, currentAnalysis, myName, claudeRepliesKind);
  }

  // Only for one-on-one chats, worded for the crush or friend chosen on the rating.
  function renderReplyCheck(myName) {
    window.ChatReplyCheck.renderReplyCheck(elements.replyCheck, currentAnalysis, myName, kindFor(myName));
  }

  // Hidden for group chats, which have no one-on-one summary.
  function renderChatSummary(myName) {
    elements.chatSummaryCard.hidden = !window.ChatInsightsView.renderChatSummary(elements.chatSummary, currentAnalysis, myName);
  }

  function renderSummary(myName) {
    const summary = window.ChatAnalyzer.summarize(currentAnalysis, myName);
    elements.headline.textContent = summary.headline;
    elements.insights.replaceChildren(...summary.details.map((detail) => createElement("li", "", detail)));

    // Two people's stats are the point of a one-on-one verdict; a whole group's would bury everything below.
    elements.peopleDetails.open = currentAnalysis.people.length < 3;
    elements.people.replaceChildren(
      ...currentAnalysis.people.map((person) => {
        const card = createElement("div", "person");
        card.append(createElement("h3", "", person.name === myName ? `${person.name} (you)` : person.name));

        const meter = createElement("div", "meter");
        meter.setAttribute("role", "meter");
        meter.setAttribute("aria-valuemin", "0");
        meter.setAttribute("aria-valuemax", "100");
        meter.setAttribute("aria-valuenow", String(person.score));
        meter.setAttribute("aria-label", `${person.name} interest score`);
        const fill = createElement("div", "meter-fill");
        fill.style.width = `${person.score}%`;
        meter.append(fill);
        card.append(createElement("p", "score", `Interest score: ${person.score}/100`), meter);

        const stats = [
          ["Messages", person.messages],
          ["Avg words", person.averageWords.toFixed(1)],
          ["Questions", person.questions],
          ["Started chats", person.initiations],
          ["Dry replies", person.dryReplies],
          ["Noncommittal", person.noncommittal],
          ["Emojis", person.emojis],
        ];
        if (person.medianReplyMinutes !== null) {
          stats.push(["Typical reply", window.ChatAnalyzer.formatDuration(person.medianReplyMinutes)]);
        }
        const list = createElement("dl", "stats");
        stats.forEach(([label, value]) => list.append(createElement("dt", "", label), createElement("dd", "", String(value))));
        card.append(list);
        return card;
      })
    );
  }

  function renderMessages(myName) {
    const allMessages = currentAnalysis.messages;
    const shown = allMessages.slice(-MAX_MESSAGES_SHOWN);
    elements.messagesNote.textContent =
      shown.length < allMessages.length
        ? `Showing the latest ${shown.length} of ${allMessages.length} messages.`
        : "Each message shows its mood, then smaller tags for what it signals. Effort: 🟢 high, 🟡 medium, 🔴 low.";

    const effortIcons = { high: "🟢", medium: "🟡", low: "🔴" };
    const moodIcons = {
      Upset: "😞",
      Hesitant: "🤔",
      Affectionate: "🥰",
      Excited: "🤩",
      Playful: "😄",
      Warm: "🙂",
      Dry: "😐",
      Neutral: "💬",
    };
    elements.messageList.replaceChildren(
      ...shown.map((message) => {
        const item = createElement("li", message.sender === myName ? "message mine" : "message theirs");
        const meta = createElement("div", "message-meta");
        const time = message.time ? ` · ${message.time.toLocaleString([], { dateStyle: "short", timeStyle: "short" })}` : "";
        meta.textContent = `${message.sender}${time}`;
        const bubble = createElement("div", "bubble", message.text);
        const mood = createElement("div", "mood-tag", `${moodIcons[message.mood]} ${message.mood}`);
        const tags = createElement("div", "tags");
        tags.append(createElement("span", "tag", `${effortIcons[message.effort]} ${message.effort} effort`));
        message.signals.forEach((signal) => tags.append(createElement("span", `tag ${signal.kind}`, signal.label)));
        item.append(meta, bubble, mood, tags);
        if (message.imageReading) item.append(createElement("p", "image-reading", message.imageReading.explanation));
        return item;
      })
    );
  }

  async function readUploadedFile() {
    const file = elements.fileInput.files[0];
    elements.fileInput.value = "";
    if (!file) return;
    if (file.size > 20 * 1024 * 1024) {
      showStatus("That file is over 20 MB. Try exporting the chat without media.", "error");
      return;
    }
    showStatus(`Reading ${file.name}…`);
    try {
      const isZip = window.ZipReader.isZipFile(file);
      elements.chatInput.value = isZip ? await window.ZipReader.readChatTextFromZip(await file.arrayBuffer()) : await file.text();
      analyzeInput();
    } catch (error) {
      elements.results.hidden = true;
      const message = error instanceof window.ZipReader.ZipReadError ? error.message : `Couldn't read ${file.name}. Try again or paste the text instead.`;
      showStatus(message, "error");
    }
  }

  // --- Watching a chat on screen ---

  let sideWindow = null;
  let sideWindowStatus = null;

  function showWatchStatus(message, kind = "info") {
    [elements.watchStatus, sideWindowStatus].forEach((element) => {
      if (!element) return;
      element.textContent = message;
      element.dataset.kind = kind;
    });
  }

  const screenWatcher = window.ScreenReader.createScreenWatcher({
    video: elements.previewVideo,
    onStatus: showWatchStatus,
    onStop: resetWatchControls,
    onChatText: (chatText, { startedOver }) => {
      elements.chatInput.value = chatText;
      analyzeInput({ scrollToResults: false, source: "Screen sharing" });
      const time = new Date().toLocaleTimeString();
      if (startedOver) {
        showWatchStatus(
          `Updated at ${time}. This screen didn't connect to the messages read before, so the chat started over. ` +
            "Scroll a little at a time to keep every message."
        );
      } else {
        showWatchStatus(`Updated at ${time}. Scroll up or down to add more messages; watching for new ones…`, "success");
      }
    },
    onAreaFound: (area) => {
      areaPicker.show(area);
      elements.previewHint.textContent = area
        ? "Found the messages and skipping the chat list, title and typing box. Only the box is read. Drag a new box to change it."
        : "Reading the whole window. Drag a box over just the messages to skip menus and lists.";
    },
  });

  const areaPicker = window.ScreenReader.createAreaPicker({
    frame: elements.previewFrame,
    box: elements.readAreaBox,
    onPick: (area) => {
      screenWatcher.setReadArea(area);
      elements.previewHint.textContent = "Reading just the box you drew. Drag again to change it.";
      showWatchStatus("Reading just the area you picked…");
    },
  });

  function resetWatchControls() {
    elements.preview.hidden = true;
    elements.watchButton.textContent = "Start watching";
  }

  async function toggleWatching() {
    if (screenWatcher.isWatching()) {
      screenWatcher.stop();
      return;
    }
    try {
      elements.preview.hidden = false;
      elements.watchButton.textContent = "Stop watching";
      await screenWatcher.start();
      // Whatever was showing (a sample, an earlier chat) isn't what's on this screen.
      elements.results.hidden = true;
      chosenMyName = null;
    } catch (error) {
      screenWatcher.stop();
      const cancelled = error.name === "NotAllowedError" || error.name === "AbortError";
      showWatchStatus(cancelled ? "Screen sharing was cancelled." : error.message || "Couldn't start watching the screen.", "error");
    }
    if (!screenWatcher.isWatching()) resetWatchControls();
  }

  elements.wholeWindowButton.addEventListener("click", () => {
    areaPicker.show(null);
    screenWatcher.setReadArea({ left: 0, top: 0, width: 1, height: 1 });
    elements.previewHint.textContent = "Reading the whole window. Drag a box over just the messages to skip menus and lists.";
  });

  // --- Floating side window (Document Picture-in-Picture, Chrome and Edge only) ---

  function copyStylesTo(targetDocument) {
    [...document.styleSheets].forEach((sheet) => {
      try {
        const style = targetDocument.createElement("style");
        style.textContent = [...sheet.cssRules].map((rule) => rule.cssText).join("\n");
        targetDocument.head.append(style);
      } catch {
        // Pages opened straight from a file may not allow reading stylesheet rules; link the file instead.
        const link = targetDocument.createElement("link");
        link.rel = "stylesheet";
        link.href = sheet.href;
        targetDocument.head.append(link);
      }
    });
  }

  async function openSideWindow() {
    if (sideWindow) {
      sideWindow.focus();
      return;
    }
    if (!("documentPictureInPicture" in window)) {
      showWatchStatus("This browser can't open a floating side window. Use Chrome or Edge, or put this tab beside your chat.", "error");
      return;
    }

    sideWindow = await window.documentPictureInPicture.requestWindow({ width: 420, height: 720 });
    const sideDocument = sideWindow.document;
    sideDocument.title = "Chat Decoder";
    copyStylesTo(sideDocument);
    sideDocument.body.classList.add("side-window");

    const header = sideDocument.createElement("header");
    header.className = "side-window-header";
    header.append(createElement("h1", "", "Chat Decoder 💬"));
    sideWindowStatus = createElement("p", "status", "");
    sideWindowStatus.setAttribute("role", "status");
    header.append(sideWindowStatus);
    sideDocument.body.append(header, elements.results);
    showWatchStatus(
      currentAnalysis ? elements.watchStatus.textContent || "Showing the current analysis." : "Waiting for a chat. Click Start watching in the main tab.",
      elements.watchStatus.dataset.kind || "info"
    );

    sideWindow.addEventListener("pagehide", () => {
      elements.analyzerScreen.append(elements.results);
      sideWindow = null;
      sideWindowStatus = null;
      elements.sideWindowButton.textContent = "Open side window";
    });
    elements.sideWindowButton.textContent = "Show side window";
  }

  // Phones (including iPhone Safari) can't share their screen, so skip straight to paste/upload there.
  if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
    elements.watchCard.hidden = true;
    elements.inputHeading.textContent = "1. Paste or upload a conversation";
  }

  elements.watchButton.addEventListener("click", toggleWatching);
  elements.sideWindowButton.addEventListener("click", () =>
    openSideWindow().catch((error) => {
      sideWindow = null;
      showWatchStatus(`Couldn't open the side window: ${error.message}`, "error");
    })
  );

  elements.analyzeButton.addEventListener("click", () => analyzeInput());
  // Adding or counting someone, or changing their goal, changes the quest line in "This chat in short"
  // (and the Game screen, further down).
  document.addEventListener("peoplechange", () => {
    if (currentAnalysis) {
      const myName = elements.meSelect.value;
      renderChatSummary(myName);
      renderReplyCheck(myName);
      if (kindFor(myName) !== claudeRepliesKind) renderClaudeReplies(myName);
    }
  });
  elements.fileInput.addEventListener("change", readUploadedFile);
  elements.trendInput.addEventListener("change", async () => {
    const files = [...elements.trendInput.files];
    elements.trendInput.value = "";
    if (files.length === 0) return;
    const { reports, failures } = await window.ChatTrend.readSavedFiles(files);
    window.ChatTrend.renderTrends(elements.trend, reports, failures);
  });
  // Picking yourself by hand is remembered for later visits (js/my-names.js); the samples' "Alex" isn't.
  elements.meSelect.addEventListener("change", () => {
    chosenMyName = elements.meSelect.value;
    window.MyNames.defaultStore().remember(chosenMyName);
    elements.meRemembered.hidden = true;
    renderResults();
  });
  function showSample(chatText, myName) {
    chosenMyName = myName;
    elements.chatInput.value = chatText;
    analyzeInput();
  }

  elements.sampleButton.addEventListener("click", () => showSample(window.SAMPLE_CHAT, "Alex"));
  elements.sampleGroupButton.addEventListener("click", () => showSample(window.SAMPLE_GROUP_CHAT, "You"));
  elements.clearButton.addEventListener("click", () => {
    elements.chatInput.value = "";
    elements.results.hidden = true;
    currentAnalysis = null;
    chosenMyName = null;
    showStatus("");
    elements.chatInput.focus();
  });

  // The Analyzer and Game screens. The page always opens on the Analyzer.
  // Browsers that can fade between two states of a page do; the rest switch at once.
  function fadeBetweenScreens(update) {
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!document.startViewTransition || reducedMotion) {
      update();
      return;
    }
    // Tapping again mid-fade skips the first fade, which the browser reports as a failed promise.
    // The switch itself still happens, so there is nothing to handle.
    document.startViewTransition(update).ready.catch(() => {});
  }
  const screens = window.ChatGameUi.createScreens({
    root: document.body,
    tabBar: elements.modeTabs,
    analyzerScreen: elements.analyzerScreen,
    gameScreen: elements.gameScreen,
    analyzerTab: elements.analyzerTab,
    gameTab: elements.gameTab,
    runSwitch: fadeBetweenScreens,
    onShow: () => window.scrollTo(0, 0),
  });
  // The Game screen: the character select and each person's story. Adding someone or counting a chat
  // happens on the Analyzer, under the rating.
  const game = window.ChatGameUi.createGame(elements.gameScreen, { onAnalyzeChat: () => screens.show(window.ChatGameUi.ANALYZER) });
  document.addEventListener("peoplechange", () => game.refresh());

  // Game mode: while it's on, the page has the Game tab and the "game-only" parts under a rating
  // (add the person, count the chat, goals, missions).
  const gameSettings = window.ChatGameSettings.defaultStore();
  function applyGameSettings(settings) {
    screens.setGameEnabled(settings.enabled);
    elements.gameToggle.checked = settings.enabled;
    game.refresh();
    if (currentAnalysis) renderResults();
  }
  elements.gameToggle.addEventListener("change", () => applyGameSettings(gameSettings.update({ enabled: elements.gameToggle.checked })));
  window.ChatGameSettings.renderSettingsForm(elements.gameSettingsForm, gameSettings, applyGameSettings);
  applyGameSettings(gameSettings.get());
})();
