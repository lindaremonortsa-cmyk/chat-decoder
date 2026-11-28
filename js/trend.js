// Shows how a crush's scores change over time, from results saved with "Save as file".
(function (global) {
  "use strict";

  // A change this small or smaller counts as "about the same".
  const STEADY_CHANGE = 2;
  const CHART_WIDTH = 320;
  const CHART_HEIGHT = 160;
  const CHART_PADDING = { top: 12, right: 12, bottom: 28, left: 32 };
  const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

  // Reads one saved file. Returns the report, or throws an Error whose message says what's wrong.
  function parseSavedReport(text) {
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error("isn't a saved Chat Decoder result (not valid JSON)");
    }
    const isScore = (value) => Number.isFinite(value) && value >= 0 && value <= 100;
    const savedAt = new Date(data && data.savedAt);
    if (!data || typeof data.chatWith !== "string" || !data.chatWith.trim() || Number.isNaN(savedAt.getTime())) {
      throw new Error("isn't a saved Chat Decoder result (no name or date)");
    }
    if (!isScore(data.rating) || !data.liking || !isScore(data.liking.score)) {
      throw new Error("is missing its scores");
    }
    // Optional, so files saved before they existed still load: null when missing or not a plain object.
    const scoringVersion = Number.isInteger(data.scoringVersion) ? data.scoringVersion : null;
    const indicators = data.indicators && typeof data.indicators === "object" && !Array.isArray(data.indicators) ? data.indicators : null;
    return { chatWith: data.chatWith.trim(), savedAt, rating: data.rating, liking: data.liking.score, scoringVersion, indicators };
  }

  // Groups reports by person, each person's oldest first. People with the most saves come first.
  function groupByPerson(reports) {
    const byName = new Map();
    reports.forEach((report) => {
      if (!byName.has(report.chatWith)) byName.set(report.chatWith, []);
      byName.get(report.chatWith).push(report);
    });
    return [...byName.entries()]
      .map(([name, points]) => ({ name, points: points.sort((first, second) => first.savedAt - second.savedAt) }))
      .sort((first, second) => second.points.length - first.points.length);
  }

  // One sentence about where "how much they like you" is heading.
  function describeTrend(points) {
    if (points.length < 2) return "Save at least two results for this person to see a change.";
    const scores = points.map((point) => point.liking);
    const change = scores[scores.length - 1] - scores[scores.length - 2];
    const direction = Math.sign(change);
    let streak = 0;
    for (let index = scores.length - 1; index > 0; index--) {
      const step = scores[index] - scores[index - 1];
      if (Math.abs(step) <= STEADY_CHANGE || Math.sign(step) !== direction) break;
      streak++;
    }
    if (Math.abs(change) <= STEADY_CHANGE) return `About the same as last time (${formatChange(change)}).`;
    const trend = direction > 0 ? "warming up" : "cooling down";
    const streakNote = streak >= 2 ? `, ${streak} times in a row` : "";
    return `${direction > 0 ? "Up" : "Down"} ${Math.abs(change)} since last time: ${trend}${streakNote}.`;
  }

  function formatChange(change) {
    return change > 0 ? `+${change}` : String(change);
  }

  function svgElement(tag, attributes) {
    const element = document.createElementNS(SVG_NAMESPACE, tag);
    Object.entries(attributes).forEach(([name, value]) => element.setAttribute(name, String(value)));
    return element;
  }

  // A line for "how much they like you" (solid) and one for the rating (light), 0-100, one point per save.
  function createChart(person) {
    const plotWidth = CHART_WIDTH - CHART_PADDING.left - CHART_PADDING.right;
    const plotHeight = CHART_HEIGHT - CHART_PADDING.top - CHART_PADDING.bottom;
    const steps = Math.max(1, person.points.length - 1);
    const x = (index) => CHART_PADDING.left + (person.points.length === 1 ? plotWidth / 2 : (index / steps) * plotWidth);
    const y = (score) => CHART_PADDING.top + (1 - score / 100) * plotHeight;

    const chart = svgElement("svg", { viewBox: `0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`, class: "trend-chart", role: "img" });
    chart.setAttribute(
      "aria-label",
      `How much ${person.name} likes you: ${person.points.map((point) => point.liking).join(", then ")}`
    );
    [0, 50, 100].forEach((score) => {
      chart.append(svgElement("line", { x1: CHART_PADDING.left, x2: CHART_WIDTH - CHART_PADDING.right, y1: y(score), y2: y(score), class: "trend-grid" }));
      const label = svgElement("text", { x: CHART_PADDING.left - 6, y: y(score) + 4, class: "trend-axis", "text-anchor": "end" });
      label.textContent = String(score);
      chart.append(label);
    });

    const line = (key, className) => {
      const coordinates = person.points.map((point, index) => `${x(index)},${y(point[key])}`).join(" ");
      chart.append(svgElement("polyline", { points: coordinates, class: className }));
      person.points.forEach((point, index) => chart.append(svgElement("circle", { cx: x(index), cy: y(point[key]), r: 3.5, class: className })));
    };
    line("rating", "trend-rating");
    line("liking", "trend-liking");

    // Date under the first and last point, and under the middle ones when there's room.
    person.points.forEach((point, index) => {
      const isEnd = index === 0 || index === person.points.length - 1;
      if (!isEnd && person.points.length > 4) return;
      const anchor = person.points.length === 1 ? "middle" : index === 0 ? "start" : isEnd ? "end" : "middle";
      const label = svgElement("text", { x: x(index), y: CHART_HEIGHT - 8, class: "trend-axis", "text-anchor": anchor });
      label.textContent = point.savedAt.toLocaleDateString([], { month: "short", day: "numeric" });
      chart.append(label);
    });
    return chart;
  }

  function createElement(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  // Fills `container` with one chart per person. `failures` lists files that couldn't be read.
  function renderTrends(container, reports, failures = []) {
    container.replaceChildren();
    failures.forEach(({ fileName, reason }) => container.append(createElement("p", "status trend-error", `"${fileName}" ${reason}.`)));
    if (reports.length === 0) {
      if (failures.length === 0) container.append(createElement("p", "hint", "Pick the .json files you saved with Save as file."));
      return;
    }
    if (reports.length === 1) {
      container.append(createElement("p", "hint", "That's one result. Pick at least two saved results to see a change."));
    }
    groupByPerson(reports).forEach((person) => {
      const card = createElement("div", "trend-person");
      const latest = person.points[person.points.length - 1];
      card.append(
        createElement("h3", "", person.name),
        createElement("p", "trend-summary", describeTrend(person.points)),
        createChart(person),
        createLegend(latest)
      );
      container.append(card);
    });
  }

  function createLegend(latest) {
    const legend = createElement("p", "trend-legend");
    const item = (className, text) => {
      const entry = createElement("span", "trend-legend-item");
      entry.append(createElement("span", `trend-swatch ${className}`), text);
      return entry;
    };
    legend.append(item("trend-liking", `Likes you · now ${latest.liking}`), item("trend-rating", `Rating · now ${latest.rating}`));
    return legend;
  }

  // Reads the picked files, skipping (and reporting) any that aren't saved results.
  async function readSavedFiles(files) {
    const reports = [];
    const failures = [];
    for (const file of files) {
      try {
        reports.push(parseSavedReport(await file.text()));
      } catch (error) {
        failures.push({ fileName: file.name, reason: error.message });
      }
    }
    return { reports, failures };
  }

  global.ChatTrend = { parseSavedReport, groupByPerson, describeTrend, renderTrends, readSavedFiles };
})(window);
