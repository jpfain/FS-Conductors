const SCHEDULE_STATE_STORAGE_KEY = "conductor_schedule_state";
const SCHEDULE_STATE_REVISION_KEY = "conductor_schedule_revision";
const APP_DATABASE_NAME = "fs-conductors";
const APP_DATABASE_VERSION = 2;
const APP_DATA_STORE = "appData";
const CLOUD_RECOVERY_BACKUP_ID = "cloud-recovery";
const CLOUD_RECOVERY_BACKUP_KEY = "conductor_cloud_recovery_backup";
const APP_SETTINGS_CACHE = new Map();

let appDatabasePromise = null;
let appStorageMode = "localStorage";
let appStorageInitialized = false;
let cachedScheduleState = null;

function reportStorageError(message, error) {
  console.error(message, error);
  if (typeof showStatus === "function") {
    showStatus(`${message} ${error && error.message ? error.message : ""}`.trim());
  }
}

function getLocalStorageValue(key) {
  try {
    const value = localStorage.getItem(key);
    if (value !== null) APP_SETTINGS_CACHE.set(key, value);
    return value;
  } catch (error) {
    reportStorageError("Could not read saved browser settings.", error);
    return APP_SETTINGS_CACHE.get(key) || null;
  }
}

function setLocalStorageValue(key, value) {
  try {
    localStorage.setItem(key, value);
    APP_SETTINGS_CACHE.set(key, value);
    return true;
  } catch (error) {
    APP_SETTINGS_CACHE.set(key, value);
    reportStorageError("Could not persist browser settings; they will last only for this page session.", error);
    return false;
  }
}

function removeLocalStorageValue(key) {
  try {
    localStorage.removeItem(key);
    APP_SETTINGS_CACHE.delete(key);
    return true;
  } catch (error) {
    reportStorageError("Could not remove a migrated browser setting.", error);
    return false;
  }
}

function cloneScheduleState(state) {
  return state ? JSON.parse(JSON.stringify(state)) : null;
}

function getScheduleStateValidationError(state) {
  if (!state || typeof state !== "object" || Array.isArray(state)) return "Schedule must be an object.";
  if (!Array.isArray(state.roster) || state.roster.some(name => typeof name !== "string" || !name.trim())) {
    return "Schedule roster must contain non-empty names.";
  }
  for (const key of ["contacts", "unavailability", "reminders", "overrides", "blackouts", "slotDetails", "lockedHistory"]) {
    if (state[key] !== undefined && (!state[key] || typeof state[key] !== "object" || Array.isArray(state[key]))) {
      return `Schedule field "${key}" must be an object.`;
    }
  }
  if (state.rotationStartDate !== undefined) {
    if (typeof state.rotationStartDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(state.rotationStartDate)) {
      return "Schedule rotation start date must use YYYY-MM-DD format.";
    }
    const rotationDate = new Date(`${state.rotationStartDate}T00:00:00.000Z`);
    if (!Number.isFinite(rotationDate.getTime()) || rotationDate.toISOString().slice(0, 10) !== state.rotationStartDate) {
      return "Schedule rotation start date is not a valid calendar date.";
    }
  }
  return "";
}

function cacheScheduleState(state) {
  cachedScheduleState = cloneScheduleState(state);
}

function scheduleTimestamp(state) {
  const timestamp = Date.parse(state && state.lastModified ? state.lastModified : "");
  return Number.isFinite(timestamp) ? timestamp : 0;
}

function preserveInvalidLegacySchedule(raw, error) {
  const recoveryKey = `conductor_schedule_state_recovery_${Date.now()}`;
  if (!setLocalStorageValue(recoveryKey, raw)) {
    throw new Error("Invalid legacy schedule data could not be preserved.");
  }
  console.error("Invalid legacy schedule data was preserved before migration.", error);
  alert(`Older saved schedule data was invalid. A recovery copy is preserved in this browser as "${recoveryKey}".`);
}

