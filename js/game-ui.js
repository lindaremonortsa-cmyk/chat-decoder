// The web app's two screens: the Analyzer (always there) and the Game screen (only while game mode
// is on). Switching hides one and shows the other. Neither screen is rebuilt, so the chat and its
// results are still there when you come back.
// Also draws the Game screen itself: a character select, and a galgame-style scene per person.
(function (global) {
  "use strict";

  const ANALYZER = "analyzer";
  const GAME = "game";

  // `root` gets the classes the styles look for: "game-on" while game mode is on, and "game-view"
  // while the Game screen is showing, which turns the page dark.
  // `runSwitch(update)` must call `update`; the page passes one that fades between the screens.
  // `onShow(name)` is called once the other screen is showing.
  function createScreens({ root, tabBar, analyzerScreen, gameScreen, analyzerTab, gameTab, runSwitch = (update) => update(), onShow = () => {} }) {
    let current = ANALYZER;
    // The screen asked for last. A fade can finish late, so each switch goes by this, not by what
    // was wanted when it started.
    let wanted = ANALYZER;
    let gameEnabled = false;

    function markCurrent(tab, isCurrent) {
      if (isCurrent) tab.setAttribute("aria-current", "page");
      else tab.removeAttribute("aria-current");
    }

    function draw() {
      const showingGame = current === GAME;
      analyzerScreen.hidden = showingGame;
      gameScreen.hidden = !showingGame;
      root.classList.toggle("game-on", gameEnabled);
      root.classList.toggle("game-view", showingGame);
      tabBar.hidden = !gameEnabled;
      markCurrent(analyzerTab, !showingGame);
      markCurrent(gameTab, showingGame);
    }

    function show(name) {
      // The Game screen only exists while game mode is on.
      wanted = name === GAME && gameEnabled ? GAME : ANALYZER;
      if (wanted === current) {
        draw();
        return;
      }
      runSwitch(() => {
        const changed = wanted !== current;
        current = wanted;
        draw();
        if (changed) onShow(current);
      });
    }

    analyzerTab.addEventListener("click", () => show(ANALYZER));
    gameTab.addEventListener("click", () => show(GAME));
    draw();

    return {
      show,
      current: () => current,
      // Turning game mode off while on the Game screen goes back to the Analyzer.
      setGameEnabled(enabled) {
        gameEnabled = Boolean(enabled);
        show(current);
      },
    };
  }

  // --- The Game screen: a character select, and a visual-novel scene for each person ---
  // The scene tells the person's story (js/game-narrative.js) the way a galgame does: a portrait,
  // a name plate and a dialogue box, one line per click.

  // Milliseconds between letters as a line types out.
  const TYPE_DELAY_MS = 22;
  // The windows the scene's menu opens over the story.
  const WINDOW_TITLES = { log: "Log", stats: "📊 Stats", memories: "🎞 Memories", missions: "Missions", achievements: "Achievements", profile: "Profile" };

  function createElement(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function createButton(className, text, onClick) {
    const button = createElement("button", className, text);
    button.type = "button";
    button.addEventListener("click", onClick);
    return button;
  }

  function prefersReducedMotion() {
    return Boolean(global.matchMedia && global.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }

  // The first letter of their name, or first character for names like "小雨".
  function initialOf(name) {
    return (Array.from(name.trim())[0] || "?").toUpperCase();
  }

  // There's no art for real people, so the portrait is their initial in a glowing frame, with their
  // crush or friend icon. It's decoration: the name is always written next to it.
  function createPortrait(person, settings) {
    const portrait = createElement("div", `portrait ${person.kind}`);
    portrait.setAttribute("aria-hidden", "true");
    portrait.append(createElement("span", "portrait-initial", initialOf(person.name)), createElement("span", "portrait-icon", global.ChatPeople.iconFor(person, settings)));
    return portrait;
  }

  // Draws the Game screen into `container`. `store` holds the people (js/people.js), and `challenges`
  // the weekly challenges (js/game-challenges.js).
  // `onAnalyzeChat()` goes to the Analyzer, where people are added and chats counted.
  // `typeDelay` is the time between letters; 0 shows each line at once.
  // Call `refresh()` whenever people or Game settings change; it keeps the open scene and window.
  function createGame(
    container,
    { store = global.ChatPeople.defaultStore(), challenges = global.ChatGameChallenges.defaultStore(), onAnalyzeChat = () => {}, typeDelay = TYPE_DELAY_MS } = {}
  ) {
    const people = global.ChatPeople;
    const views = people.views;
    // The open scene, or null on the character select: whose story, the line reached, and the menu
    // window open over it, if any.
    let scene = null;
    // New Game while it's being set up, or null: the step, who, crush or friend, the goal typed so
    // far, and a message for a mistake. Nothing is saved until Start.
    let setup = null;
    // A message on the character select after archiving or restoring someone, and whether its
    // Archived list is open, so a redraw keeps both.
    let selectNotice = "";
    let showArchived = false;
    // The line still typing out: its timer, and how to show the rest at once.
    let typing = null;

    function stopTyping() {
      if (!typing) return;
      clearInterval(typing.timer);
      typing = null;
    }

    // Shows the rest of a line that's still typing out. Returns whether there was one.
    function finishTyping() {
      if (!typing) return false;
      const { finish } = typing;
      stopTyping();
      finish();
      return true;
    }

    function typeText(target, text, typeOut) {
      stopTyping();
      if (!typeOut || typeDelay <= 0 || prefersReducedMotion()) {
        target.textContent = text;
        return;
      }
      // Split by character, not by UTF-16 unit, so an emoji is never shown half-typed.
      const letters = Array.from(text);
      let shown = 0;
      target.textContent = "";
      const timer = setInterval(() => {
        shown += 1;
        target.textContent = letters.slice(0, shown).join("");
        if (shown >= letters.length) stopTyping();
      }, typeDelay);
      typing = { timer, finish: () => (target.textContent = text) };
    }

    function draw(animate) {
      stopTyping();
      if (setup) {
        container.replaceChildren(drawSetup());
        return;
      }
      const person = scene && store.get(scene.name);
      // Someone removed while their scene was open: back to the character select.
      if (!person) scene = null;
      container.replaceChildren(person ? drawScene(person, animate) : drawSelect());
    }

    // `startAt: "newGame"` opens the story at the line where its current game began.
    function openScene(name, { startAt = null } = {}) {
      setup = null;
      selectNotice = "";
      scene = { name, line: 0, window: null, startAt, notice: null, focus: null };
      draw(true);
      const nextButton = container.querySelector(".vn-next");
      if (nextButton) nextButton.focus();
    }

    // Puts the keyboard on `focusName`'s card: by default, the person whose story was open.
    function showSelect(focusName = scene && scene.name) {
      scene = null;
      setup = null;
      draw(false);
      const card = [...container.querySelectorAll(".character-card")].find((element) => element.dataset.name === focusName);
      if (card) card.focus();
    }

    function kindLabel(kind) {
      return people.kinds.find((choice) => choice.id === kind).label;
    }

    // Redraws everything as it is now. If a menu window is open, the keyboard goes to `focusSelector` in it.
    function refresh(focusSelector = ".vn-window-close") {
      draw(false);
      const target = container.querySelector(`.vn-window ${focusSelector}`);
      if (target) target.focus();
    }

    function drawSelect() {
      const settings = store.settings();
      const everyone = store.list();
      const list = everyone.filter((person) => !person.archived);
      const archived = everyone.filter((person) => person.archived);
      const view = createElement("section", "character-select");
      const title = createElement("h2", "game-title", "Your story");
      title.id = "game-title";
      view.setAttribute("aria-labelledby", title.id);
      let subtitle = "No one yet. Start a ✦ New Game with someone.";
      if (list.length > 0) subtitle = "Choose a character";
      else if (archived.length > 0) subtitle = "No one here right now. Start a ✦ New Game, or restore someone from Archived.";
      view.append(createElement("p", "game-kicker", "✦ Chat Decoder ✦"), title, createElement("p", "game-subtitle", subtitle));
      const notice = createElement("p", "status game-notice", selectNotice);
      notice.setAttribute("role", "status");
      if (selectNotice) notice.dataset.kind = "success";
      view.append(notice);
      if (settings.challenges) view.append(createChallengeCard());

      const cards = createElement("div", "character-list");
      list.forEach((person) => cards.append(createCharacterCard(person, settings)));
      const newCard = createButton("character-card character-new", "", () => openSetup());
      const plus = createElement("span", "portrait portrait-empty", "+");
      plus.setAttribute("aria-hidden", "true");
      newCard.append(plus, createElement("span", "person-name", "✦ New Game"), createElement("span", "character-notes", "Pick someone and a goal"));
      cards.append(newCard);
      view.append(cards);
      if (archived.length > 0) view.append(createArchivedList(archived));
      return view;
    }

    // ✦ This week's challenge: one suggestion, how it's checked, and Skip; "I did this" for the ones no
    // chat can show; once done, who or what finished it. Then the record of every challenge done.
    function createChallengeCard() {
      const { challenge, done } = challenges.status(store.list());
      const card = createElement("section", "challenge-card");
      const title = createElement("p", "challenge-title", challenge.title);
      title.id = "challenge-title";
      card.setAttribute("aria-labelledby", title.id);
      card.dataset.challenge = challenge.id;
      card.append(createElement("p", "challenge-kicker", "✦ This week's challenge"), title);
      const actions = createElement("div", "challenge-actions");
      // After Skip or I did this: redraw, with the keyboard back on the card.
      const redraw = () => {
        draw(false);
        const first = container.querySelector(".challenge-actions button");
        if (first) first.focus();
      };
      const skip = () => {
        challenges.skip();
        redraw();
      };
      const markDone = () => {
        challenges.markDone();
        redraw();
      };
      if (done) {
        const by = done.by === "chat" ? `by your chat with ${done.person}` : "by you";
        card.append(createElement("p", "challenge-done", `✅ Done, ${by} · ${people.formatDay(done.doneAt)}`));
        actions.append(createButton("ghost small challenge-skip", "Try another ▸", skip));
      } else {
        card.append(createElement("p", "hint", challenge.how));
        if (!challenge.check) actions.append(createButton("secondary small challenge-did", "✓ I did this", markDone));
        actions.append(createButton("ghost small challenge-skip", "Skip ▸", skip));
      }
      card.append(actions, createElement("p", "challenge-note", "Just a suggestion: skip it or ignore it, nothing is lost. A new one comes each Monday."));

      const record = challenges.record();
      if (record.length > 0) {
        const list = createElement("ul", "challenge-record");
        record.forEach((entry) => {
          const by = entry.by === "chat" ? `with ${entry.person}` : "by you";
          list.append(createElement("li", "", `✅ ${entry.title} · ${by} · ${people.formatDay(entry.doneAt)}`));
        });
        const details = createElement("details", "challenge-history");
        details.append(createElement("summary", "", `Challenges done (${record.length})`), list);
        card.append(details);
      }
      return card;
    }

    // People archived from their Profile, in a list that starts closed, each with Restore.
    function createArchivedList(archived) {
      const details = createElement("details", "archived-list");
      details.open = showArchived;
      details.addEventListener("toggle", () => (showArchived = details.open));
      details.append(createElement("summary", "", `Archived (${archived.length})`));
      const list = createElement("ul", "archived-people");
      archived.forEach((person) => {
        const item = createElement("li", "archived-person");
        item.dataset.name = person.name;
        const about = `${person.name} · ${kindLabel(person.kind)}${person.goal ? ` · 🎯 ${person.goal}` : ""}`;
        item.append(createElement("span", "", about), createButton("ghost small archived-restore", `Restore ${person.name}`, () => setArchived(person.name, false)));
        list.append(item);
      });
      details.append(list);
      return details;
    }

    // Archives or restores someone, then shows the character select with a message saying where they went.
    function setArchived(name, archived) {
      store.setArchived(name, archived);
      selectNotice = archived ? `${name} archived. They're under Archived at the bottom, and nothing was deleted.` : `${name} is back.`;
      people.announceChange(container);
      showSelect(archived ? null : name);
    }

    // --- New Game: who, crush or friend, a goal, then how hard and how long, one screen each ---

    const SETUP_STEPS = ["who", "kind", "goal", "options"];

    // `person`, from an ended game's "New Game with …", skips straight to step 2 for them.
    function openSetup(person = null) {
      scene = null;
      selectNotice = "";
      setup = { step: "who", name: null, kind: null, goal: "", difficulty: people.DEFAULT_DIFFICULTY, duration: people.DEFAULT_DURATION, message: "" };
      if (person) Object.assign(setup, { step: "kind", name: person.name, kind: person.kind });
      showSetupStep();
    }

    // Draws the current step and puts the keyboard on its first choice or box.
    function showSetupStep() {
      draw(false);
      const first = container.querySelector(".vn-setup-body button, .vn-setup-body input");
      if (first) first.focus();
    }

    function goToStep(step, changes = {}) {
      setup = { ...setup, ...changes, step, message: "" };
      showSetupStep();
    }

    function showSetupMessage(message) {
      setup.message = message;
      const status = container.querySelector(".vn-setup-status");
      status.textContent = message;
      status.dataset.kind = "error";
    }

    function drawSetup() {
      const view = createElement("section", "vn-frame vn-setup");
      const title = createElement("h2", "vn-setup-title", "✦ New Game ✦");
      title.id = "vn-setup-title";
      view.setAttribute("aria-labelledby", title.id);
      const stepIndex = SETUP_STEPS.indexOf(setup.step);
      const back = createButton("vn-back", "◀ Back", () => (stepIndex === 0 ? showSelect() : goToStep(SETUP_STEPS[stepIndex - 1])));
      const topBar = createElement("div", "vn-topbar");
      topBar.append(back, title, createElement("p", "vn-step", `Step ${stepIndex + 1} of ${SETUP_STEPS.length}`));

      const body = createElement("div", "vn-setup-body");
      if (setup.step === "who") body.append(...drawWhoStep());
      else if (setup.step === "kind") body.append(...drawKindStep());
      else if (setup.step === "goal") body.append(...drawGoalStep());
      else body.append(...drawOptionsStep());

      const status = createElement("p", "status vn-setup-status", setup.message);
      status.setAttribute("role", "status");
      if (setup.message) status.dataset.kind = "error";
      view.append(topBar, body, status);
      return view;
    }

    // Step 1: someone already here, someone new by name, or a chat to analyze first.
    function drawWhoStep() {
      const choices = createElement("div", "vn-setup-choices");
      store.list().filter((person) => !person.archived).forEach((person) => {
        const choice = createButton("vn-choice", "", () => goToStep("kind", { name: person.name, kind: person.kind }));
        choice.dataset.name = person.name;
        const detail = `${kindLabel(person.kind)} · ${person.goal ? `goal: ${person.goal}` : "no goal yet"}`;
        choice.append(createElement("span", "vn-choice-name", person.name), createElement("span", "vn-choice-detail", detail));
        choices.append(choice);
      });

      const form = createElement("form", "vn-new-person");
      const input = createElement("input", "vn-input");
      input.id = "vn-new-name";
      input.type = "text";
      input.maxLength = people.limits.name;
      input.placeholder = "Their name, as it shows in your chats";
      input.autocomplete = "off";
      const label = createElement("label", "vn-input-label", "Someone new");
      label.htmlFor = input.id;
      const next = createElement("button", "vn-next-step", "Next ▶");
      next.type = "submit";
      const row = createElement("div", "vn-input-row");
      row.append(input, next);
      form.append(label, row);
      // Nothing is saved yet: a new person is only added when the game starts.
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        const name = input.value.trim();
        if (!name) showSetupMessage("Write their name first.");
        else if (store.get(name) && store.get(name).archived) showSetupMessage(`${name} is archived. Restore them from Archived on the character select first.`);
        else if (store.get(name)) showSetupMessage(`${name} is already here. Pick them above.`);
        // Neither crush nor friend is marked for someone new: that's for you to say.
        else goToStep("kind", { name, kind: null });
      });

      const fromChat = createButton("vn-choice vn-choice-chat", "💬 From a chat, on the Analyzer", () => {
        setup = null;
        draw(false);
        onAnalyzeChat();
      });
      return [createElement("p", "vn-question", "Who is this story about?"), choices, form, fromChat];
    }

    // Step 2: crush or friend. The one they are now is marked.
    function drawKindStep() {
      const choices = createElement("div", "vn-setup-choices");
      people.kinds.forEach((kind) => {
        const choice = createButton("vn-choice", `${kind.emoji} ${kind.label}`, () => goToStep("goal", { kind: kind.id, goal: setup.kind === kind.id ? setup.goal : "" }));
        choice.dataset.kind = kind.id;
        choice.setAttribute("aria-pressed", String(setup.kind === kind.id));
        choices.append(choice);
      });
      return [createElement("p", "vn-question", `Who is ${setup.name} to you?`), choices];
    }

    // Step 3: pick a suggested goal or write one.
    function drawGoalStep() {
      const input = createElement("input", "vn-input vn-goal-input");
      input.id = "vn-goal";
      input.type = "text";
      input.maxLength = people.limits.goal;
      input.placeholder = "Or write your own goal";
      input.autocomplete = "off";
      input.value = setup.goal;
      const suggestions = createElement("div", "vn-setup-choices");
      const markPicked = () =>
        suggestions.querySelectorAll(".vn-choice").forEach((choice) => choice.setAttribute("aria-pressed", String(choice.textContent === setup.goal)));
      people.goalSuggestions(setup.kind, setup.name).forEach((goal) => {
        const choice = createButton("vn-choice", goal, () => {
          setup.goal = goal;
          input.value = goal;
          markPicked();
        });
        suggestions.append(choice);
      });
      markPicked();
      input.addEventListener("input", () => {
        setup.goal = input.value;
        markPicked();
      });
      const next = () => {
        if (setup.goal.trim()) goToStep("options");
        else showSetupMessage("Pick a goal, or write your own.");
      };
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter") next();
      });
      // Shown, because the box's hint disappears once a goal is in it.
      const label = createElement("label", "vn-input-label", "Your goal");
      label.htmlFor = input.id;
      const field = createElement("div", "vn-goal-field");
      field.append(label, input);
      const nextButton = createButton("vn-next-step vn-goal-next", "Next ▶", next);
      return [createElement("p", "vn-question", `What's your goal with ${setup.name}?`), suggestions, field, nextButton];
    }

    // "+12 ↑", "−4 ↓", "same", or "first reading" when there's nothing measured before it.
    function changeText(value, before) {
      if (before === null || before === undefined) return "first reading";
      if (value === before) return "same";
      return value > before ? `+${value - before} ↑` : `−${before - value} ↓`;
    }

    // The relationship level at the top of 📊 Stats: level and stage, a bar to the next level, and
    // where the XP came from (js/game-progress.js).
    function createLevelSection(person) {
      const progress = global.ChatGameProgress;
      const { level, stage, xp, intoLevel, nextStage, sources } = progress.levelFor(person);
      const section = createElement("div", "level-section");
      const toNext = `${intoLevel}/${progress.XP_PER_LEVEL} XP to ${nextStage || `level ${level + 1}`}`;
      section.append(createElement("p", "level-title", `Lv ${level} · ${stage}`), views.meter("Relationship level", intoLevel), createElement("p", "hint", toNext));
      // Each source as [one, many], so a count of 1 reads "1 badge".
      const rows = [
        [["counted chat", "counted chats"], sources.chats],
        [["badge", "badges"], sources.badges],
        [["mission done", "missions done"], sources.missions],
        [["goal reached", "goals reached"], sources.goals],
      ];
      const list = createElement("ul", "xp-sources");
      rows.forEach(([[one, many], source]) => {
        const item = createElement("li", "");
        item.append(createElement("span", "", `${source.count} ${source.count === 1 ? one : many}`), createElement("span", "xp-amount", `+${source.xp}`));
        list.append(item);
      });
      section.append(
        createElement("h4", "achievements-heading", `Where the ${xp} XP came from`),
        list,
        createElement(
          "p",
          "hint",
          "Each chat earns its score ÷ 5, plus (Reciprocity + Engagement) ÷ 20 when they were measured; a chat too short to tell earns nothing. Each badge +10, each mission done +5, each goal reached +25. XP only adds up, so a level never goes down."
        )
      );
      return section;
    }

    // 📊 Stats: the four measured stats from their newest measured chat, each with a bar, the change
    // since the measured chat before it, and how sure it is; then the two that can't be measured yet.
    function createStatsWindow(person) {
      const progress = global.ChatGameProgress;
      const { latest, previous } = progress.latestStats(person);
      const parts = [createLevelSection(person)];
      const newest = person.history[person.history.length - 1];
      if (newest && newest.stats && newest.stats.tooShort) {
        parts.push(createElement("p", "hint", `Your last chat had only ${newest.stats.theirMessages} of ${person.name}'s messages, too short to tell. These are from the chat before.`));
      }
      if (!latest) {
        parts.push(createElement("p", "hint", `No stats yet. They're measured from each chat with ${person.name} you count from now on; chats counted before stats existed (Nov 23, 2026) only kept their score.`));
      } else {
        parts.push(createElement("p", "hint", `From your chat counted ${people.formatDay(latest.countedAt)} · confidence ${latest.stats.confidence} (${latest.stats.theirMessages} messages from ${person.name})`));
        const list = createElement("ul", "stat-list");
        progress.STATS.forEach((stat) => {
          const value = latest.stats[stat.id];
          const item = createElement("li", "stat");
          item.dataset.stat = stat.id;
          const name = createElement("span", "stat-name", stat.label);
          if (value === null) {
            item.append(name, createElement("span", "stat-missing", "needs a second chat"), createElement("span", "stat-about", stat.about));
          } else {
            const change = changeText(value, previous ? previous.stats[stat.id] : null);
            item.append(name, views.meter(stat.label, value), createElement("span", "stat-value", String(value)), createElement("span", "stat-change", change), createElement("span", "stat-about", stat.about));
          }
          list.append(item);
        });
        parts.push(list);
      }
      const unmeasured = createElement("ul", "stat-list");
      progress.UNMEASURED.forEach((stat) => {
        const item = createElement("li", "stat");
        item.dataset.stat = stat.id;
        item.append(createElement("span", "stat-name", stat.label), createElement("span", "stat-missing", "not measured yet"));
        unmeasured.append(item);
      });
      parts.push(
        unmeasured,
        createElement("p", "hint", "Closeness and Trust need knowing what you shared, which the app can't read from text yet. None of these stats change the \"likes you\" score.")
      );
      return parts;
    }

    // A titled group of choices where one is picked, like How hard or How long. Each choice gets
    // `data-<key>="<id>"`, and `onPick(id)` saves the pick.
    function createPickGroup(title, key, options, pickedId, onPick) {
      const heading = createElement("p", "vn-input-label", title);
      heading.id = `vn-pick-${key}`;
      const choices = createElement("div", `vn-setup-choices vn-pick-${key}`);
      choices.setAttribute("role", "group");
      choices.setAttribute("aria-labelledby", heading.id);
      options.forEach((option) => {
        const choice = createButton("vn-choice", "", () => {
          onPick(option.id);
          choices.querySelectorAll(".vn-choice").forEach((other) => other.setAttribute("aria-pressed", String(other === choice)));
        });
        choice.dataset[key] = option.id;
        choice.setAttribute("aria-pressed", String(pickedId === option.id));
        choice.append(createElement("span", "vn-choice-name", option.name), createElement("span", "vn-choice-detail", option.detail));
        choices.append(choice);
      });
      const group = createElement("div", "vn-pick-group");
      group.append(heading, choices);
      return group;
    }

    // Step 4, optional: how hard and how long. Normal and No end are picked to start with, so Start alone skips both.
    function drawOptionsStep() {
      const difficulties = people.difficulties.map(({ id, emoji, label, about }) => ({ id, name: `${emoji} ${label}`, detail: about }));
      const durations = people.durations.map(({ id, label }) => {
        const endsAt = people.endsAtFor(id);
        return { id, name: label, detail: endsAt ? `Until ${people.formatDay(endsAt)}` : "Play as long as you like" };
      });
      return [
        createElement("p", "vn-question", "How hard, and how long?"),
        createElement("p", "vn-setup-hint", "Both are optional, and neither changes how much they like you."),
        createPickGroup("How hard", "difficulty", difficulties, setup.difficulty, (id) => (setup.difficulty = id)),
        createPickGroup("How long", "duration", durations, setup.duration, (id) => (setup.duration = id)),
        createButton("vn-start", "▶ Start", startGame),
      ];
    }

    // Saves the new game (adding the person first if they're new) and opens their story where it begins.
    function startGame() {
      const { name, kind } = setup;
      const goal = setup.goal.trim();
      if (!goal) {
        showSetupMessage("Pick a goal, or write your own.");
        return;
      }
      const existing = store.get(name);
      // Only a game still on has something to lose, so only then does it ask first.
      const day = existing && people.gameDay(existing);
      if (existing && existing.goal && !existing.complete && !(day && day.ended)) {
        const replace = global.confirm(`Replace ${name}'s goal "${existing.goal}" (${existing.progress}/100) with "${goal}"? Progress starts over at 50.`);
        if (!replace) return;
      }
      if (!existing) {
        const created = store.create(name, kind);
        if (created.error) {
          showSetupMessage(created.error);
          return;
        }
      }
      const outcome = store.setGoal(name, goal, { kind, difficulty: setup.difficulty, duration: setup.duration });
      if (outcome.error) {
        showSetupMessage(outcome.error);
        return;
      }
      setup = null;
      // The Analyzer's panels about this person redraw too.
      people.announceChange(container);
      openScene(name, { startAt: "newGame" });
    }

    function createCharacterCard(person, settings) {
      const card = createButton("character-card", "", () => openScene(person.name));
      card.dataset.name = person.name;
      const last = person.history[person.history.length - 1];
      // With no chats yet, the line above already says so.
      const notes = last ? [`Last chat ${people.formatDay(last.countedAt)} · ${person.history.length} counted`] : [];
      if (settings.achievements) {
        const achievements = people.achievementList(person);
        notes.push(`🏆 ${achievements.filter((achievement) => achievement.unlockedAt).length}/${achievements.length}`);
      }
      card.append(createPortrait(person, settings), views.nameHeading(person, "span"), views.affectionLine(person, settings, "span"));
      if (person.goal) card.append(createElement("span", "character-goal", `🎯 ${person.goal}${person.complete ? " ✓" : ""}`));
      const day = people.gameDayLabel(person);
      if (day) card.append(createElement("span", "character-day", `⏳ ${day}`));
      card.append(createElement("span", "character-notes", notes.join(" · ")));
      return card;
    }

    function drawScene(person, animate) {
      const settings = store.settings();
      const lines = global.ChatGameNarrative.storyFor(person, settings);
      if (scene.startAt) {
        scene.line = Math.max(0, lines.findIndex((line) => line.event === scene.startAt));
        scene.startAt = null;
      }
      scene.line = Math.min(scene.line, lines.length - 1);
      const view = createElement("section", `vn-frame vn-scene ${person.kind}`);
      view.setAttribute("aria-label", `${person.name}'s story`);

      // Top right: the day of a game with an end ("⏳ Day 3 of 7"), and their stage and hearts.
      const topStatus = createElement("div", "vn-topbar-status");
      const day = people.gameDayLabel(person);
      if (day) topStatus.append(createElement("p", "vn-day", `⏳ ${day}`));
      topStatus.append(views.affectionLine(person, settings));
      const topBar = createElement("div", "vn-topbar");
      topBar.append(createButton("vn-back", "◀ Characters", showSelect), createElement("p", "vn-title", "Your story"), topStatus);

      const label = createElement("p", "vn-label");
      const text = createElement("p", "vn-text");
      text.setAttribute("aria-hidden", "true");
      // Screen readers hear each whole line once, not every letter as it types.
      const spoken = createElement("p", "visually-hidden");
      spoken.setAttribute("aria-live", "polite");
      const counter = createElement("span", "vn-count");
      const nextButton = createElement("button", "vn-next", "▼");
      nextButton.type = "button";
      nextButton.setAttribute("aria-label", "Next line");
      const footer = createElement("div", "vn-dialogue-footer");
      footer.append(counter, nextButton);
      const dialogue = createElement("div", "vn-dialogue");
      dialogue.append(createElement("p", "vn-nameplate", person.name), label, text, spoken, footer);

      const portrait = createPortrait(person, settings);
      const choices = createElement("div", "vn-choices");
      const endsOnFocus = lines[lines.length - 1].event === "focus";
      // When the game's time is up, the story ends on starting a new one rather than counting more chats.
      const timeUp = lines[lines.length - 1].event === "timeUp";

      // The choices at the story's end, by `scene.focus`: null, the focus question's answers and Not
      // now; { id, added, message }, the picked suggestion's Make it a mission and Done; "done", the usual
      // Count a new chat (or New Game) and Read it again.
      function renderChoices() {
        choices.replaceChildren();
        // Five answers need a tighter layout than the usual two choices.
        choices.classList.toggle("is-focus", endsOnFocus && scene.focus === null);
        if (endsOnFocus && scene.focus === null) {
          global.ChatGameNarrative.FOCUS_CHOICES.forEach((choice) => {
            const answer = createButton("vn-choice vn-focus-choice", choice.label, () => pickFocus(choice.id));
            answer.dataset.focus = choice.id;
            choices.append(answer);
          });
          choices.append(createButton("ghost small vn-focus-skip", "Not now ▸", endFocus));
        } else if (scene.focus && scene.focus.id) {
          const make = createButton("vn-choice vn-focus-mission", scene.focus.added ? "✓ In your missions" : "✏️ Make it a mission", makeFocusMission);
          make.disabled = scene.focus.added;
          choices.append(make, createButton("vn-choice vn-focus-done", "Done ▸", endFocus));
          if (scene.focus.message) {
            const status = createElement("p", "status vn-focus-status", scene.focus.message);
            status.setAttribute("role", "status");
            status.dataset.kind = scene.focus.added ? "success" : "error";
            choices.append(status);
          }
        } else {
          choices.append(
            timeUp ? createButton("vn-choice", `✦ New Game with ${person.name}`, () => openSetup(person)) : createButton("vn-choice", "💬 Count a new chat", onAnalyzeChat),
            createButton("vn-choice", "↺ Read it again", () => {
              showLine(0, true);
              nextButton.focus();
            })
          );
        }
      }

      // The picked answer's suggestion in the dialogue box. It isn't saved or part of the story.
      function showFocus(typeOut) {
        const suggestion = global.ChatGameNarrative.focusSuggestion(person, scene.focus.id);
        label.textContent = `Your focus · ${suggestion.label}`;
        spoken.textContent = suggestion.text;
        portrait.dataset.mood = "neutral";
        dialogue.classList.remove("is-event");
        eventTitle.hidden = true;
        typeText(text, suggestion.text, typeOut);
      }

      function focusFirstChoice() {
        if (choices.firstChild) choices.firstChild.focus();
      }

      function pickFocus(id) {
        scene.focus = { id, added: false, message: "" };
        showFocus(true);
        renderChoices();
        focusFirstChoice();
      }

      function endFocus() {
        scene.focus = "done";
        renderChoices();
        focusFirstChoice();
      }

      // Adds the suggestion as one of your missions, then redraws so the Missions window has it too.
      function makeFocusMission() {
        const { mission } = global.ChatGameNarrative.focusSuggestion(person, scene.focus.id);
        const outcome = store.addOwnMission(person.name, mission);
        scene.focus = { ...scene.focus, added: !outcome.error, message: outcome.error || `Added to your missions: ${mission}.` };
        people.announceChange(container);
        refresh();
        const done = container.querySelector(".vn-focus-done");
        if (done) done.focus();
      }
      // An event's title fades in over the stage, like a chapter title in a visual novel.
      const eventTitle = createElement("p", "vn-event-title");
      eventTitle.setAttribute("aria-hidden", "true");
      eventTitle.hidden = true;
      const stage = createElement("div", "vn-stage");
      stage.append(portrait, eventTitle, choices);

      // Like in a visual novel, a click on the box or the stage goes on; the ▼ button does it from the keyboard.
      dialogue.addEventListener("click", advance);
      stage.addEventListener("click", (event) => {
        if (!event.target.closest(".vn-choices")) advance();
      });

      const menu = createElement("nav", "vn-menu");
      menu.setAttribute("aria-label", "Story menu");
      const menuItems = [["log", "Log"], ["skip", "Skip ▸▸"], ["stats", "Stats"], ["memories", "Memories"]];
      if (settings.missions) menuItems.push(["missions", "Missions"]);
      if (settings.achievements) menuItems.push(["achievements", "Achievements"]);
      menuItems.push(["profile", "Profile"]);
      menuItems.forEach(([id, itemText]) => {
        const item = createButton("vn-menu-item", itemText, () => (id === "skip" ? showLine(lines.length - 1, false) : openWindow(id)));
        item.dataset.menu = id;
        menu.append(item);
      });

      view.append(topBar, stage, dialogue, menu);
      view.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && scene.window) closeWindow();
      });

      function showLine(index, typeOut) {
        scene.line = index;
        const line = lines[index];
        const atEnd = index === lines.length - 1;
        const nextHadFocus = document.activeElement === nextButton;
        label.textContent = line.memory ? `✦ Event · ${line.label}` : line.label;
        spoken.textContent = line.text;
        counter.textContent = `${index + 1} / ${lines.length}`;
        portrait.dataset.mood = line.mood;
        dialogue.classList.toggle("is-event", Boolean(line.memory));
        // Hiding it first, and letting the browser notice, replays the fade-in for two events in a row.
        eventTitle.hidden = true;
        void eventTitle.offsetWidth;
        eventTitle.hidden = !line.memory;
        eventTitle.textContent = line.memory ? line.memory.title : "";
        // At the end, choices take the ▼ button's place. Anywhere else, the focus question starts over.
        choices.hidden = !atEnd;
        nextButton.hidden = atEnd;
        if (atEnd) renderChoices();
        else scene.focus = null;
        if (atEnd && nextHadFocus) focusFirstChoice();
        typeText(text, line.text, typeOut);
      }

      function advance() {
        if (finishTyping()) return;
        if (scene.line < lines.length - 1) showLine(scene.line + 1, true);
      }

      function openWindow(id) {
        closeWindow(false);
        scene.window = id;
        scene.notice = null;
        const panel = drawWindow(id);
        view.append(panel);
        panel.querySelector(".vn-window-close").focus();
      }

      function closeWindow(returnFocus = true) {
        const id = scene.window;
        scene.window = null;
        scene.notice = null;
        const open = view.querySelector(".vn-window");
        if (open) open.remove();
        const item = returnFocus && menu.querySelector(`[data-menu="${id}"]`);
        if (item) item.focus();
      }

      function drawWindow(id) {
        const panel = createElement("div", "vn-window");
        panel.dataset.window = id;
        panel.setAttribute("role", "dialog");
        const heading = createElement("h3", "vn-window-title", WINDOW_TITLES[id]);
        heading.id = `vn-window-${id}`;
        panel.setAttribute("aria-labelledby", heading.id);
        const head = createElement("div", "vn-window-head");
        head.append(heading, createButton("vn-window-close ghost small", "✕ Close", () => closeWindow()));
        const body = createElement("div", "vn-window-body");
        body.append(...windowContent(id));
        panel.append(head, body);
        return panel;
      }

      function windowContent(id) {
        if (id === "log") {
          // Like a galgame's backlog: every line read so far.
          const log = createElement("ol", "vn-log");
          lines.slice(0, scene.line + 1).forEach((line) => {
            const item = createElement("li", line.mood);
            item.append(createElement("span", "vn-log-label", line.label), createElement("span", "", line.text));
            log.append(item);
          });
          return [log];
        }
        if (id === "stats") return createStatsWindow(person);
        if (id === "memories") return createMemoriesWindow();
        if (id === "missions") return createMissionsWindow();
        if (id === "achievements") {
          const achievements = people.achievementList(person);
          const unlocked = achievements.filter((achievement) => achievement.unlockedAt).length;
          return [createElement("p", "hint", `🏆 ${unlocked} of ${achievements.length} unlocked`), views.achievementList(person)];
        }
        const parts = [views.nameHeading(person), createElement("p", "hint", `Added ${people.formatDay(person.addedAt)} · ${person.history.length} chats counted`)];
        if (person.goal) parts.push(views.goalProgress(person));
        parts.push(createElement("h4", "achievements-heading", "Chats"), views.history(person, settings));
        const status = createElement("p", "status vn-window-status", scene.notice ? scene.notice.text : "");
        status.setAttribute("role", "status");
        if (scene.notice) status.dataset.kind = scene.notice.kind;
        const actions = views.personActions(person, store);
        // Archive goes before Remove, since it's the one to try first: it hides them without deleting.
        actions.insertBefore(createButton("ghost small person-archive", `Archive ${person.name}`, () => setArchived(person.name, true)), actions.querySelector(".person-remove"));
        parts.push(createRenameForm(status), actions, status);
        return parts;
      }

      // 🎞 Memories: every event in the story, oldest first, each with a button that jumps the story there.
      function createMemoriesWindow() {
        const memories = lines.map((line, index) => ({ line, index })).filter(({ line }) => line.memory);
        if (memories.length === 0) return [createElement("p", "hint", `No memories yet. Events appear as your story with ${person.name} grows.`)];
        const list = createElement("ol", "memory-list");
        memories.forEach(({ line, index }) => {
          const item = createElement("li", `memory ${line.mood}`);
          const jump = createButton("ghost small memory-go", "▸", () => {
            closeWindow(false);
            showLine(index, true);
            nextButton.focus();
          });
          jump.setAttribute("aria-label", `Go to ${line.memory.title}`);
          item.append(createElement("span", "memory-when", line.label), createElement("span", "memory-title", line.memory.title), jump);
          list.append(item);
        });
        return [createElement("p", "hint", "Moments from your story, each from a real change in your counted chats."), list];
      }

      // Missions: the app's from the last chat, yours (each with "I did this" and "Drop", and a box to
      // write one), then Past missions, each marked as shown by a chat or marked by you.
      function createMissionsWindow() {
        const parts = [];
        if (person.missions) parts.push(views.missions(person));
        else parts.push(createElement("p", "hint", `No missions from the chat right now. Count your next chat with ${person.name} to get new ones.`));

        const status = createElement("p", "status vn-window-status", scene.notice ? scene.notice.text : "");
        status.setAttribute("role", "status");
        if (scene.notice) status.dataset.kind = scene.notice.kind;
        const own = createElement("div", "own-missions");
        own.append(createElement("h4", "missions-heading", "✏️ Your missions"));
        if (person.ownMissions.length === 0) own.append(createElement("p", "hint", "None yet. Write one below, in your own words, and mark it when you've done it."));
        const list = createElement("ul", "own-mission-list");
        person.ownMissions.forEach((mission) => {
          const item = createElement("li", "own-mission");
          item.dataset.id = mission.id;
          const actions = createElement("div", "own-mission-actions");
          actions.append(createButton("secondary small own-mission-done", "✓ I did this", () => markOwnMissionDone(mission)), createButton("ghost small own-mission-drop", "Drop", () => dropOwnMission(mission)));
          item.append(createElement("span", "own-mission-text", mission.text), actions);
          list.append(item);
        });
        own.append(list, createOwnMissionForm(status), status);
        parts.push(own);
        if (person.missionLog.length > 0) parts.push(createElement("h4", "achievements-heading", "Past missions"), views.missionLog(person));
        return parts;
      }

      // After adding, marking or dropping one of your missions: say what happened, redraw, and keep the
      // keyboard in the box, so the message just under it is in view.
      function afterOwnMissionChange(text, kind = "success") {
        scene.notice = { text, kind };
        people.announceChange(container);
        refresh(".own-mission-input");
      }

      function markOwnMissionDone(mission) {
        const outcome = store.completeOwnMission(person.name, mission.id);
        if (outcome.error) return afterOwnMissionChange(outcome.error, "error");
        const gains = [outcome.goalPoints > 0 ? `+${outcome.goalPoints} to your goal` : "", `+${global.ChatGameProgress.MISSION_XP} XP`].filter(Boolean).join(", ");
        const badges = outcome.unlocked.length > 0 ? ` 🏆 Unlocked: ${outcome.unlocked.map((achievement) => achievement.name).join(", ")}.` : "";
        afterOwnMissionChange(`✅ Done: ${mission.text}. ${gains}.${badges}`);
      }

      function dropOwnMission(mission) {
        store.dropOwnMission(person.name, mission.id);
        afterOwnMissionChange(`Dropped: ${mission.text}. Nothing gained or lost.`);
      }

      // The box to write a mission, with ideas from the design's three groups that fill it in.
      function createOwnMissionForm(status) {
        const form = createElement("form", "own-mission-form");
        const input = createElement("input", "vn-input own-mission-input");
        input.id = "vn-own-mission";
        input.type = "text";
        input.maxLength = people.limits.mission;
        input.placeholder = `Like “Ask ${person.name} about their week”`;
        input.autocomplete = "off";
        const label = createElement("label", "vn-input-label", "Write a mission");
        label.htmlFor = input.id;
        const add = createElement("button", "ghost small own-mission-add", "Add");
        add.type = "submit";
        const row = createElement("div", "vn-input-row");
        row.append(input, add);
        const ideas = createElement("details", "own-mission-ideas");
        ideas.append(createElement("summary", "", "💡 Ideas"));
        people.ownMissionIdeas(person.name).forEach(({ group, ideas: groupIdeas }) => {
          const choices = createElement("div", "own-mission-idea-group");
          groupIdeas.forEach((idea) =>
            choices.append(
              createButton("ghost small own-mission-idea", idea, () => {
                input.value = idea;
                input.focus();
              })
            )
          );
          ideas.append(createElement("p", "vn-input-label", group), choices);
        });
        form.append(label, row, ideas);
        form.addEventListener("submit", (event) => {
          event.preventDefault();
          const outcome = store.addOwnMission(person.name, input.value);
          if (outcome.error) {
            status.textContent = outcome.error;
            status.dataset.kind = "error";
            return;
          }
          afterOwnMissionChange(`Added: ${input.value.trim()}. Tap “I did this” when you've done it.`);
        });
        return form;
      }

      // Rename, for a typo or when chats show them under another name. The scene stays open under the new name.
      function createRenameForm(status) {
        const form = createElement("form", "rename-form");
        const input = createElement("input", "vn-input rename-input");
        input.id = "vn-rename";
        input.type = "text";
        input.maxLength = people.limits.name;
        input.value = person.name;
        input.autocomplete = "off";
        const label = createElement("label", "vn-input-label", "Name, as it shows in your chats");
        label.htmlFor = input.id;
        const button = createElement("button", "ghost small rename-button", "Rename");
        button.type = "submit";
        const row = createElement("div", "vn-input-row");
        row.append(input, button);
        form.append(label, row);
        form.addEventListener("submit", (event) => {
          event.preventDefault();
          const outcome = store.rename(person.name, input.value);
          if (outcome.error) {
            status.textContent = outcome.error;
            status.dataset.kind = "error";
            return;
          }
          scene.name = outcome.person.name;
          scene.notice = { text: `Renamed to ${outcome.person.name}. Chats that show this name now count for them.`, kind: "success" };
          people.announceChange(container);
          // Stay by the box, so the message just below it is in view.
          refresh(".rename-input");
        });
        return form;
      }

      showLine(scene.line, animate);
      // After a redraw at the end, the picked answer's suggestion is still showing.
      if (scene.focus && scene.focus.id) showFocus(false);
      if (scene.window) view.append(drawWindow(scene.window));
      return view;
    }

    draw(false);
    return { refresh, openScene, showSelect, current: () => (scene ? { ...scene } : null) };
  }

  global.ChatGameUi = { ANALYZER, GAME, createScreens, createGame };
})(window);
