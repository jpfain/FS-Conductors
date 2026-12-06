const SCHEDULE_CHANGE_LOG_KEY = "conductor_schedule_change_log";
const MAX_SCHEDULE_CHANGE_LOG_ENTRIES = 250;
let displayedChangeLogSequence = 0;

function readScheduleChangeLog() {
  const raw = getLocalStorageValue(SCHEDULE_CHANGE_LOG_KEY);
  if (!raw) {
    return { entries: [], nextSequence: 1, sharedThroughSequence: 0 };
  }

  try {
    const data = JSON.parse(raw);
    if (!data || !Array.isArray(data.entries) ||
        !Number.isInteger(data.nextSequence) ||
        !Number.isInteger(data.sharedThroughSequence) ||
        data.entries.some(entry =>
          !entry ||
          !Number.isInteger(entry.sequence) ||
          typeof entry.timestamp !== "string" ||
          !Array.isArray(entry.changes) ||
          entry.changes.some(change => typeof change !== "string")
        )) {
      throw new Error("The saved change history has an invalid format.");
    }
    return data;
  } catch (error) {
    console.error("Could not read the schedule change history:", error);
    return null;
  }
}

function saveScheduleChangeLog(data) {
  return setLocalStorageValue(SCHEDULE_CHANGE_LOG_KEY, JSON.stringify(data));
}

function formatChangeValue(value, fallback = "none") {
  return value === undefined || value === null || value === ""
    ? fallback
    : String(value);
}

function getUnavailableDates(state, name) {
  const dates = state.unavailability && state.unavailability[name];
  return Array.isArray(dates) ? [...dates].sort() : [];
}