function openAppDatabase() {
  if (appDatabasePromise) return appDatabasePromise;
  if (!("indexedDB" in window)) {
    appDatabasePromise = Promise.reject(new Error("IndexedDB is unavailable."));
    return appDatabasePromise;
  }

  appDatabasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(APP_DATABASE_NAME, APP_DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(APP_DATA_STORE)) {
        database.createObjectStore(APP_DATA_STORE, { keyPath: "id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Could not open the app database."));
    request.onblocked = () => reject(new Error("Close other app tabs to finish the storage upgrade."));
  });
  return appDatabasePromise;
}

async function readIndexedScheduleState() {
  const database = await openAppDatabase();
  return new Promise((resolve, reject) => {
    const request = database.transaction(APP_DATA_STORE, "readonly")
      .objectStore(APP_DATA_STORE)
      .get("schedule");
    request.onsuccess = () => resolve(request.result ? request.result.value : null);
    request.onerror = () => reject(request.error || new Error("Could not read the schedule from IndexedDB."));
  });
}

async function writeIndexedScheduleState(state) {
  const database = await openAppDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(APP_DATA_STORE, "readwrite");
    transaction.objectStore(APP_DATA_STORE).put({ id: "schedule", value: cloneScheduleState(state) });
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error("Could not write the schedule to IndexedDB."));
    transaction.onabort = () => reject(transaction.error || new Error("The IndexedDB schedule write was aborted."));
  });
}

async function deleteIndexedScheduleState() {
  const database = await openAppDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(APP_DATA_STORE, "readwrite");
    transaction.objectStore(APP_DATA_STORE).delete("schedule");
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error("Could not remove invalid IndexedDB schedule data."));
    transaction.onabort = () => reject(transaction.error || new Error("Removing invalid IndexedDB schedule data was aborted."));
  });
}

async function saveCloudRecoveryBackup(state) {
  const snapshot = {
    createdAt: new Date().toISOString(),
    reason: "Before applying a cloud merge or replacement",
    state: cloneScheduleState(state)
  };
  if (appStorageMode === "indexedDB") {
    const database = await openAppDatabase();
    await new Promise((resolve, reject) => {
      const transaction = database.transaction(APP_DATA_STORE, "readwrite");
      transaction.objectStore(APP_DATA_STORE).put({ id: CLOUD_RECOVERY_BACKUP_ID, value: snapshot });
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error || new Error("Could not save a cloud recovery snapshot."));
      transaction.onabort = () => reject(transaction.error || new Error("Saving the cloud recovery snapshot was aborted."));
    });
  } else if (!setLocalStorageValue(CLOUD_RECOVERY_BACKUP_KEY, JSON.stringify(snapshot))) {
    throw new Error("Could not save a cloud recovery snapshot in browser storage.");
  }
  return snapshot;
}

async function readCloudRecoveryBackup() {
  if (appStorageMode === "indexedDB") {
    const database = await openAppDatabase();
    return new Promise((resolve, reject) => {
      const request = database.transaction(APP_DATA_STORE, "readonly")
        .objectStore(APP_DATA_STORE)
        .get(CLOUD_RECOVERY_BACKUP_ID);
      request.onsuccess = () => resolve(request.result ? request.result.value : null);
      request.onerror = () => reject(request.error || new Error("Could not read the cloud recovery snapshot."));
    });
  }
  const raw = getLocalStorageValue(CLOUD_RECOVERY_BACKUP_KEY);
  return raw ? JSON.parse(raw) : null;
}

function signalScheduleStorageChange() {
  setLocalStorageValue(SCHEDULE_STATE_REVISION_KEY, `${Date.now()}-${Math.random().toString(36).slice(2)}`);
}

