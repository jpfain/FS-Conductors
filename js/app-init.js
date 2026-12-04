  /* --- JSON BACKUP & RESTORE HANDLERS --- */
  let pendingJSONBackup = null;

  function exportJSONBackup() {
    const state = loadAppState();
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `conductor-schedule-backup-${getTodayLocalKey()}.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    showStatus("Backup JSON downloaded!");
  }

  async function downloadCloudRecoveryBackup() {
    try {
      const backup = await readCloudRecoveryBackup();
      if (!backup || !backup.state) {
        showStatus("No automatic pre-sync backup is available yet.");
        return;
      }
      const blob = new Blob([JSON.stringify(backup.state, null, 2)], { type: "application/json" });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      const backupDate = new Date(backup.createdAt || "");
      const datePart = Number.isFinite(backupDate.getTime())
        ? backupDate.toISOString().slice(0, 10)
        : getTodayLocalKey();
      link.download = `conductor-pre-sync-backup-${datePart}.json`;
      const objectUrl = link.href;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
      showStatus("Pre-sync recovery backup downloaded.");
    } catch (error) {
      console.error("Could not download the pre-sync recovery backup:", error);
      showStatus(`Could not download the pre-sync recovery backup: ${error.message}`);
    }
  }

  function getBackupEntryCount(value) {
    return value && typeof value === "object" && !Array.isArray(value)
      ? Object.keys(value).length
      : 0;
  }

  function showJSONBackupPreview(importedData, file) {
    pendingJSONBackup = importedData;
    document.getElementById("backupPreviewFileName").innerText = file.name || "Selected backup";
    const backupDate = new Date(importedData.lastModified || "");
    document.getElementById("backupPreviewLastModified").innerText =
      Number.isFinite(backupDate.getTime()) ? backupDate.toLocaleString() : "Not recorded";
    document.getElementById("backupPreviewRoster").innerText = importedData.roster
      .map(name => String(name))
      .join(", ") || "No conductors";
    document.getElementById("backupPreviewRosterCount").innerText = String(importedData.roster.length);
    document.getElementById("backupPreviewRotationStart").innerText =
      importedData.rotationStartDate || "Default rotation start";
    const reminderCount = getBackupEntryCount(importedData.reminders);
    const overrideCount = getBackupEntryCount(importedData.overrides);
    const blackoutCount = getBackupEntryCount(importedData.blackouts);
    const slotDetailCount = getBackupEntryCount(importedData.slotDetails);
    document.getElementById("backupPreviewDetails").innerText = [
      `${reminderCount} reminder${reminderCount === 1 ? "" : "s"}`,
      `${overrideCount} date override${overrideCount === 1 ? "" : "s"}`,
      `${blackoutCount} cancelled meeting${blackoutCount === 1 ? "" : "s"}`,
      `${slotDetailCount} time/location override${slotDetailCount === 1 ? "" : "s"}`
    ].join(" · ");
    openAccessibleModal("restoreBackupModal", "btnCancelJSONBackupRestore");
  }

  function closeJSONBackupPreview() {
    pendingJSONBackup = null;
    closeAccessibleModal("restoreBackupModal");
  }

  function confirmJSONBackupRestore() {
    if (!pendingJSONBackup) return;

    const importedData = pendingJSONBackup;
    recordUndoSnapshot("Restore JSON Backup", loadAppState());
    ensureFieldTimestamps(importedData);
    const nowTs = Date.now();
    importedData.fieldTimestamps.core = nowTs;
    Object.keys(importedData.reminders || {}).forEach(k => { importedData.fieldTimestamps.reminders[k] = nowTs; });
    Object.keys(importedData.overrides || {}).forEach(k => { importedData.fieldTimestamps.overrides[k] = nowTs; });
    Object.keys(importedData.blackouts || {}).forEach(k => { importedData.fieldTimestamps.blackouts[k] = nowTs; });
    Object.keys(importedData.slotDetails || {}).forEach(k => { importedData.fieldTimestamps.slotDetails[k] = nowTs; });
    pendingJSONBackup = null;
    closeAccessibleModal("restoreBackupModal");
    saveAppState(importedData);
    showStatus("Schedule restored successfully!");
  }

  function importJSONBackup(event) {
    const file = event.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = function(e) {
      try {
        const importedData = JSON.parse(e.target.result);
        const validationError = getScheduleStateValidationError(importedData);
        if (!validationError) {
          showJSONBackupPreview(importedData, file);
        } else {
          alert(`Invalid backup file format: ${validationError}`);
        }
      } catch (err) {
        alert("Error reading JSON backup file: " + err.message);
      }
    };
    reader.onerror = () => alert("Error reading JSON backup file.");
    reader.readAsText(file);
    event.target.value = "";
  }

  // Close modals, drawers, and dropdowns on Escape key
  window.addEventListener("keydown", (e) => {
    trapModalFocus(e);
    if (e.key === "Escape") {
      closeAllDropdowns();
      const topmostModal = getTopmostModal();
      if (topmostModal) {
        const closeActions = {
          timeLocModal: closeTimeLocModal,
          cancelModal: closeCancelModal,
          printModal: closePrintModal,
          tradeModal: closeTradeModal,
          cloudSyncModal: closeCloudSyncModal,
          contactModal: closeContactModal,
          shareModal: closeShareModal,
          restoreBackupModal: closeJSONBackupPreview
        };
        const closeAction = closeActions[topmostModal.id];
        if (closeAction) closeAction();
        else closeAccessibleModal(topmostModal.id);
      } else if (document.getElementById("addConductorDrawer").classList.contains("open")) {
        toggleAddConductorDrawer(false);
      }
    }
  });

  configureModalAccessibility();

  // Register the service worker and wait for user confirmation before activating updates.
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js')
        .then(reg => {
          swRegistration = reg;
          if (reg.waiting) showAppUpdatePrompt();
          reg.addEventListener('updatefound', () => {
            const newWorker = reg.installing;
            if (!newWorker) return;
            newWorker.addEventListener('statechange', () => {
              if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
                showAppUpdatePrompt();
              }
            });
          });
          setInterval(() => checkForServiceWorkerUpdate(), 60000);
        })
        .catch(err => {
          console.error('Service Worker failed:', err);
          showStatus(`Offline support could not start: ${err.message}`);
        });

      let refreshing = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (refreshing || !appUpdateRequested) return;
        refreshing = true;
        appUpdateRequested = false;
        window.location.reload();
      });
    });
  }

  // Re-sync across devices when tab/app becomes active or network returns
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      checkForServiceWorkerUpdate();
      syncWithGitHubGist(true, 10000);
    }
  });
  window.addEventListener('focus', () => {
    checkForServiceWorkerUpdate();
    syncWithGitHubGist(true, 10000);
  });
  window.addEventListener('pageshow', () => {
    syncWithGitHubGist(true, 5000);
  });
  window.addEventListener('online', () => {
    updateCloudSyncPill();
    const cfg = loadGistConfig();
    if (cfg.pendingOfflineSync || cfg.pendingPush) {
      pushToGitHubGist(true);
    } else {
      syncWithGitHubGist(true, 0);
    }
  });
  window.addEventListener('offline', () => {
    const cfg = loadGistConfig();
    if (cfg.token && cfg.gistId) {
      cfg.pendingOfflineSync = true;
      cfg.pendingPush = cfg.pendingPush === true;
      cfg.lastSyncError = "";
      saveGistConfig(cfg);
      const detail = document.getElementById("cloudSyncStatusDetail");
      if (detail) {
        detail.style.color = "#92400e";
        detail.innerText = "📴 Offline — edits remain saved locally and will sync when reconnected.";
      }
      showStatus("📴 Offline — using local schedule.");
    }
    updateCloudSyncPill();
  });

  // Initialize App (or Standalone Print Sheet if ?print=... is in URL)
  const urlParams = new URLSearchParams(window.location.search);
  const printParam = urlParams.get("print");
  initializeAppStorage()
    .then(() => {
      setupCrossTabSync();
      if (printParam) {
        enterStandalonePrintMode(
          printParam,
          parseInt(urlParams.get("y"), 10),
          parseInt(urlParams.get("m"), 10)
        );
      } else {
        if (window.matchMedia("(max-width: 640px)").matches) {
          document.getElementById("rosterListDetails").open = false;
          document.getElementById("homeActionsDetails").open = false;
        }
        renderUI();
        syncWithGitHubGist(true);
      }
    })
    .catch((error) => {
      console.error("Could not initialize app storage:", error);
      showStatus(`Could not load the saved schedule: ${error.message}`);
    });