function getScheduleChangeDetails(previousState, nextState) {
  const changes = [];
  const previousSlots = new Map(
    getAllScheduleSlots(previousState).map(slot => [slot.dateKey, slot.conductor])
  );
  const nextSlots = new Map(
    getAllScheduleSlots(nextState).map(slot => [slot.dateKey, slot.conductor])
  );
  const blackoutDates = new Set([
    ...Object.keys(previousState.blackouts || {}),
    ...Object.keys(nextState.blackouts || {})
  ]);
  const assignmentDates = [...new Set([...previousSlots.keys(), ...nextSlots.keys()])].sort();
  const assignmentChanges = [];

  assignmentDates.forEach(dateKey => {
    const previous = previousSlots.get(dateKey);
    const next = nextSlots.get(dateKey);
    if (previous === next || blackoutDates.has(dateKey)) return;
    assignmentChanges.push(
      `${formatFullDateWithDay(dateKey)}: ${formatChangeValue(previous, "Unassigned")} to ${formatChangeValue(next, "Unassigned")}`
    );
  });

  if (assignmentChanges.length > 20) {
    changes.push(...assignmentChanges.slice(0, 20));
    changes.push(`${assignmentChanges.length - 20} additional assignment changes.`);
  } else {
    changes.push(...assignmentChanges);
  }

  blackoutDates.forEach(dateKey => {
    const previous = previousState.blackouts && previousState.blackouts[dateKey];
    const next = nextState.blackouts && nextState.blackouts[dateKey];
    if (previous === next) return;
    const dateLabel = formatFullDateWithDay(dateKey);
    if (next) {
      changes.push(`Meeting canceled on ${dateLabel}: ${formatChangeValue(next, "Cancelled")}.`);
    } else {
      changes.push(`Meeting cancellation removed for ${dateLabel}.`);
    }
  });

  const slotDetailDates = new Set([
    ...Object.keys(previousState.slotDetails || {}),
    ...Object.keys(nextState.slotDetails || {})
  ]);
  slotDetailDates.forEach(dateKey => {
    const previous = (previousState.slotDetails && previousState.slotDetails[dateKey]) || {};
    const next = (nextState.slotDetails && nextState.slotDetails[dateKey]) || {};
    const detailChanges = [];
    ["time", "location"].forEach(field => {
      if (previous[field] !== next[field]) {
        const label = field === "time" ? "Time" : "Location";
        detailChanges.push(
          `${label}: ${formatChangeValue(previous[field], "default")} to ${formatChangeValue(next[field], "default")}`
        );
      }
    });
    if (detailChanges.length) {
      changes.push(`${formatFullDateWithDay(dateKey)} meeting details changed (${detailChanges.join("; ")}).`);
    }
  });

  [["defaultTime", "Default meeting time"], ["defaultLocation", "Default meeting location"]]
    .forEach(([field, label]) => {
      if (previousState[field] !== nextState[field]) {
        changes.push(
          `${label} changed from ${formatChangeValue(previousState[field])} to ${formatChangeValue(nextState[field])}.`
        );
      }
    });

  if (previousState.rotationStartDate !== nextState.rotationStartDate) {
    changes.push(
      `Rotation start date changed from ${formatChangeValue(previousState.rotationStartDate)} to ${formatChangeValue(nextState.rotationStartDate)}.`
    );
  }

  if (JSON.stringify(previousState.roster || []) !== JSON.stringify(nextState.roster || [])) {
    const oldRoster = previousState.roster || [];
    const newRoster = nextState.roster || [];
    const added = newRoster.filter(name => !oldRoster.includes(name));
    const removed = oldRoster.filter(name => !newRoster.includes(name));
    const summary = [];
    if (added.length) summary.push(`added ${added.join(", ")}`);
    if (removed.length) summary.push(`removed ${removed.join(", ")}`);
    if (!summary.length) summary.push("conductor order changed");
    changes.push(`Roster updated: ${summary.join("; ")}.`);
  }

  const availabilityNames = new Set([
    ...Object.keys(previousState.unavailability || {}),
    ...Object.keys(nextState.unavailability || {})
  ]);
  availabilityNames.forEach(name => {
    const previous = getUnavailableDates(previousState, name);
    const next = getUnavailableDates(nextState, name);
    if (JSON.stringify(previous) === JSON.stringify(next)) return;
    const added = next.filter(dateKey => !previous.includes(dateKey));
    const removed = previous.filter(dateKey => !next.includes(dateKey));
    const details = [];
    if (added.length) details.push(`unavailable on ${added.map(formatShortDate).join(", ")}`);
    if (removed.length) details.push(`available again on ${removed.map(formatShortDate).join(", ")}`);
    changes.push(`${name}'s availability changed: ${details.join("; ")}.`);
  });

  if (previousState.lockPastDates !== nextState.lockPastDates) {
    changes.push(`Past-date locking ${nextState.lockPastDates === false ? "disabled" : "enabled"}.`);
  }

  return changes;
}

function recordScheduleChange(previousState, nextState) {
  if (!previousState || !nextState) return;

  try {
    const changes = getScheduleChangeDetails(previousState, nextState);
    if (!changes.length) return;

    const data = readScheduleChangeLog();
    if (!data) {
      showStatus("Schedule saved, but its change history could not be read.");
      return;
    }

    data.entries.unshift({
      sequence: data.nextSequence,
      timestamp: new Date().toISOString(),
      changes
    });
    data.nextSequence += 1;
    data.entries = data.entries.slice(0, MAX_SCHEDULE_CHANGE_LOG_ENTRIES);

    if (!saveScheduleChangeLog(data)) {
      showStatus("Schedule saved, but its change history could not be saved.");
    }
  } catch (error) {
    console.error("Could not record schedule changes:", error);
    showStatus(`Schedule saved, but its change history could not be recorded: ${error.message}`);
  }
}

function getUnsharedScheduleChanges(data) {
  return data.entries.filter(entry => entry.sequence > data.sharedThroughSequence);
}