function persistScheduleState(state) {
  const previousState = cachedScheduleState ? cloneScheduleState(cachedScheduleState) : null;
  cacheScheduleState(state);

  if (appStorageMode === "indexedDB") {
    return writeIndexedScheduleState(state).then(() => {
      removeLocalStorageValue(SCHEDULE_STATE_STORAGE_KEY);
      recordScheduleChange(previousState, state);
      signalScheduleStorageChange();
      renderStorageStatus();
    }).catch((error) => {
      reportStorageError("IndexedDB failed; trying browser storage fallback.", error);
      appStorageMode = "localStorage";
      const saved = setLocalStorageValue(SCHEDULE_STATE_STORAGE_KEY, JSON.stringify(state));
      if (!saved) throw new Error("Schedule changes could not be saved to IndexedDB or browser storage.");
      recordScheduleChange(previousState, state);
      signalScheduleStorageChange();
      renderStorageStatus();
    });
  }

  const saved = setLocalStorageValue(SCHEDULE_STATE_STORAGE_KEY, JSON.stringify(state));
  if (!saved) return Promise.reject(new Error("Schedule changes could not be saved to this browser."));
  recordScheduleChange(previousState, state);
  signalScheduleStorageChange();
  renderStorageStatus();
  return Promise.resolve();
}

async function readSharedScheduleState() {
  if (appStorageMode === "indexedDB") return readIndexedScheduleState();
  const saved = getLocalStorageValue(SCHEDULE_STATE_STORAGE_KEY);
  return saved ? JSON.parse(saved) : null;
}

async function initializeAppStorage() {
  let indexedState = null;
  try {
    appStorageMode = "indexedDB";
    indexedState = await readIndexedScheduleState();
    if (indexedState) {
      const validationError = getScheduleStateValidationError(indexedState);
      if (validationError) {
        const recoveryKey = `conductor_schedule_recovery_${Date.now()}`;
        if (!setLocalStorageValue(recoveryKey, JSON.stringify(indexedState))) {
          throw new Error("Invalid IndexedDB schedule data could not be preserved.");
        }
        await deleteIndexedScheduleState();
        indexedState = null;
        alert(`Saved schedule data was invalid. A recovery copy is preserved in this browser as "${recoveryKey}".`);
      } else {
        cacheScheduleState(indexedState);
      }
    }
  } catch (error) {
    appStorageMode = "localStorage";
    reportStorageError("Using browser storage fallback.", error);
  }

  const legacyRaw = getLocalStorageValue(SCHEDULE_STATE_STORAGE_KEY);
  if (appStorageMode === "indexedDB" && indexedState && legacyRaw) {
    try {
      const legacyState = JSON.parse(legacyRaw);
      const validationError = getScheduleStateValidationError(legacyState);
      if (validationError) throw new Error(`Invalid legacy schedule format: ${validationError}`);
      if (scheduleTimestamp(legacyState) > scheduleTimestamp(indexedState)) {
        cacheScheduleState(legacyState);
      }
    } catch (error) {
      preserveInvalidLegacySchedule(legacyRaw, error);
    }
  }

  const state = loadAppState();
  if (appStorageMode === "indexedDB") {
    try {
      await writeIndexedScheduleState(state);
      removeLocalStorageValue(SCHEDULE_STATE_STORAGE_KEY);
    } catch (error) {
      reportStorageError("IndexedDB could not save the schedule; using browser storage fallback.", error);
      appStorageMode = "localStorage";
      if (!setLocalStorageValue(SCHEDULE_STATE_STORAGE_KEY, JSON.stringify(state))) {
        throw new Error("The schedule could not be saved to IndexedDB or browser storage.");
      }
    }
  } else {
    const saved = setLocalStorageValue(SCHEDULE_STATE_STORAGE_KEY, JSON.stringify(state));
    if (!saved) throw new Error("The schedule could not be saved to browser storage.");
  }
  appStorageInitialized = true;
  renderStorageStatus();
  return cloneScheduleState(state);
}

function renderStorageStatus() {
  const status = document.getElementById("storageStatus");
  if (!status || !appStorageInitialized) return;
  if (appStorageMode === "indexedDB") {
    status.textContent = "Local storage: IndexedDB";
    status.classList.remove("warning");
    status.title = "Schedule changes are saved in this browser.";
  } else {
    status.textContent = "Local storage: limited fallback";
    status.classList.add("warning");
    status.title = "IndexedDB is unavailable. Export regular JSON backups; browser storage can be cleared or limited.";
  }
}