function renderScheduleChangeLog() {
  const list = document.getElementById("changeLogEntries");
  const summary = document.getElementById("changeLogSummary");
  const shareButton = document.getElementById("btnShareChanges");
  const markButton = document.getElementById("btnMarkChangesShared");
  const data = readScheduleChangeLog();

  list.replaceChildren();
  if (!data) {
    summary.textContent = "Change history could not be read. Schedule edits are still being saved.";
    shareButton.disabled = true;
    markButton.disabled = true;
    return;
  }

  const unshared = getUnsharedScheduleChanges(data);
  displayedChangeLogSequence = unshared.length
    ? unshared[0].sequence
    : data.sharedThroughSequence;
  summary.textContent = unshared.length
    ? `${unshared.length} change${unshared.length === 1 ? "" : "s"} since last marked shared.`
    : "No new changes since you last marked the update shared.";
  shareButton.disabled = unshared.length === 0;
  markButton.disabled = unshared.length === 0;

  if (!data.entries.length) {
    const emptyItem = document.createElement("li");
    emptyItem.textContent = "Schedule edits will appear here.";
    list.appendChild(emptyItem);
    return;
  }

  data.entries.forEach(entry => {
    const item = document.createElement("li");
    item.className = "change-log-entry";

    const time = document.createElement("time");
    time.dateTime = entry.timestamp;
    const timestamp = new Date(entry.timestamp);
    time.textContent = Number.isFinite(timestamp.getTime())
      ? timestamp.toLocaleString()
      : entry.timestamp;
    item.appendChild(time);

    const details = document.createElement("ul");
    entry.changes.forEach(change => {
      const detail = document.createElement("li");
      detail.textContent = change;
      details.appendChild(detail);
    });
    item.appendChild(details);
    list.appendChild(item);
  });
}

function openScheduleChangeLog() {
  renderScheduleChangeLog();
  openAccessibleModal("changeLogModal", "btnCloseChangeLog");
}

function closeScheduleChangeLog() {
  closeAccessibleModal("changeLogModal");
}

function buildScheduleChangeDigest(entries) {
  const lines = ["FS Conductor Schedule - Changes since last shared", ""];
  [...entries].reverse().forEach(entry => {
    const timestamp = new Date(entry.timestamp);
    lines.push(Number.isFinite(timestamp.getTime()) ? timestamp.toLocaleString() : entry.timestamp);
    entry.changes.forEach(change => lines.push(`- ${change}`));
    lines.push("");
  });
  return lines.join("\n").trim();
}

async function shareScheduleChanges() {
  const data = readScheduleChangeLog();
  if (!data) {
    showStatus("Change history could not be read.");
    return;
  }
  const changes = getUnsharedScheduleChanges(data)
    .filter(entry => entry.sequence <= displayedChangeLogSequence);
  if (!changes.length) {
    showStatus("There are no new schedule changes to share.");
    return;
  }

  const text = buildScheduleChangeDigest(changes);
  if (navigator.share) {
    try {
      await navigator.share({ title: "FS Conductor Schedule Changes", text });
      showStatus("Share sheet closed. If you sent the update, mark it shared here.");
    } catch (error) {
      if (error && error.name === "AbortError") {
        showStatus("Sharing cancelled.");
      } else {
        console.error("Could not share schedule changes:", error);
        showStatus(`Could not share schedule changes: ${error.message || "Unknown error"}`);
      }
    }
    return;
  }

  if (navigator.clipboard && navigator.clipboard.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      showStatus("Change summary copied. Paste it into your message, then mark it shared here.");
    } catch (error) {
      console.error("Could not copy schedule changes:", error);
      showStatus(`Could not copy schedule changes: ${error.message || "Unknown error"}`);
    }
    return;
  }

  window.alert(text);
  showStatus("Copy the displayed change summary into your message, then mark it shared here.");
}

function markScheduleChangesShared() {
  const data = readScheduleChangeLog();
  if (!data) {
    showStatus("Change history could not be read.");
    return;
  }
  const latest = data.entries[0];
  const sequenceToShare = Math.min(
    displayedChangeLogSequence,
    latest ? latest.sequence : data.sharedThroughSequence
  );
  if (sequenceToShare <= data.sharedThroughSequence) {
    showStatus("There are no new schedule changes to mark shared.");
    return;
  }

  data.sharedThroughSequence = sequenceToShare;
  if (!saveScheduleChangeLog(data)) {
    showStatus("Could not save the shared-change marker.");
    return;
  }
  renderScheduleChangeLog();
  showStatus("Changes marked as shared.");
}
