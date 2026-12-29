import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { initCrdt } from "./crdt";
import { invoke, isMobileApp, isTauri } from "./ipc";
import { buildPublicShareSnapshot } from "./publicShare";
import { PeopleUiContext } from "./people/context";
import { PeopleManager } from "./people/manager";
import { readHistory, recordHistoryFrontiers, frontiersOfStore } from "./history";
import {
  applyEdits,
  changedBetween,
  checkExpectedVersion,
  editForTool,
  frontierOf,
  parseExpectedVersion,
  previewEdits,
  validateBatch,
} from "./mcp/operations";
import { WriteError } from "./mcp/codes";
import { OutlineStore } from "./store/outlineStore";
import { buildClipboardNodes, stripMentionLinks, toOpml } from "./model/clipboard";
import { newId } from "./model/id";
import { detectImportFormat, MAX_IMPORT_BYTES, parseImport } from "./model/importers";
import {
  IpcStorage,
  createOutline,
  emptyIndex,
  openOutline,
  openStore,
  readIndex,
  readTextFile,
  writeIndex,
  writeTextFile,
} from "./persistence";
import type {
  OpenedOutline,
  OutlineIndexEntry,
  OutlineIndexFile,
  OutlineRole,
  OutlineStorage,
  SessionOptions,
  SaveStatus,
} from "./persistence";
import { outlineHash, parseRoute } from "./routing";
import {
  deleteE2eKey,
  deleteSyncToken,
  loadSettings,
  readE2eKey,
  readSyncToken,
  saveSettings,
  writeE2eKey,
  writeSyncToken,
} from "./settings";
import type { AppFont, AppSettings, Theme, ThemePalette } from "./settings";
import type { ScheduledReminder } from "./remindersScheduler";
import { markInteractive, markStartup } from "./startup";
import { GlobalSearchIndex } from "./search/globalSearch";
import type { GlobalSearchHit } from "./search/globalSearch";
import { BackgroundSync } from "./sync/background";
import { OutlineSyncEngine } from "./sync/engine";
import type { SyncStatus } from "./sync/engine";
import { IpcSyncStateStore } from "./sync/stateStorage";
import {
  changeAccountPassword,
  createDevice as createServerDevice,
  deleteAccount as deleteServerAccount,
  fetchCurrentUser,
  fetchCurrentUserWithToken,
  listDevices as listServerDevices,
  listSessions as listServerSessions,
  loginDeviceWithPassword,
  loginWithPassword,
  logoutAccount,
  logoutDevice,
  revokeDevice as revokeServerDevice,
  revokeSession as revokeServerSession,
  signupWithPassword,
  updateAccountUsername,
} from "./sync/auth";
import type { AccountSession, AuthUser, ServerDevice } from "./sync/auth";
import {
  changePassphrase,
  createEncryption,
  importRecoveryCode,
  keyFromBase64,
  keyToBase64,
  unlockEncryption as unlockEncryptionKey,
} from "./sync/crypto";
import type { SyncEncryptionMeta } from "./sync/crypto";
import { buildSyncApi } from "./sync/endpoint";
import { LiveSession } from "./sync/live";
import { normalizeSyncUrl } from "./sync/transport";
import type { PublicShareInfo, SyncApi } from "./sync/transport";
import {
  webStorage,
  acquireOutlineLock,
  clearWebStorage,
  ensureWebStorageOwner,
} from "./webStorage";
import type { OutlineLease } from "./webStorage";
import { GlobalSearch } from "./ui/GlobalSearch";
import { HistoryModal } from "./ui/HistoryModal";
import { HomePage } from "./ui/HomePage";
import { Icon } from "./ui/Icon";
import { OutlineView } from "./ui/OutlineView";
import type { OutlineRevealTarget } from "./ui/OutlineView";
import { NodeShareDialog } from "./ui/NodeShareDialog";
import { PeopleDirectory } from "./ui/PeopleDirectory";
import { PersonProfileCard } from "./ui/PersonProfileCard";
import { Settings } from "./ui/Settings";
import { ShareDialog } from "./ui/ShareDialog";
import { ShortcutHelp } from "./ui/ShortcutHelp";
import { Sidebar } from "./ui/Sidebar";
import { Toasts } from "./ui/Toasts";
import type { Toast } from "./ui/Toasts";
import { WebShell } from "./ui/WebShell";

type ExportFormat = "markdown" | "opml" | "json";
type WebAuthState = "checking" | "anonymous" | "authenticated";

interface LocalRemoveOptions {
  commitActive?: boolean;
  hidden?: string[];
  addOutlines?: OutlineIndexFile["outlines"];
  metadata?: Array<Pick<OutlineIndexEntry, "id" | "role" | "ownerId" | "ownerName">>;
}

interface ShareDialogState {
  outlineId: string;
  role: OutlineRole;
  api: SyncApi;
  encryptionEnabled: boolean;
}

interface NodeShareDialogState {
  outlineId: string;
  nodeId: string;
  nodeTitle: string;
  api: SyncApi;
  store: OutlineStore;
  shareBaseUrl: string;
}

function systemTheme(): Theme {
  return typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

function activateSessionState(
  opened: OpenedOutline,
  idx: OutlineIndexFile,
  refs: {
    sessionRef: { current: OpenedOutline["session"] | null };
    indexRef: { current: OutlineIndexFile | null };
  },
  setters: {
    setIndex: (i: OutlineIndexFile) => void;
    setSession: (s: OpenedOutline["session"]) => void;
    setTitle: (t: string) => void;
  },
): void {
  refs.sessionRef.current = opened.session;
  refs.indexRef.current = idx;
  setters.setIndex(idx);
  setters.setSession(opened.session);
  setters.setTitle(opened.store.title());
}

export default function App() {
  const [index, setIndex] = useState<OutlineIndexFile | null>(null);
  const [session, setSession] = useState<OpenedOutline["session"] | null>(null);
  const [status, setStatus] = useState<SaveStatus>("saved");
  const [storageError, setStorageError] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [theme, setTheme] = useState<Theme>(() => systemTheme());
  const [palette, setPalette] = useState<ThemePalette>("red");
  const [font, setFont] = useState<AppFont>("serif");
  const [tokenPresent, setTokenPresent] = useState(false);
  const [webAuth, setWebAuth] = useState<WebAuthState>(() =>
    isTauri ? "authenticated" : "checking",
  );
  const [webUser, setWebUser] = useState<AuthUser | null>(null);
  const [webDevices, setWebDevices] = useState<ServerDevice[]>([]);
  const [webSessions, setWebSessions] = useState<AccountSession[]>([]);
  const [encryptionEnabled, setEncryptionEnabled] = useState(false);
  const [encryptionUnlocked, setEncryptionUnlocked] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [shareDialog, setShareDialog] = useState<ShareDialogState | null>(null);
  const [nodeShareDialog, setNodeShareDialog] = useState<NodeShareDialogState | null>(null);
  const [publicShareVersion, setPublicShareVersion] = useState(0);
  const [peopleManager, setPeopleManager] = useState<PeopleManager | null>(null);
  const [peopleOpen, setPeopleOpen] = useState<{ personId?: string; newName?: string } | null>(null);
  const [mentionProfile, setMentionProfile] = useState<{ personId: string; fallbackName: string } | null>(null);
  const [desktopMoreOpen, setDesktopMoreOpen] = useState(false);
  const peopleUiValue = useMemo(
    () => ({
      manager: peopleManager,
      onOpenMention: (personId: string, fallbackName: string) =>
        setMentionProfile({ personId, fallbackName }),
      onOpenPeopleDirectory: (personId?: string, newName?: string) =>
        setPeopleOpen({ personId, newName }),
    }),
    [peopleManager],
  );
  const [liveSession, setLiveSession] = useState<LiveSession | null>(null);
  const [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null);
  const [allSearchOpen, setAllSearchOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [pendingReveal, setPendingReveal] = useState<OutlineRevealTarget | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastSeqRef = useRef(0);
  const toastTimersRef = useRef(new Map<number, number>());
  const lastSyncErrorRef = useRef<string | undefined>(undefined);

  const dismissToast = useCallback((id: number) => {
    const timer = toastTimersRef.current.get(id);
    if (timer !== undefined) clearTimeout(timer);
    toastTimersRef.current.delete(id);
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback((message: string) => {
    const id = ++toastSeqRef.current;
    setToasts((prev) => {
      if (prev.some((t) => t.message === message)) return prev;
      return [...prev.slice(-3), { id, message }];
    });
    const timer = window.setTimeout(() => {
      toastTimersRef.current.delete(id);
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 6000);
    toastTimersRef.current.set(id, timer);
  }, []);

  const reportStorageError = useCallback(
    (e: unknown) => {
      const message = e instanceof Error ? e.message : String(e);
      setStorageError(message);
      pushToast(`Save failed: ${message}`);
    },
    [pushToast],
  );

  const storageRef = useRef<OutlineStorage>(isTauri ? new IpcStorage() : webStorage);
  const globalSearchRef = useRef<GlobalSearchIndex | null>(null);
  const getGlobalSearch = useCallback(() => {
    if (!globalSearchRef.current) {
      globalSearchRef.current = new GlobalSearchIndex(
        storageRef.current,
        () => indexRef.current?.outlines ?? [],
      );
    }
    return globalSearchRef.current;
  }, []);
  const sessionRef = useRef<OpenedOutline["session"] | null>(null);
  const indexRef = useRef<OutlineIndexFile | null>(null);
  const commitRef = useRef<(() => void) | null>(null);
  const focusRef = useRef<(() => void) | null>(null);
  const openTokenRef = useRef(0);
  const switchQueueRef = useRef<Promise<void>>(Promise.resolve());
  const indexTimerRef = useRef<number | null>(null);
  const indexWriteRef = useRef<Promise<void> | null>(null);
  const titleUnsubRef = useRef<(() => void) | null>(null);
  const readyMarkedRef = useRef(false);
  const settingsRef = useRef<AppSettings | null>(null);
  const tokenRef = useRef<string | null>(null);
  const webUserRef = useRef<AuthUser | null>(null);
  const webLockRef = useRef<{ id: string; lease: OutlineLease } | null>(null);
  const syncKeyRef = useRef<Uint8Array | null>(null);
  const engineRef = useRef<OutlineSyncEngine | null>(null);
  const peopleManagerRef = useRef<PeopleManager | null>(null);
  const peopleLifecycleRef = useRef<Promise<void>>(Promise.resolve());
  const desktopMoreRef = useRef<HTMLDivElement | null>(null);
  const liveRef = useRef<LiveSession | null>(null);
  const backgroundSyncRef = useRef<BackgroundSync | null>(null);
  const openingIdRef = useRef<string | null>(null);
  const syncGenerationRef = useRef(0);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const importModeRef = useRef<"new" | "append">("new");
  const bridgeCheckpointedRef = useRef(new Set<string>());
  const mcpIdempotencyRef = useRef(new Map<string, Record<string, unknown>>());
  const mcpStorageRef = useRef<import("./mcp/appStorage").AppMcpStorage | null>(null);
  const onlineMcpHostRef = useRef<import("./mcp/onlineHost").OnlineMcpHost | null>(null);
  const [mcpOnlineStatus, setMcpOnlineStatus] = useState<import("./mcp/onlineHost").OnlineMcpStatusInfo>({
    status: "offline",
    connected: false,
  });
  const removeOutlinesLocallyRef = useRef<(ids: string[], opts?: LocalRemoveOptions) => Promise<void>>(
    async () => {},
  );
  const handleRemoteDeleteRef = useRef<(ids: string[]) => void>(() => {});
  const backHandlerRef = useRef<() => boolean>(() => false);
  backHandlerRef.current = () => {
    if (settingsOpen) {
      setSettingsOpen(false);
      return true;
    }
    if (helpOpen) {
      setHelpOpen(false);
      return true;
    }
    if (allSearchOpen) {
      setAllSearchOpen(false);
      return true;
    }
    if (historyOpen) {
      setHistoryOpen(false);
      return true;
    }
    if (nodeShareDialog) {
      setNodeShareDialog(null);
      return true;
    }
    if (mentionProfile) {
      setMentionProfile(null);
      return true;
    }
    if (peopleOpen) {
      setPeopleOpen(null);
      return true;
    }
    if (desktopMoreOpen) {
      setDesktopMoreOpen(false);
      return true;
    }
    if (shareDialog) {
      setShareDialog(null);
      return true;
    }
    return false;
  };

  const hasSyncAuth = useCallback(
    () => (isTauri ? tokenRef.current !== null && tokenRef.current.length > 0 : webUserRef.current !== null),
    [],
  );

  const baseSyncUrl = useCallback(() => {
    const configured = settingsRef.current?.syncUrl.trim() ?? "";
    if (configured) return normalizeSyncUrl(configured);
    if (!isTauri && typeof window !== "undefined") return normalizeSyncUrl(window.location.origin);
    return "";
  }, []);

  const releaseWebLock = useCallback((id?: string) => {
    const held = webLockRef.current;
    if (!held) return;
    if (id && held.id !== id) return;
    held.lease.release();
    webLockRef.current = null;
  }, []);

  const acquireWebLock = useCallback(async (id: string): Promise<void> => {
    if (isTauri) return;
    releaseWebLock();
    const lease = await acquireOutlineLock(id);
    if (!lease) throw new Error("this outline is open in another tab");
    webLockRef.current = { id, lease };
  }, [releaseWebLock]);

  const sessionOptions = useRef<SessionOptions>({
    onStatus: (s) => {
      setStatus(s);
      if (s === "saved") setStorageError(null);
    },
    onError: reportStorageError,
  }).current;

  useEffect(() => {
    const timers = toastTimersRef.current;
    return () => {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }, []);

  const syncError = syncStatus?.error;
  const lastSyncToastRef = useRef(0);
  useEffect(() => {
    if (!syncError) {
      lastSyncErrorRef.current = undefined;
      return;
    }
    if (syncError === lastSyncErrorRef.current) return;
    lastSyncErrorRef.current = syncError;
    const now = Date.now();
    // Rapid retry failures should not stack identical sync toasts while the user works.
    if (now - lastSyncToastRef.current < 5000) return;
    lastSyncToastRef.current = now;
    pushToast(`Sync: ${syncError}`);
  }, [pushToast, syncError]);

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.shiftKey && e.key.toLowerCase() === "f") {
        if (settingsOpen || helpOpen) return;
        e.preventDefault();
        setAllSearchOpen(true);
      } else if (e.key === "F1") {
        if (settingsOpen) return;
        e.preventDefault();
        setHelpOpen(true);
      } else if (e.key === "Escape" && helpOpen) {
        setHelpOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [helpOpen, settingsOpen]);

  useEffect(() => {
    markStartup("react_mounted");
    markInteractive();
  }, []);

  const stopSync = useCallback(() => {
    syncGenerationRef.current += 1;
    engineRef.current?.dispose();
    engineRef.current = null;
    liveRef.current?.stop();
    liveRef.current = null;
    setLiveSession(null);
  }, []);

  const writeIndexNow = useCallback(
    (next: OutlineIndexFile) => {
      clearTimeout(indexTimerRef.current ?? undefined);
      indexTimerRef.current = null;
      const write = () => writeIndex(storageRef.current, next).catch(reportStorageError);
      const result = indexWriteRef.current === null ? write() : indexWriteRef.current.then(write);
      let tracked: Promise<void>;
      tracked = result.finally(() => {
        if (indexWriteRef.current === tracked) indexWriteRef.current = null;
      });
      indexWriteRef.current = tracked;
      return tracked;
    },
    [reportStorageError],
  );

  const writeIndexSoon = useCallback(
    (next: OutlineIndexFile) => {
      indexRef.current = next;
      setIndex(next);
      clearTimeout(indexTimerRef.current ?? undefined);
      indexTimerRef.current = window.setTimeout(() => {
        indexTimerRef.current = null;
        void writeIndexNow(next);
      }, 250);
    },
    [writeIndexNow],
  );

  useEffect(() => {
    const manager = new BackgroundSync({
      storage: storageRef.current,
      api: () => {
        const currentSettings = settingsRef.current;
        if (!currentSettings?.syncUrl || !hasSyncAuth()) return null;
        return buildSyncApi(currentSettings, tokenRef.current ?? "", syncKeyRef.current);
      },
      outlines: () => indexRef.current?.outlines ?? [],
      openOutlineId: () => sessionRef.current?.id ?? null,
      deviceId: () => settingsRef.current?.deviceId ?? "device",
      isPaused: () => openingIdRef.current !== null,
      intervalMs: 10_000,
      onTitle: (id, nextTitle) => {
        const cur = indexRef.current;
        if (!cur) return;
        const entry = cur.outlines.find((o) => o.id === id);
        if (!entry || entry.title === nextTitle) return;
        writeIndexSoon({
          ...cur,
          outlines: cur.outlines.map((o) =>
            o.id === id ? { ...o, title: nextTitle, updatedAt: Date.now() } : o,
          ),
        });
        getGlobalSearch().invalidate(id);
      },
      onError: (_id, error) => {
        if (error.message.toLowerCase().includes("locked")) return;
        pushToast(`Sync: ${error.message}`);
      },
      onSynced: (id) => {
        getGlobalSearch().invalidate(id);
        void peopleManagerRef.current?.processQueue();
      },
      onRemoteDelete: (id) => handleRemoteDeleteRef.current([id]),
    });
    backgroundSyncRef.current = manager;
    manager.start();
    return () => {
      manager.dispose();
      backgroundSyncRef.current = null;
    };
  }, [getGlobalSearch, hasSyncAuth, pushToast, writeIndexSoon]);

  const flushIndexNow = useCallback(() => {
    if (indexTimerRef.current === null || !indexRef.current) return Promise.resolve();
    return writeIndexNow(indexRef.current);
  }, [writeIndexNow]);

  const flushLocal = useCallback(() => {
    commitRef.current?.();
    void flushIndexNow();
    void sessionRef.current?.flush();
    void engineRef.current?.pushNow();
    void peopleManagerRef.current?.flushLocal();
  }, [flushIndexNow]);

  const peopleSyncAuth = isTauri ? tokenPresent : webAuth === "authenticated" && webUser !== null;
  const peopleScope = !isTauri
    ? webUser
      ? `web:${window.location.origin}:${webUser.id}`
      : ""
    : settings
      ? tokenPresent
        ? `desktop:${settings.syncUrl}:${settings.syncUserId ?? settings.syncUsername ?? "device"}`
        : "local"
      : "";

  useEffect(() => {
    if (!peopleScope || !settings) return;
    let cancelled = false;
    let owned: PeopleManager | null = null;
    const previousLifecycle = peopleLifecycleRef.current;
    const run = async (): Promise<void> => {
      await previousLifecycle;
      if (cancelled) return;
      if (!isTauri) {
        const user = webUserRef.current;
        if (user) await ensureWebStorageOwner(user.id);
      }
      if (cancelled) return;
      const currentSettings = settingsRef.current ?? settings;
      let api: SyncApi | null = null;
      let syncUnavailable: string | undefined;
      if (currentSettings.syncUrl && peopleSyncAuth) {
        if (currentSettings.encryption && !syncKeyRef.current) {
          syncUnavailable = "Sync locked — unlock encryption in Settings to sync people";
        } else {
          try {
            api = buildSyncApi(currentSettings, tokenRef.current ?? "", syncKeyRef.current);
          } catch (error) {
            syncUnavailable = error instanceof Error ? error.message : String(error);
          }
        }
      }
      try {
        const manager = await PeopleManager.open({
          storage: storageRef.current,
          scope: peopleScope,
          deviceId: currentSettings.deviceId,
          api,
          syncUnavailable,
          getOutlines: () => indexRef.current?.outlines ?? [],
          getActiveContext: () => {
            const current = sessionRef.current;
            if (!current) return null;
            return {
              id: current.id,
              store: current.store,
              commit: () => commitRef.current?.(),
              flush: () => current.flush(),
            };
          },
          getBackgroundSync: () => backgroundSyncRef.current,
          canProcessQueue: () => indexRef.current !== null,
          onOutlineUpdated: (outlineId) => {
            getGlobalSearch().invalidate(outlineId);
          },
          onError: (message) => pushToast(message),
        });
        if (cancelled) {
          await manager.dispose();
          return;
        }
        owned = manager;
        peopleManagerRef.current = manager;
        setPeopleManager(manager);
        void manager.processQueue();
      } catch (error) {
        if (!cancelled) {
          pushToast(`People directory failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    };
    peopleLifecycleRef.current = previousLifecycle.then(run).catch(() => {});
    return () => {
      cancelled = true;
      if (owned) {
        const toDispose = owned;
        owned = null;
        if (peopleManagerRef.current === toDispose) {
          peopleManagerRef.current = null;
          setPeopleManager((current) => (current === toDispose ? null : current));
        }
        peopleLifecycleRef.current = peopleLifecycleRef.current
          .then(() => toDispose.dispose())
          .catch(() => {});
      }
    };
  }, [
    peopleScope,
    peopleSyncAuth,
    settings?.syncUrl,
    settings?.deviceId,
    settings?.syncUserId,
    settings?.syncUsername,
    Boolean(settings?.encryption),
    encryptionUnlocked,
    webUser,
    webAuth,
    tokenPresent,
  ]);

  useEffect(() => {
    if (!peopleManager || !index) return;
    if (peopleManager.queueItems().length > 0) void peopleManager.processQueue();
  }, [index, peopleManager]);

  useEffect(() => {
    if (!isTauri || !tokenPresent || !settings?.syncUrl || settings.syncUserId) return;
    const token = tokenRef.current;
    if (!token) return;
    let cancelled = false;
    void fetchCurrentUserWithToken(settings.syncUrl, token)
      .then(async (user) => {
        if (cancelled || !user) return;
        const current = settingsRef.current;
        if (!current || current.syncUserId === user.id) return;
        const next: AppSettings = {
          ...current,
          syncUserId: user.id,
          syncUsername: user.username,
        };
        settingsRef.current = next;
        setSettings(next);
        await saveSettings(next).catch(() => {});
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isTauri, settings?.syncUrl, settings?.syncUserId, tokenPresent]);

  useEffect(() => {
    if (!desktopMoreOpen) return;
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!desktopMoreRef.current?.contains(target)) setDesktopMoreOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDesktopMoreOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKey);
    };
  }, [desktopMoreOpen]);

  const reportMergeConflict = useCallback(async () => {
    const cur = sessionRef.current;
    if (!cur) return;
    await cur.captureCheckpoint("Before merging remote changes");
    pushToast(
      "Merged concurrent changes from another device — a recovery checkpoint was saved in History",
    );
  }, [pushToast]);

  const refreshSync = useCallback(async () => {
    stopSync();
    setSyncStatus(null);
    const generation = syncGenerationRef.current;
    const current = sessionRef.current;
    const currentSettings = settingsRef.current;
    if (!current || !currentSettings?.syncUrl || !hasSyncAuth()) {
      setSyncStatus(null);
      void backgroundSyncRef.current?.syncAllNow();
      return;
    }
    let api;
    try {
      api = buildSyncApi(currentSettings, tokenRef.current ?? "", syncKeyRef.current);
    } catch (e) {
      setSyncStatus({
        phase: "offline",
        pending: 0,
        error: e instanceof Error ? e.message : String(e),
      });
      return;
    }
    const entry = indexRef.current?.outlines.find((item) => item.id === current.id);
    const role: OutlineRole = entry?.role ?? "owner";
    const engine = new OutlineSyncEngine({
      outlineId: current.id,
      deviceId: currentSettings.deviceId,
      store: current.store,
      api,
      stateStore: new IpcSyncStateStore(current.id),
      pushDebounceMs: 250,
      waitTimeoutMs: 12_000,
      onConflictMerge: reportMergeConflict,
      onRemoteDelete: () => handleRemoteDeleteRef.current([current.id]),
      readOnly: role === "viewer",
      remoteRequired: role !== "owner",
      onStatus: (next) => {
        if (generation === syncGenerationRef.current) setSyncStatus(next);
      },
    });
    engineRef.current = engine;
    try {
      await engine.start();
    } catch (e) {
      if (generation === syncGenerationRef.current) {
        engineRef.current = null;
        engine.dispose();
        setSyncStatus({
          phase: "offline",
          pending: 0,
          error: e instanceof Error ? e.message : String(e),
        });
      }
      return;
    }
    if (generation !== syncGenerationRef.current) {
      engine.dispose();
      return;
    }
    const live = new LiveSession({
      baseUrl: currentSettings.syncUrl,
      outlineId: current.id,
      api,
      onUpdate: () => {
        void engine.pull();
      },
      onDeleted: () => handleRemoteDeleteRef.current([current.id]),
      onRevoked: () => handleRemoteDeleteRef.current([current.id]),
      allowNotFound: role === "owner",
      onRole: (nextRole) => {
        const idx = indexRef.current;
        if (!idx) return;
        const target = idx.outlines.find((item) => item.id === current.id);
        if (!target || target.role === nextRole) return;
        writeIndexSoon({
          ...idx,
          outlines: idx.outlines.map((item) =>
            item.id === current.id ? { ...item, role: nextRole } : item,
          ),
        });
      },
    });
    liveRef.current = live;
    setLiveSession(live);
    live.start();
    void engine.syncNow();
    void backgroundSyncRef.current?.syncAllNow();
  }, [hasSyncAuth, reportMergeConflict, stopSync, writeIndexSoon]);

  const activeEntry = session ? index?.outlines.find((o) => o.id === session.id) : undefined;
  const activeRole: OutlineRole = activeEntry?.role ?? "owner";
  const activeReadOnly = activeRole === "viewer";
  const roleSessionRef = useRef<{ id: string | null; role: OutlineRole }>({
    id: null,
    role: "owner",
  });
  useEffect(() => {
    const id = session?.id ?? null;
    if (roleSessionRef.current.id !== id) {
      roleSessionRef.current = { id, role: activeRole };
      return;
    }
    if (roleSessionRef.current.role === activeRole) return;
    roleSessionRef.current = { id, role: activeRole };
    if (id) void refreshSync();
  }, [activeRole, refreshSync, session?.id]);

  const discoverOutlines = useCallback(async () => {
    const currentSettings = settingsRef.current;
    if (!currentSettings?.syncUrl || !hasSyncAuth()) return;
    try {
      const api = buildSyncApi(currentSettings, tokenRef.current ?? "", syncKeyRef.current);
      const idx = indexRef.current;
      if (!idx) return;
      // hiddenRemoteIds is the pending-remote-delete queue for local deletes.
      const hidden = new Set(idx.hiddenRemoteIds ?? []);
      for (const id of [...hidden]) {
        try {
          await api.deleteOutline(id);
          hidden.delete(id);
        } catch {
          // Offline or transient failure: keep queued and retry on the next discovery.
        }
      }
      const remote = await api.listOutlines();
      const latest = indexRef.current;
      if (!latest) return;
      const remoteById = new Map(remote.map((o) => [o.id, o]));
      const activeRemote = remote.filter((o) => o.deletedAt === null);
      const deletedIds = new Set(remote.filter((o) => o.deletedAt !== null).map((o) => o.id));
      const known = new Set(latest.outlines.map((o) => o.id));
      const removeIds = new Set<string>();
      for (const outline of latest.outlines) {
        if (deletedIds.has(outline.id)) removeIds.add(outline.id);
        else if (outline.role && outline.role !== "owner" && !remoteById.has(outline.id)) {
          removeIds.add(outline.id);
        }
      }
      const toRemove = [...removeIds];
      const currentHidden = latest.hiddenRemoteIds ?? [];
      const succeeded = idx.hiddenRemoteIds?.filter((id) => !hidden.has(id)) ?? [];
      const remainingHidden = currentHidden.filter(
        (id) => !succeeded.includes(id) && !deletedIds.has(id),
      );
      const addedOutlines = activeRemote
        .filter((o) => !known.has(o.id) && !remainingHidden.includes(o.id))
        .map((o) => ({
          id: o.id,
          title: "Synced outline",
          updatedAt: o.updatedAt || Date.now(),
          role: o.role,
          ownerId: o.ownerId,
          ownerName: o.ownerName,
        }));
      const metadata: LocalRemoveOptions["metadata"] = [];
      for (const outline of latest.outlines) {
        if (removeIds.has(outline.id)) continue;
        const remoteOutline = remoteById.get(outline.id);
        if (!remoteOutline || remoteOutline.deletedAt !== null) continue;
        if (
          outline.role !== remoteOutline.role ||
          outline.ownerId !== remoteOutline.ownerId ||
          outline.ownerName !== remoteOutline.ownerName
        ) {
          metadata.push({
            id: outline.id,
            role: remoteOutline.role,
            ownerId: remoteOutline.ownerId,
            ownerName: remoteOutline.ownerName,
          });
        }
      }
      const hiddenChanged = remainingHidden.length !== currentHidden.length;
      if (
        toRemove.length === 0 &&
        addedOutlines.length === 0 &&
        !hiddenChanged &&
        metadata.length === 0
      ) {
        return;
      }
      await removeOutlinesLocallyRef.current(toRemove, {
        commitActive: false,
        hidden: remainingHidden,
        addOutlines: addedOutlines,
        metadata,
      });
      if (addedOutlines.length > 0) void backgroundSyncRef.current?.syncAllNow();
    } catch (e) {
      pushToast(`Sync: ${e instanceof Error ? e.message : String(e)}`);
    }
  }, [hasSyncAuth, pushToast]);

  useEffect(() => {
    if (!isTauri && webAuth !== "authenticated") return;
    const timer = window.setInterval(() => {
      void discoverOutlines();
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [discoverOutlines, webAuth]);

  const activateEncryptionKey = useCallback(
    async (key: Uint8Array) => {
      await writeE2eKey(keyToBase64(key));
      syncKeyRef.current = key;
      setEncryptionUnlocked(true);
      await refreshSync();
      if (settingsRef.current?.syncUrl && hasSyncAuth()) {
        await discoverOutlines();
        void backgroundSyncRef.current?.syncAllNow();
      }
    },
    [discoverOutlines, hasSyncAuth, refreshSync],
  );

  const persistEncryption = useCallback(
    async (meta: SyncEncryptionMeta, key: Uint8Array) => {
      const current = settingsRef.current;
      if (!current) throw new Error("settings are not ready yet");
      const next: AppSettings = { ...current, encryption: meta };
      await saveSettings(next);
      settingsRef.current = next;
      setSettings(next);
      setEncryptionEnabled(true);
      await activateEncryptionKey(key);
    },
    [activateEncryptionKey],
  );

  const setupEncryption = useCallback(
    async (passphrase: string): Promise<string> => {
      const created = createEncryption(passphrase);
      await persistEncryption(created.meta, created.key);
      return created.recoveryCode;
    },
    [persistEncryption],
  );

  const useRecoveryKey = useCallback(
    async (recoveryCode: string, passphrase: string): Promise<void> => {
      const imported = importRecoveryCode(recoveryCode, passphrase);
      await persistEncryption(imported.meta, imported.key);
    },
    [persistEncryption],
  );

  const unlockEncryptionWithPassphrase = useCallback(
    async (passphrase: string): Promise<void> => {
      const current = settingsRef.current;
      if (!current?.encryption) throw new Error("encryption is not enabled");
      const key = unlockEncryptionKey(current.encryption, passphrase);
      await activateEncryptionKey(key);
    },
    [activateEncryptionKey],
  );

  const changeEncryptionPassphrase = useCallback(
    async (oldPassphrase: string, newPassphrase: string): Promise<void> => {
      const current = settingsRef.current;
      if (!current?.encryption) throw new Error("encryption is not enabled");
      const changed = changePassphrase(current.encryption, oldPassphrase, newPassphrase);
      const next: AppSettings = { ...current, encryption: changed.meta };
      await saveSettings(next);
      settingsRef.current = next;
      setSettings(next);
      await writeE2eKey(keyToBase64(changed.key));
      syncKeyRef.current = changed.key;
      setEncryptionUnlocked(true);
    },
    [],
  );

  const lockEncryption = useCallback(async (): Promise<void> => {
    await deleteE2eKey();
    syncKeyRef.current = null;
    setEncryptionUnlocked(false);
    stopSync();
    await refreshSync();
  }, [refreshSync, stopSync]);

  const activate = useCallback(
    (opened: OpenedOutline, idx: OutlineIndexFile) => {
      setShareDialog(null);
      setNodeShareDialog(null);
      titleUnsubRef.current?.();
      activateSessionState(opened, idx, { sessionRef, indexRef }, { setIndex, setSession, setTitle });
      const currentId = opened.session.id;
      getGlobalSearch().attachLive(currentId, opened.store);
      void opened.session.captureCheckpoint("Opened");
      titleUnsubRef.current = opened.store.subscribe(() => {
        const t = opened.store.title();
        setTitle((prev) => (prev === t ? prev : t));
        const cur = indexRef.current;
        if (!cur) return;
        const entry = cur.outlines.find((o) => o.id === currentId);
        if (entry && entry.title !== t) {
          writeIndexSoon({
            ...cur,
            outlines: cur.outlines.map((o) =>
              o.id === currentId ? { ...o, title: t, updatedAt: Date.now() } : o,
            ),
          });
        }
      });
      if (!readyMarkedRef.current) {
        readyMarkedRef.current = true;
        requestAnimationFrame(() => requestAnimationFrame(() => markStartup("outline_ready")));
      }
      void refreshSync();
    },
    [getGlobalSearch, pushToast, refreshSync, writeIndexSoon],
  );

  const closeCurrent = useCallback(async () => {
    stopSync();
    const prev = sessionRef.current;
    sessionRef.current = null;
    titleUnsubRef.current?.();
    titleUnsubRef.current = null;
    getGlobalSearch().detachLive();
    if (prev) {
      await prev.flush();
      prev.dispose();
      prev.store.close();
      if (!isTauri) releaseWebLock(prev.id);
    }
  }, [getGlobalSearch, releaseWebLock, stopSync]);

  const removeOutlinesLocally = useCallback(
    async (ids: string[], opts: LocalRemoveOptions = {}) => {
      const idx = indexRef.current;
      if (!idx) return;
      const removeSet = new Set(ids);
      setShareDialog((dialog) =>
        dialog && removeSet.has(dialog.outlineId) ? null : dialog,
      );
      setNodeShareDialog((dialog) =>
        dialog && removeSet.has(dialog.outlineId) ? null : dialog,
      );
      const storage = storageRef.current;
      const active = sessionRef.current;
      const activeDeleted = active !== null && removeSet.has(active.id);
      try {
        if (activeDeleted) {
          if (opts.commitActive) commitRef.current?.();
          setSession(null);
          await closeCurrent();
        }
        for (const id of ids) {
          await storage.remove(id).catch(reportStorageError);
          getGlobalSearch().invalidate(id);
        }
        const latest = indexRef.current ?? idx;
        const outlines = latest.outlines.filter((o) => !removeSet.has(o.id));
        for (const entry of opts.addOutlines ?? []) {
          if (!outlines.some((o) => o.id === entry.id)) outlines.push(entry);
        }
        for (const meta of opts.metadata ?? []) {
          const i = outlines.findIndex((o) => o.id === meta.id);
          if (i >= 0) outlines[i] = { ...outlines[i]!, ...meta };
        }
        const hidden = opts.hidden
          ? [...new Set(opts.hidden)]
          : (latest.hiddenRemoteIds ?? []).filter((id) => !removeSet.has(id));
        let next: OutlineIndexFile = {
          ...latest,
          outlines,
          lastOpenedId:
            latest.lastOpenedId && outlines.some((o) => o.id === latest.lastOpenedId)
              ? latest.lastOpenedId
              : null,
        };
        if (hidden.length > 0) next.hiddenRemoteIds = hidden;
        else delete next.hiddenRemoteIds;
        if (next.outlines.length === 0) {
          const nid = newId();
          const ntitle = "My outline";
          await acquireWebLock(nid);
          const created = await createOutline(nid, ntitle, storage, sessionOptions);
          next = {
            ...next,
            outlines: [{ id: nid, title: ntitle, updatedAt: Date.now(), role: "owner" }],
            lastOpenedId: nid,
          };
          writeIndexSoon(next);
          activate(created, next);
          return;
        }
        // Only replace an open outline that was actually removed; background discovery
        // adding remote outlines must not race an in-flight outline switch.
        if (activeDeleted) {
          const target = next.lastOpenedId ?? next.outlines[0]!.id;
          next = { ...next, lastOpenedId: target };
          writeIndexSoon(next);
          await acquireWebLock(target);
          const opened = await openOutline(target, storage, sessionOptions);
          activate(opened, next);
        } else {
          writeIndexSoon(next);
        }
      } catch (e) {
        reportStorageError(e);
      }
    },
    [
      acquireWebLock,
      activate,
      closeCurrent,
      getGlobalSearch,
      reportStorageError,
      sessionOptions,
      writeIndexSoon,
    ],
  );

  useEffect(() => {
    removeOutlinesLocallyRef.current = removeOutlinesLocally;
    handleRemoteDeleteRef.current = (ids) => {
      if (ids.length > 0) void removeOutlinesLocally(ids, { commitActive: false });
    };
  }, [removeOutlinesLocally]);

  useEffect(() => {
    if (isTauri) return;
    let cancelled = false;
    (async () => {
      let user: AuthUser | null = null;
      try {
        user = await fetchCurrentUser(window.location.origin);
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 250));
        if (cancelled) return;
        try {
          user = await fetchCurrentUser(window.location.origin);
        } catch {
          user = null;
        }
      }
      if (cancelled) return;
      webUserRef.current = user;
      setWebUser(user);
      setWebAuth(user ? "authenticated" : "anonymous");
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const dropWebSession = useCallback(
    async (clearLocal = false) => {
      webUserRef.current = null;
      setWebUser(null);
      setWebDevices([]);
      setWebSessions([]);
      stopSync();
      setSyncStatus(null);
      syncKeyRef.current = null;
      setEncryptionUnlocked(false);
      await closeCurrent();
      if (clearLocal) {
        await peopleManagerRef.current?.flushLocal().catch(() => {});
        await clearWebStorage().catch(() => {});
        settingsRef.current = null;
        setSettings(null);
        setEncryptionEnabled(false);
      }
      indexRef.current = null;
      setIndex(null);
      setSession(null);
      setTitle("");
      setStorageError(null);
      setSettingsOpen(false);
      setHelpOpen(false);
      setShareDialog(null);
      setNodeShareDialog(null);
      setAllSearchOpen(false);
      setHistoryOpen(false);
      setPendingReveal(null);
      setWebAuth("anonymous");
    },
    [closeCurrent, stopSync],
  );

  useEffect(() => {
    if (!isTauri && webAuth !== "authenticated") return;
    let cancelled = false;
    (async () => {
      const storage = storageRef.current;
      try {
        if (!isTauri) {
          const user = webUserRef.current;
          if (!user) {
            setWebAuth("anonymous");
            return;
          }
          await ensureWebStorageOwner(user.id);
          if (cancelled) return;
        }
        await initCrdt();
        if (!isTauri && typeof navigator !== "undefined" && navigator.storage?.persist) {
          void navigator.storage.persist().catch(() => {});
        }
        let loadedSettings = await loadSettings();
        if (!isTauri && !loadedSettings.syncUrl && typeof window !== "undefined") {
          loadedSettings = { ...loadedSettings, syncUrl: window.location.origin };
          await saveSettings(loadedSettings);
        }
        let token: string | null = null;
        if (isTauri) {
          try {
            token = await readSyncToken();
          } catch (e) {
            pushToast(
              `Secret storage unavailable: ${e instanceof Error ? e.message : String(e)}`,
            );
          }
        }
        const currentWebUser = webUserRef.current;
        let syncKey: Uint8Array | null = null;
        if (loadedSettings.encryption) {
          try {
            const rawKey = await readE2eKey();
            if (rawKey) {
              try {
                syncKey = keyFromBase64(rawKey);
              } catch {
                syncKey = null;
              }
            }
          } catch {
            syncKey = null;
          }
        }
        syncKeyRef.current = syncKey;
        settingsRef.current = loadedSettings;
        tokenRef.current = token;
        setWebDevices([]);
        setSettings(loadedSettings);
        setTheme(loadedSettings.theme ?? systemTheme());
        setPalette(loadedSettings.palette ?? "red");
        setFont(loadedSettings.font ?? "serif");
        setTokenPresent(token !== null && token.length > 0);
        setEncryptionEnabled(Boolean(loadedSettings.encryption));
        setEncryptionUnlocked(syncKey !== null);
        if (!isTauri && currentWebUser && loadedSettings.syncUrl) {
          void listServerDevices(loadedSettings.syncUrl)
            .then((devices) => {
              if (!cancelled) setWebDevices(devices);
            })
            .catch(() => {});
        }

        if (cancelled) return;
        let idx = await readIndex(storage);
        if (idx.outlines.length === 0) {
          const id = newId();
          const outlineTitle = "My outline";
          await acquireWebLock(id);
          if (cancelled) {
            releaseWebLock(id);
            return;
          }
          const created = await createOutline(id, outlineTitle, storage, sessionOptions);
          idx = {
            version: 1,
            outlines: [{ id, title: outlineTitle, updatedAt: Date.now(), role: "owner" }],
            lastOpenedId: id,
          };
          await writeIndex(storage, idx);
          if (cancelled) {
            created.session.dispose();
            created.store.close();
            return;
          }
          activate(created, idx);
        } else {
          const route = parseRoute(window.location.hash);
          const routedId =
            route && idx.outlines.some((o) => o.id === route.outlineId) ? route.outlineId : null;
          const targetId =
            routedId ??
            (idx.lastOpenedId && idx.outlines.some((o) => o.id === idx.lastOpenedId)
              ? idx.lastOpenedId
              : idx.outlines[0]!.id);
          await acquireWebLock(targetId);
          if (cancelled) {
            releaseWebLock(targetId);
            return;
          }
          const opened = await openOutline(targetId, storage, sessionOptions);
          if (cancelled) {
            opened.session.dispose();
            opened.store.close();
            return;
          }
          activate(opened, { ...idx, lastOpenedId: targetId });
        }
        if (loadedSettings.syncUrl && hasSyncAuth()) void discoverOutlines();
      } catch (e) {
        if (!cancelled) {
          const message = e instanceof Error ? e.message : String(e);
          if (message.includes("open in another tab")) {
            setStorageError(message);
            pushToast(message);
          } else {
            reportStorageError(e);
          }
          setIndex(emptyIndex());
        }
      }
    })();
    return () => {
      cancelled = true;
      releaseWebLock();
      void closeCurrent();
    };
  }, [acquireWebLock, activate, closeCurrent, discoverOutlines, hasSyncAuth, pushToast, releaseWebLock, reportStorageError, sessionOptions, webAuth]);

  useEffect(() => {
    if (isTauri || webAuth !== "authenticated") return;
    let cancelled = false;
    const checkSession = async () => {
      try {
        const user = await fetchCurrentUser(window.location.origin);
        if (cancelled) return;
        if (user === null) await dropWebSession();
        else if (webUserRef.current && user.id !== webUserRef.current.id) window.location.reload();
        else if (
          webUserRef.current &&
          (user.username !== webUserRef.current.username || user.role !== webUserRef.current.role)
        ) {
          webUserRef.current = user;
          setWebUser(user);
        }
      } catch {
        // Keep the local app usable while the server is temporarily unreachable.
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") void checkSession();
    };
    window.addEventListener("focus", checkSession);
    document.addEventListener("visibilitychange", onVisibility);
    const timer = window.setInterval(() => void checkSession(), 60_000);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", checkSession);
      document.removeEventListener("visibilitychange", onVisibility);
      clearInterval(timer);
    };
  }, [dropWebSession, webAuth]);

  useEffect(() => {
    if (!session) return;
    const route = parseRoute(window.location.hash);
    if (route?.outlineId === session.id) return;
    window.history.replaceState(null, "", outlineHash(session.id));
  }, [session]);

  useEffect(() => {
    const onUnload = () => {
      flushLocal();
      sessionRef.current?.journalPending();
      void peopleManagerRef.current?.flushLocal();
      releaseWebLock();
    };
    const onHide = () => {
      if (document.visibilityState === "hidden") {
        flushLocal();
        sessionRef.current?.journalPending();
      } else {
        void engineRef.current?.syncNow();
      }
    };
    const onFocus = () => {
      void engineRef.current?.syncNow();
      void peopleManagerRef.current?.syncNow();
      void peopleManagerRef.current?.processQueue();
      void backgroundSyncRef.current?.syncAllNow();
      void discoverOutlines();
    };
    const onOnline = () => {
      void engineRef.current?.syncNow();
      void peopleManagerRef.current?.syncNow();
      void peopleManagerRef.current?.processQueue();
      void backgroundSyncRef.current?.syncAllNow();
      void discoverOutlines();
    };
    window.addEventListener("beforeunload", onUnload);
    window.addEventListener("pagehide", onUnload);
    window.addEventListener("focus", onFocus);
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("beforeunload", onUnload);
      window.removeEventListener("pagehide", onUnload);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onHide);
      clearTimeout(indexTimerRef.current ?? undefined);
    };
  }, [discoverOutlines, flushLocal, releaseWebLock]);

  useEffect(() => {
    if (!isMobileApp) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void import("@tauri-apps/api/app")
      .then(async ({ onBackButtonPress, exit }) => {
        const listener = await onBackButtonPress(({ canGoBack }) => {
          if (backHandlerRef.current()) return;
          const event = new CustomEvent("au-back", { cancelable: true });
          window.dispatchEvent(event);
          if (event.defaultPrevented) return;
          if (canGoBack) window.history.back();
          else void exit(0);
        });
        if (disposed) void listener.unregister();
        else unlisten = () => void listener.unregister();
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!isTauri) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    // Tauri-only module: static import would pull native shell code into the web bundle.
    void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => {
      if (disposed) return;
      let closing = false;
      const win = getCurrentWindow();
      void win
        .onCloseRequested(async (event) => {
          // Flush the active row buffer, outline bytes and index before destroying.
          event.preventDefault();
          if (closing) return;
          closing = true;
          commitRef.current?.();
          try {
            await Promise.all([
            flushIndexNow(),
            sessionRef.current?.flush(),
            peopleManagerRef.current?.flushLocal(),
          ]);
          } finally {
            if (!disposed) await win.destroy().catch(() => {});
          }
        })
        .then((fn) => {
          if (disposed) fn();
          else unlisten = fn;
        });
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [flushIndexNow]);

  const switchTo = useCallback(
    async (id: string) => {
      const idx = indexRef.current;
      if (!idx) return;
      if (sessionRef.current?.id === id) {
        if (sessionRef.current.store.zoomRootId !== null) {
          sessionRef.current.store.setZoom(null);
          window.history.pushState(null, "", outlineHash(id));
        }
        return;
      }
      const token = ++openTokenRef.current;
      const prior = switchQueueRef.current;
      const gate = Promise.withResolvers<void>();
      switchQueueRef.current = gate.promise;
      await prior;
      try {
        if (token !== openTokenRef.current) return;
        const previousId = sessionRef.current?.id ?? null;
        commitRef.current?.();
        openingIdRef.current = id;
        await backgroundSyncRef.current?.waitForOutline(id);
        if (token !== openTokenRef.current) return;
        setSession(null);
        await closeCurrent();
        if (token !== openTokenRef.current) return;
        let opened: OpenedOutline;
        try {
          await acquireWebLock(id);
          opened = await openOutline(id, storageRef.current, sessionOptions);
        } catch (e) {
          openingIdRef.current = null;
          reportStorageError(e);
          if (token === openTokenRef.current && previousId) {
            try {
              await acquireWebLock(previousId);
              const fallback = await openOutline(previousId, storageRef.current, sessionOptions);
              if (token === openTokenRef.current) {
                activate(fallback, { ...(indexRef.current ?? idx), lastOpenedId: previousId });
              } else {
                fallback.session.dispose();
                fallback.store.close();
                releaseWebLock(previousId);
              }
            } catch {
              // Leave the loading state; the storage error toast already explains it.
            }
          }
          return;
        }
        if (token !== openTokenRef.current) {
          openingIdRef.current = null;
          opened.session.dispose();
          opened.store.close();
          releaseWebLock(id);
          return;
        }
        const next = { ...(indexRef.current ?? idx), lastOpenedId: id };
        writeIndexSoon(next);
        openingIdRef.current = null;
        activate(opened, next);
      } finally {
        gate.resolve();
      }
    },
    [acquireWebLock, activate, closeCurrent, releaseWebLock, reportStorageError, sessionOptions, writeIndexSoon],
  );

  useEffect(() => {
    const onHashChange = () => {
      const route = parseRoute(window.location.hash);
      if (!route) return;
      const current = sessionRef.current;
      if (!current || route.outlineId === current.id) return;
      if (indexRef.current?.outlines.some((outline) => outline.id === route.outlineId)) {
        void switchTo(route.outlineId);
      }
    };
    window.addEventListener("popstate", onHashChange);
    window.addEventListener("hashchange", onHashChange);
    return () => {
      window.removeEventListener("popstate", onHashChange);
      window.removeEventListener("hashchange", onHashChange);
    };
  }, [switchTo]);

  const openGlobalHit = useCallback(
    async (hit: GlobalSearchHit) => {
      setAllSearchOpen(false);
      if (sessionRef.current?.id !== hit.outlineId) await switchTo(hit.outlineId);
      setPendingReveal({
        outlineId: hit.outlineId,
        nodeId: hit.nodeId,
        offset: hit.matchIndex >= 0 ? hit.matchIndex : 0,
        nonce: Date.now(),
      });
    },
    [switchTo],
  );

  const clearReveal = useCallback(() => setPendingReveal(null), []);
  const openHistory = useCallback(async () => {
    const current = sessionRef.current;
    if (!current) return;
    commitRef.current?.();
    await current.flush();
    await current.captureCheckpoint("Before opening history");
    setHistoryOpen(true);
  }, []);

  const cleanLocal = useCallback(async (): Promise<string> => {
    const current = sessionRef.current;
    if (!current) throw new Error("no outline is open");
    commitRef.current?.();
    const count = current.store.gcDeletedNodes();
    void current.flush();
    const message = count === 0 ? "No deleted rows to clean" : `Removed ${count} deleted rows`;
    pushToast(message);
    return message;
  }, [pushToast]);

  const cleanRemote = useCallback(async (): Promise<string> => {
    const engine = engineRef.current;
    if (!engine) throw new Error("sync is not configured or not ready");
    await engine.compactNow();
    const message = "Uploaded a snapshot; covered remote updates were pruned";
    pushToast(message);
    return message;
  }, [pushToast]);

  const onHistoryRestored = useCallback(() => {
    const current = sessionRef.current;
    if (current) {
      commitRef.current?.();
      void current.flush();
      void current.captureCheckpoint("Restored");
    }
    pushToast("Checkpoint restored");
  }, [pushToast]);

  const newOutline = useCallback(async () => {
    const idx = indexRef.current;
    if (!idx) return;
    const storage = storageRef.current;
    const id = newId();
    const outlineTitle = "Untitled outline";
    const token = ++openTokenRef.current;
    commitRef.current?.();
    setSession(null);
    await closeCurrent();
    try {
      await acquireWebLock(id);
      const created = await createOutline(id, outlineTitle, storage, sessionOptions);
      if (token !== openTokenRef.current) {
        created.session.dispose();
        created.store.close();
        void storage.remove(id).catch(() => {});
        return;
      }
      const latest = indexRef.current ?? idx;
      const next: OutlineIndexFile = {
        ...latest,
        outlines: [
          ...latest.outlines,
          { id, title: outlineTitle, updatedAt: Date.now(), role: "owner" },
        ],
        lastOpenedId: id,
      };
      writeIndexSoon(next);
      activate(created, next);
    } catch (e) {
      reportStorageError(e);
    }
  }, [acquireWebLock, activate, closeCurrent, reportStorageError, sessionOptions, writeIndexSoon]);

  const deleteOutline = useCallback(
    async (id: string) => {
      const idx = indexRef.current;
      if (!idx) return;
      const entry = idx.outlines.find((o) => o.id === id);
      const currentSettings = settingsRef.current;
      const canSync = Boolean(currentSettings?.syncUrl && hasSyncAuth());
      if (entry?.role && entry.role !== "owner") {
        if (!canSync) {
          pushToast("Connect to sync before leaving a shared outline");
          return;
        }
        let api;
        try {
          api = buildSyncApi(currentSettings!, tokenRef.current ?? "", syncKeyRef.current);
        } catch (e) {
          pushToast(`Leave failed: ${e instanceof Error ? e.message : String(e)}`);
          return;
        }
        try {
          await api.removeMember(id, "me");
        } catch (e) {
          pushToast(`Leave failed: ${e instanceof Error ? e.message : String(e)}`);
          return;
        }
        await removeOutlinesLocally([id], { commitActive: true });
        return;
      }
      const hidden = idx.hiddenRemoteIds ?? [];
      await removeOutlinesLocally([id], {
        commitActive: true,
        hidden: hidden.includes(id) ? hidden : [...hidden, id],
      });
      if (!canSync) return;
      let api;
      try {
        api = buildSyncApi(currentSettings!, tokenRef.current ?? "", syncKeyRef.current);
      } catch {
        return;
      }
      try {
        await api.deleteOutline(id);
        const cur = indexRef.current;
        if (!cur) return;
        const remaining = (cur.hiddenRemoteIds ?? []).filter((item) => item !== id);
        if (remaining.length === (cur.hiddenRemoteIds?.length ?? 0)) return;
        const next: OutlineIndexFile = { ...cur };
        if (remaining.length > 0) next.hiddenRemoteIds = remaining;
        else delete next.hiddenRemoteIds;
        writeIndexSoon(next);
      } catch {
        // Kept in hiddenRemoteIds; discovery retries the remote delete.
      }
    },
    [hasSyncAuth, pushToast, removeOutlinesLocally, writeIndexSoon],
  );

  const deleteEverywhere = useCallback(async (): Promise<string> => {
    const current = sessionRef.current;
    if (!current) throw new Error("no outline is open");
    const entry = indexRef.current?.outlines.find((o) => o.id === current.id);
    if (entry?.role && entry.role !== "owner") {
      throw new Error("only the owner can delete this outline");
    }
    const currentSettings = settingsRef.current;
    if (!currentSettings?.syncUrl || !hasSyncAuth()) throw new Error("sync is not configured");
    const api = buildSyncApi(currentSettings, tokenRef.current ?? "", syncKeyRef.current);
    const outlineId = current.id;
    const result = await api.deleteOutline(outlineId);
    const hidden = (indexRef.current?.hiddenRemoteIds ?? []).filter((id) => id !== outlineId);
    await removeOutlinesLocally([outlineId], { commitActive: true, hidden });
    const message = result.deleted
      ? "Deleted remote outline and local copy"
      : "Deleted local outline (not present on server)";
    pushToast(message);
    return message;
  }, [hasSyncAuth, pushToast, removeOutlinesLocally]);

  const rename = useCallback((value: string) => {
    const current = sessionRef.current;
    if (!current) return;
    const entry = indexRef.current?.outlines.find((o) => o.id === current.id);
    if (entry?.role === "viewer") return;
    current.store.setTitle(value);
    setTitle(value);
  }, []);

  const openShare = useCallback(async () => {
    const current = sessionRef.current;
    if (!current) return;
    const currentSettings = settingsRef.current;
    if (!currentSettings?.syncUrl || !hasSyncAuth()) {
      pushToast("Connect to sync before sharing an outline");
      return;
    }
    let api: SyncApi;
    try {
      api = buildSyncApi(currentSettings, tokenRef.current ?? "", syncKeyRef.current);
    } catch (e) {
      pushToast(`Share failed: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    await engineRef.current?.syncNow();
    const role = indexRef.current?.outlines.find((o) => o.id === current.id)?.role ?? "owner";
    setShareDialog({
      outlineId: current.id,
      role,
      api,
      encryptionEnabled: Boolean(currentSettings.encryption),
    });
  }, [hasSyncAuth, pushToast]);

  const openNodeShare = useCallback(
    async (nodeId: string) => {
      const current = sessionRef.current;
      if (!current) return;
      const currentSettings = settingsRef.current;
      if (!currentSettings?.syncUrl || !hasSyncAuth()) {
        pushToast("Connect to sync before sharing a node");
        return;
      }
      if (currentSettings.encryption) {
        pushToast("End-to-end encrypted outlines cannot be shared publicly yet");
        return;
      }
      let api: SyncApi;
      try {
        api = buildSyncApi(currentSettings, tokenRef.current ?? "", syncKeyRef.current);
      } catch (e) {
        pushToast(`Share failed: ${e instanceof Error ? e.message : String(e)}`);
        return;
      }
      await engineRef.current?.syncNow();
      if (sessionRef.current !== current) return;
      setNodeShareDialog({
        outlineId: current.id,
        nodeId,
        nodeTitle: current.store.getText(nodeId),
        api,
        store: current.store,
        shareBaseUrl: currentSettings.syncUrl,
      });
    },
    [hasSyncAuth, pushToast],
  );

  useEffect(() => {
    if (!session || activeRole !== "owner" || encryptionEnabled) return;
    const currentSettings = settingsRef.current;
    const syncAuth = isTauri ? tokenPresent : webAuth === "authenticated" && webUser !== null;
    if (!currentSettings?.syncUrl || !syncAuth) return;
    let api: SyncApi;
    try {
      api = buildSyncApi(currentSettings, tokenRef.current ?? "", null);
    } catch {
      return;
    }
    const store = session.store;
    const outlineId = session.id;
    let cancelled = false;
    let timer: number | null = null;
    let unsubscribe: (() => void) | null = null;
    let shares: PublicShareInfo[] = [];
    const refresh = async (dropMissing: boolean) => {
      for (const share of shares) {
        if (cancelled) return;
        if (!store.state.isLive(share.nodeId)) {
          if (!dropMissing) continue;
          try {
            await api.deletePublicShare(outlineId, share.nodeId);
          } catch {
            // Retry on the next edit or when the outline is next opened.
          }
          shares = shares.filter((item) => item.nodeId !== share.nodeId);
          continue;
        }
        const snapshot = buildPublicShareSnapshot(store, share.nodeId);
        if (!snapshot) continue;
        try {
          await api.putPublicShare(
            outlineId,
            share.nodeId,
            new TextEncoder().encode(JSON.stringify(snapshot)),
          );
        } catch {
          // Offline or transient failure; the next edit or reload refreshes the link.
        }
      }
    };
    void (async () => {
      try {
        shares = await api.listPublicShares(outlineId);
      } catch {
        return;
      }
      if (cancelled || shares.length === 0) return;
      void refresh(true);
      unsubscribe = store.subscribe(() => {
        if (timer !== null) clearTimeout(timer);
        timer = window.setTimeout(() => {
          timer = null;
          void refresh(true);
        }, 1500);
      });
    })();
    return () => {
      cancelled = true;
      clearTimeout(timer ?? undefined);
      unsubscribe?.();
    };
  }, [
    session,
    activeRole,
    encryptionEnabled,
    settings?.syncUrl,
    tokenPresent,
    webAuth,
    webUser,
    publicShareVersion,
  ]);

  const applySyncSettings = useCallback(
    async (url: string, tokenInput: string) => {
      const current = settingsRef.current;
      if (!current) throw new Error("settings are not ready yet");
      const trimmedUrl = normalizeSyncUrl(url || (!isTauri ? window.location.origin : ""));
      if (!trimmedUrl) throw new Error("enter a sync server URL");
      if (isTauri) {
        const trimmedToken = tokenInput.trim();
        if (trimmedToken.length > 0) {
          await writeSyncToken(trimmedToken);
          tokenRef.current = trimmedToken;
        } else if (!tokenRef.current) {
          throw new Error("enter a device token");
        }
      }
      const next: AppSettings = { ...current, syncUrl: trimmedUrl };
      if (isTauri && tokenInput.trim().length > 0) {
        delete next.syncUsername;
        delete next.syncUserId;
        delete next.syncDeviceName;
        try {
          const user = await fetchCurrentUserWithToken(trimmedUrl, tokenInput.trim());
          if (user) {
            next.syncUserId = user.id;
            next.syncUsername = user.username;
          }
        } catch {
          // Offline token update: keep the token; identity is resolved on next login.
        }
      }
      await saveSettings(next);
      settingsRef.current = next;
      setSettings(next);
      if (isTauri && tokenInput.trim().length > 0) setTokenPresent(true);
      await refreshSync();
      if (hasSyncAuth()) await discoverOutlines();
    },
    [discoverOutlines, hasSyncAuth, refreshSync],
  );

  const setMcpWrites = useCallback(async (enabled: boolean): Promise<void> => {
    const current = settingsRef.current;
    if (!current) throw new Error("settings are not ready yet");
    commitRef.current?.();
    await sessionRef.current?.flush();
    const next: AppSettings = { ...current, ...(enabled ? { mcpAllowWrites: true } : { mcpAllowWrites: undefined }) };
    if (!enabled) delete next.mcpAllowWrites;
    await saveSettings(next);
    settingsRef.current = next;
    setSettings(next);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.palette = palette;
    document.documentElement.dataset.font = font;
    if (isMobileApp) {
      void invoke("set_system_bars", {
        background: theme === "dark" ? "#0e0f12" : "#f6f6f7",
        dark: theme === "dark",
      }).catch(() => {});
    }
  }, [theme, palette, font]);

  useEffect(() => {
    if (settings?.theme || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => setTheme(media.matches ? "dark" : "light");
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [settings?.theme]);

  const applyTheme = useCallback(
    async (nextTheme: Theme) => {
      const current = settingsRef.current;
      if (!current) return;
      const next: AppSettings = { ...current, theme: nextTheme };
      setTheme(nextTheme);
      settingsRef.current = next;
      setSettings(next);
      try {
        await saveSettings(next);
      } catch (e) {
        pushToast(`Theme save failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
    [pushToast],
  );

  const toggleTheme = useCallback(
    () => applyTheme(theme === "dark" ? "light" : "dark"),
    [applyTheme, theme],
  );

  const applyPalette = useCallback(
    async (nextPalette: ThemePalette) => {
      const current = settingsRef.current;
      if (!current) return;
      const next: AppSettings = { ...current, palette: nextPalette };
      setPalette(nextPalette);
      settingsRef.current = next;
      setSettings(next);
      try {
        await saveSettings(next);
      } catch (e) {
        pushToast(`Theme save failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
    [pushToast],
  );

  const applyFont = useCallback(
    async (nextFont: AppFont) => {
      const current = settingsRef.current;
      if (!current) return;
      const next: AppSettings = { ...current, font: nextFont };
      setFont(nextFont);
      settingsRef.current = next;
      setSettings(next);
      try {
        await saveSettings(next);
      } catch (e) {
        pushToast(`Font save failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
    [pushToast],
  );

  const runMcpOperation = useCallback(
    async (operation: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
      const storage = storageRef.current;
      const persistIndex = async (next: OutlineIndexFile): Promise<void> => {
        await writeIndexNow(next);
      };
      const checkpointFirst = async (id: string, pre: ReturnType<typeof frontiersOfStore>): Promise<void> => {
        if (bridgeCheckpointedRef.current.has(id)) return;
        bridgeCheckpointedRef.current.add(id);
        await recordHistoryFrontiers(storage, id, pre, "Before MCP edit", Date.now()).catch(() => {});
      };
      const touchIndex = async (id: string, nextTitle: string): Promise<void> => {
        const idx = indexRef.current;
        if (!idx) return;
        const entry = idx.outlines.find((o) => o.id === id);
        if (!entry) return;
        const next: OutlineIndexFile = {
          ...idx,
          outlines: idx.outlines.map((o) =>
            o.id === id ? { ...o, title: nextTitle || o.title, updatedAt: Date.now() } : o,
          ),
        };
        await persistIndex(next);
        indexRef.current = next;
        setIndex(next);
      };
      const afterWrite = (id: string): void => {
        mcpStorageRef.current?.bump();
        getGlobalSearch().invalidate(id);
        void backgroundSyncRef.current?.syncAllNow();
      };
      const writesEnabled = (): void => {
        if (settingsRef.current?.mcpAllowWrites !== true) {
          throw new WriteError("writes_disabled", "MCP writes are disabled in Settings");
        }
      };

      if (operation === "list_history") {
        const outlineId = typeof args.outlineId === "string" ? args.outlineId : "";
        if (!outlineId) throw new WriteError("invalid_argument", "outlineId is required");
        const idx = indexRef.current;
        if (!idx?.outlines.some((o) => o.id === outlineId)) {
          throw new WriteError("outline_not_found", `Outline not found: ${outlineId}`);
        }
        const history = await readHistory(storage, outlineId);
        return {
          outlineId,
          checkpoints: history.checkpoints.map((c) => ({
            id: c.id,
            timestamp: c.timestamp,
            label: c.label,
            frontiers: c.frontiers,
          })),
        };
      }

      writesEnabled();
      const idempotencyKey =
        operation === "apply_edits" && args.dryRun !== true && typeof args.idempotencyKey === "string"
          ? args.idempotencyKey
          : null;
      if (idempotencyKey !== null && (idempotencyKey.length === 0 || idempotencyKey.length > 200)) {
        throw new WriteError("invalid_argument", "idempotencyKey must be 1-200 characters");
      }

      if (operation === "create_outline") {
        const title = typeof args.title === "string" ? args.title : "";
        if (title.length > 1000) throw new WriteError("invalid_argument", "title is too long");
        const markdown = typeof args.markdown === "string" ? args.markdown : "";
        const id = newId();
        const store = OutlineStore.create(title);
        try {
          let changedNodeIds: string[] = [];
          let createdNodeIds: string[] = [];
          if (markdown.trim() !== "") {
            const result = applyEdits(store, [{ op: "append_markdown", markdown }]);
            changedNodeIds = result.changedNodeIds;
            createdNodeIds = result.createdNodeIds;
          }
          await storage.compact(id, store.save());
          const idx = indexRef.current;
          if (!idx) throw new WriteError("storage_error", "Outline index is not loaded");
          const next: OutlineIndexFile = {
            ...idx,
            outlines: [...idx.outlines, { id, title, updatedAt: Date.now(), role: "owner" }],
            lastOpenedId: idx.lastOpenedId ?? id,
          };
          await persistIndex(next);
          indexRef.current = next;
          setIndex(next);
          afterWrite(id);
          return {
            outlineId: id,
            tool: operation,
            title,
            created: true,
            version: frontierOf(store),
            changedNodeIds,
            createdNodeIds,
          };
        } finally {
          store.close();
        }
      }

      if (operation === "delete_outline") {
        const id = typeof args.outlineId === "string" ? args.outlineId : "";
        if (!id) throw new WriteError("invalid_argument", "outlineId is required");
        const idx = indexRef.current;
        if (!idx) throw new WriteError("storage_error", "Outline index is not loaded");
        const entry = idx.outlines.find((o) => o.id === id);
        if (!entry) throw new WriteError("outline_not_found", `Outline not found: ${id}`);
        let version: Record<string, number> = {};
        const cur = sessionRef.current;
        if (cur && cur.id === id) {
          commitRef.current?.();
          version = frontierOf(cur.store);
          setSession(null);
          await closeCurrent();
        } else {
          const store = await openStore(id, storage);
          try {
            version = frontierOf(store);
          } finally {
            store.close();
          }
        }
        const trashedTo = storage.trashOutline
          ? await storage.trashOutline(id)
          : (await storage.remove(id), `trash/${id}`);
        const hidden = idx.hiddenRemoteIds ?? [];
        let next: OutlineIndexFile = {
          ...idx,
          outlines: idx.outlines.filter((o) => o.id !== id),
          lastOpenedId: idx.lastOpenedId === id ? null : idx.lastOpenedId,
          hiddenRemoteIds: hidden.includes(id) ? hidden : [...hidden, id],
        };
        if (next.outlines.length === 0) {
          const nid = newId();
          const ntitle = "My outline";
          const created = await createOutline(nid, ntitle, storage, sessionOptions);
          next = {
            version: 1,
            hiddenRemoteIds: next.hiddenRemoteIds,
            outlines: [{ id: nid, title: ntitle, updatedAt: Date.now(), role: "owner" }],
            lastOpenedId: nid,
          };
          await persistIndex(next);
          indexRef.current = next;
          activate(created, next);
        } else {
          const target = next.lastOpenedId ?? next.outlines[0]!.id;
          next = { ...next, lastOpenedId: target };
          await persistIndex(next);
          indexRef.current = next;
          setIndex(next);
          if (!sessionRef.current) {
            const opened = await openOutline(target, storage, sessionOptions);
            activate(opened, next);
          }
        }
        getGlobalSearch().invalidate(id);
        mcpStorageRef.current?.bump();
        void discoverOutlines();
        return {
          outlineId: id,
          tool: operation,
          deleted: true,
          trashedTo,
          version,
          changedNodeIds: [],
          warnings: [
            "Remote deletion queued for the next sync; recover locally from trash or checkpoints",
          ],
        };
      }

      const outlineId = typeof args.outlineId === "string" ? args.outlineId : "";
      if (!outlineId) throw new WriteError("invalid_argument", "outlineId is required");
      const idx = indexRef.current;
      if (!idx) throw new WriteError("storage_error", "Outline index is not loaded");
      const entry = idx.outlines.find((o) => o.id === outlineId);
      if (!entry) throw new WriteError("outline_not_found", `Outline not found: ${outlineId}`);
      const expected = parseExpectedVersion(args.expectedVersion);
      const idempotencyCacheKey = idempotencyKey !== null ? `${outlineId}:${idempotencyKey}` : null;
      if (idempotencyCacheKey) {
        const cached = mcpIdempotencyRef.current.get(idempotencyCacheKey);
        if (cached) return { ...cached, idempotent: true };
      }
      const rememberIdempotent = (result: Record<string, unknown>): Record<string, unknown> => {
        if (!idempotencyCacheKey) return result;
        const cache = mcpIdempotencyRef.current;
        cache.set(idempotencyCacheKey, result);
        while (cache.size > 200) {
          const oldest = cache.keys().next().value as string | undefined;
          if (oldest === undefined) break;
          cache.delete(oldest);
        }
        return result;
      };
      const cur = sessionRef.current;
      if (cur && cur.id === outlineId) {
        commitRef.current?.();
        checkExpectedVersion(cur.store, expected);
        if (operation === "apply_edits") {
          const edits = validateBatch(args.edits);
          if (args.dryRun === true) {
            return {
              outlineId,
              ...previewEdits(cur.store, edits),
              version: frontierOf(cur.store),
            };
          }
          const pre = frontiersOfStore(cur.store);
          const result = applyEdits(cur.store, edits);
          await checkpointFirst(outlineId, pre);
          await cur.flush();
          await touchIndex(outlineId, cur.store.title());
          void engineRef.current?.pushNow();
          afterWrite(outlineId);
          return rememberIdempotent({
            outlineId,
            tool: operation,
            version: frontierOf(cur.store),
            changedNodeIds: result.changedNodeIds,
            createdNodeIds: result.createdNodeIds,
          });
        }
        if (operation === "restore_checkpoint") {
          const checkpointId = typeof args.checkpointId === "string" ? args.checkpointId : "";
          const history = await readHistory(storage, outlineId);
          const checkpoint = history.checkpoints.find((c) => c.id === checkpointId);
          if (!checkpoint) throw new WriteError("checkpoint_not_found", `Checkpoint not found: ${checkpointId}`);
          const before = OutlineStore.load(cur.store.save());
          try {
            const pre = frontiersOfStore(cur.store);
            if (!cur.store.revertToFrontiers(checkpoint.frontiers)) {
              throw new WriteError("storage_error", "Unable to restore checkpoint");
            }
            const changedNodeIds = changedBetween(before, cur.store);
            await checkpointFirst(outlineId, pre);
            await cur.flush();
            await touchIndex(outlineId, cur.store.title());
            void engineRef.current?.pushNow();
            afterWrite(outlineId);
            return {
              outlineId,
              tool: operation,
              restoredCheckpointId: checkpointId,
              version: frontierOf(cur.store),
              changedNodeIds,
              createdNodeIds: [],
            };
          } finally {
            before.close();
          }
        }
        const edit = editForTool(operation, args);
        const pre = frontiersOfStore(cur.store);
        const result = applyEdits(cur.store, [edit]);
        await checkpointFirst(outlineId, pre);
        await cur.flush();
        await touchIndex(outlineId, cur.store.title());
        void engineRef.current?.pushNow();
        afterWrite(outlineId);
        return {
          outlineId,
          tool: operation,
          version: frontierOf(cur.store),
          changedNodeIds: result.changedNodeIds,
          createdNodeIds: result.createdNodeIds,
        };
      }

      const runOnStoredOutline = async (): Promise<Record<string, unknown>> => {
        const store = await openStore(outlineId, storage);
        try {
          checkExpectedVersion(store, expected);
          if (operation === "apply_edits") {
            const edits = validateBatch(args.edits);
            if (args.dryRun === true) {
              return {
                outlineId,
                ...previewEdits(store, edits),
                version: frontierOf(store),
              };
            }
            const pre = frontiersOfStore(store);
            const result = applyEdits(store, edits);
            await checkpointFirst(outlineId, pre);
            await storage.compact(outlineId, store.save());
            await touchIndex(outlineId, store.title());
            afterWrite(outlineId);
            return rememberIdempotent({
              outlineId,
              tool: operation,
              version: frontierOf(store),
              changedNodeIds: result.changedNodeIds,
              createdNodeIds: result.createdNodeIds,
            });
          }
          if (operation === "restore_checkpoint") {
            const checkpointId = typeof args.checkpointId === "string" ? args.checkpointId : "";
            const history = await readHistory(storage, outlineId);
            const checkpoint = history.checkpoints.find((c) => c.id === checkpointId);
            if (!checkpoint) throw new WriteError("checkpoint_not_found", `Checkpoint not found: ${checkpointId}`);
            const before = OutlineStore.load(store.save());
            try {
              const pre = frontiersOfStore(store);
              if (!store.revertToFrontiers(checkpoint.frontiers)) {
                throw new WriteError("storage_error", "Unable to restore checkpoint");
              }
              const changedNodeIds = changedBetween(before, store);
              await checkpointFirst(outlineId, pre);
              await storage.compact(outlineId, store.save());
              await touchIndex(outlineId, store.title());
              afterWrite(outlineId);
              return {
                outlineId,
                tool: operation,
                restoredCheckpointId: checkpointId,
                version: frontierOf(store),
                changedNodeIds,
                createdNodeIds: [],
              };
            } finally {
              before.close();
            }
          }
          const edit = editForTool(operation, args);
          const pre = frontiersOfStore(store);
          const result = applyEdits(store, [edit]);
          await checkpointFirst(outlineId, pre);
          await storage.compact(outlineId, store.save());
          await touchIndex(outlineId, store.title());
          afterWrite(outlineId);
          return {
            outlineId,
            tool: operation,
            version: frontierOf(store),
            changedNodeIds: result.changedNodeIds,
            createdNodeIds: result.createdNodeIds,
          };
        } finally {
          store.close();
        }
      };
      return backgroundSyncRef.current
        ? backgroundSyncRef.current.runExclusive(outlineId, runOnStoredOutline)
        : runOnStoredOutline();
    },
    [
      activate,
      closeCurrent,
      discoverOutlines,
      getGlobalSearch,
      sessionOptions,
      setIndex,
      writeIndexNow,
    ],
  );
  const runMcpOperationRef = useRef(runMcpOperation);
  useEffect(() => {
    runMcpOperationRef.current = runMcpOperation;
  }, [runMcpOperation]);

  const onlineMcpAuthToken = isTauri ? (tokenRef.current ?? "") : "";
  const onlineMcpConfigured = Boolean(settings?.syncUrl && (isTauri ? tokenPresent : webAuth === "authenticated" && webUser !== null));
  useEffect(() => {
    const previous = onlineMcpHostRef.current;
    if (!onlineMcpConfigured || !settings?.syncUrl) {
      previous?.stop();
      onlineMcpHostRef.current = null;
      mcpStorageRef.current = null;
      setMcpOnlineStatus({ status: "offline", connected: false });
      return;
    }
    const baseUrl = settings.syncUrl;
    const token = isTauri ? (tokenRef.current ?? "") : "";
    let disposed = false;
    let host: import("./mcp/onlineHost").OnlineMcpHost | null = null;
    setMcpOnlineStatus({ status: "connecting", connected: false });
    void (async () => {
      const [{ AppMcpStorage }, { OnlineMcpHost, createOnlineMcpSession }] = await Promise.all([
        import("./mcp/appStorage"),
        import("./mcp/onlineHost"),
      ]);
      if (disposed) return;
      const adapter = new AppMcpStorage(storageRef.current, () =>
        Boolean(settingsRef.current?.syncUrl) &&
        (isTauri ? Boolean(tokenRef.current) : webUserRef.current !== null),
      );
      mcpStorageRef.current = adapter;
      host = new OnlineMcpHost({
        baseUrl,
        token,
        createSession: () =>
          createOnlineMcpSession({
            storage: adapter,
            writer: {
              execute: async (tool, args) => runMcpOperationRef.current(tool, args),
            },
            beforeRequest: async () => {
              commitRef.current?.();
              await sessionRef.current?.flush().catch(() => {});
              await flushIndexNow().catch(() => {});
              adapter.bump();
            },
          }),
        onStatus: (next) => {
          if (!disposed) setMcpOnlineStatus(next);
        },
      });
      onlineMcpHostRef.current = host;
      host.start();
    })().catch((error: unknown) => {
      if (disposed) return;
      setMcpOnlineStatus({
        status: "offline",
        connected: false,
        error: error instanceof Error ? error.message : String(error),
      });
    });
    return () => {
      disposed = true;
      host?.stop();
      if (onlineMcpHostRef.current === host) onlineMcpHostRef.current = null;
      if (mcpStorageRef.current) mcpStorageRef.current = null;
    };
  }, [onlineMcpConfigured, settings?.syncUrl, tokenPresent, webAuth, webUser?.id, flushIndexNow]);

  const syncSettingsNow = useCallback(
    async (url: string, tokenInput: string) => {
      await applySyncSettings(url, tokenInput);
      const engine = engineRef.current;
      if (engine) await engine.syncNow();
    },
    [applySyncSettings],
  );

  const refreshWebDevices = useCallback(async (urlInput?: string): Promise<void> => {
    const serverUrl = normalizeSyncUrl(urlInput || baseSyncUrl());
    if (!serverUrl || !webUserRef.current) {
      setWebDevices([]);
      return;
    }
    setWebDevices(await listServerDevices(serverUrl));
  }, [baseSyncUrl]);

  const webLogin = useCallback(async (username: string, password: string): Promise<void> => {
    const serverUrl = normalizeSyncUrl(window.location.origin);
    const user = await loginWithPassword(serverUrl, username, password);
    webUserRef.current = user;
    setWebUser(user);
    setWebAuth("authenticated");
  }, []);

  const webSignup = useCallback(async (username: string, password: string): Promise<void> => {
    const serverUrl = normalizeSyncUrl(window.location.origin);
    const user = await signupWithPassword(serverUrl, username, password);
    webUserRef.current = user;
    setWebUser(user);
    setWebAuth("authenticated");
  }, []);

  const refreshWebSessions = useCallback(async (): Promise<void> => {
    const serverUrl = normalizeSyncUrl(baseSyncUrl());
    if (!serverUrl || !webUserRef.current) {
      setWebSessions([]);
      return;
    }
    setWebSessions(await listServerSessions(serverUrl));
  }, [baseSyncUrl]);

  const webUpdateUsername = useCallback(
    async (username: string): Promise<void> => {
      const serverUrl = normalizeSyncUrl(baseSyncUrl());
      if (!serverUrl) throw new Error("sync server URL is missing");
      const user = await updateAccountUsername(serverUrl, username);
      webUserRef.current = user;
      setWebUser(user);
    },
    [baseSyncUrl],
  );

  const webChangePassword = useCallback(
    async (currentPassword: string, newPassword: string): Promise<void> => {
      const serverUrl = normalizeSyncUrl(baseSyncUrl());
      if (!serverUrl) throw new Error("sync server URL is missing");
      const user = await changeAccountPassword(serverUrl, currentPassword, newPassword);
      webUserRef.current = user;
      setWebUser(user);
      setWebDevices([]);
      await refreshWebSessions();
    },
    [baseSyncUrl, refreshWebSessions],
  );

  const webRevokeSession = useCallback(
    async (id: string): Promise<void> => {
      const serverUrl = normalizeSyncUrl(baseSyncUrl());
      if (!serverUrl) throw new Error("sync server URL is missing");
      await revokeServerSession(serverUrl, id);
      await refreshWebSessions();
    },
    [baseSyncUrl, refreshWebSessions],
  );

  const webDeleteAccount = useCallback(
    async (password: string): Promise<void> => {
      const serverUrl = normalizeSyncUrl(baseSyncUrl());
      if (!serverUrl) throw new Error("sync server URL is missing");
      await deleteServerAccount(serverUrl, password);
      await dropWebSession(true);
    },
    [baseSyncUrl, dropWebSession],
  );

  const webLogout = useCallback(
    async (urlInput: string): Promise<void> => {
      const serverUrl = normalizeSyncUrl(urlInput || baseSyncUrl());
      if (serverUrl) await logoutAccount(serverUrl).catch(() => {});
      await dropWebSession();
    },
    [baseSyncUrl, dropWebSession],
  );

  const desktopLogin = useCallback(
    async (
      urlInput: string,
      username: string,
      password: string,
      deviceName: string,
    ): Promise<void> => {
      if (!isTauri) throw new Error("desktop login is only available in the desktop app");
      const current = settingsRef.current;
      if (!current) throw new Error("settings are not ready yet");
      const serverUrl = normalizeSyncUrl(urlInput || current.syncUrl);
      if (!serverUrl) throw new Error("enter a sync server URL");
      const loginName = username.trim();
      if (!loginName) throw new Error("enter a username");
      const result = await loginDeviceWithPassword(
        serverUrl,
        loginName,
        password,
        deviceName.trim() || current.syncDeviceName || "Desktop",
      );
      await writeSyncToken(result.token);
      tokenRef.current = result.token;
      setTokenPresent(true);
      const next: AppSettings = {
        ...current,
        syncUrl: serverUrl,
        syncUsername: result.user.username,
        syncUserId: result.user.id,
        syncDeviceName: result.device.name,
      };
      await saveSettings(next);
      settingsRef.current = next;
      setSettings(next);
      await refreshSync();
      if (hasSyncAuth()) await discoverOutlines();
      void backgroundSyncRef.current?.syncAllNow();
    },
    [discoverOutlines, hasSyncAuth, refreshSync],
  );

  const desktopLogout = useCallback(
    async (urlInput: string): Promise<void> => {
      if (!isTauri) return;
      const current = settingsRef.current;
      const serverUrl = normalizeSyncUrl(urlInput || current?.syncUrl || "");
      const token = tokenRef.current;
      stopSync();
      const people = peopleManagerRef.current;
      if (people) {
        await people.flushLocal().catch(() => {});
        const timeout = Promise.withResolvers<void>();
        const timer = setTimeout(timeout.resolve, 1500);
        try {
          await Promise.race([people.syncNow().catch(() => {}), timeout.promise]);
        } finally {
          clearTimeout(timer);
        }
      }
      if (serverUrl && token) await logoutDevice(serverUrl, token).catch(() => {});
      await deleteSyncToken().catch(() => {});
      tokenRef.current = null;
      setTokenPresent(false);
      if (current) {
        const next: AppSettings = { ...current };
        delete next.syncUsername;
        delete next.syncUserId;
        delete next.syncDeviceName;
        await saveSettings(next);
        settingsRef.current = next;
        setSettings(next);
      }
      await refreshSync();
    },
    [refreshSync, stopSync],
  );

  const createWebDevice = useCallback(
    async (urlInput: string, name: string): Promise<{ device: ServerDevice; token: string }> => {
      const serverUrl = normalizeSyncUrl(urlInput || baseSyncUrl());
      if (!serverUrl) throw new Error("sync server URL is missing");
      const created = await createServerDevice(serverUrl, name);
      await refreshWebDevices(serverUrl);
      return created;
    },
    [baseSyncUrl, refreshWebDevices],
  );

  const revokeWebDevice = useCallback(
    async (urlInput: string, id: string): Promise<void> => {
      const serverUrl = normalizeSyncUrl(urlInput || baseSyncUrl());
      if (!serverUrl) throw new Error("sync server URL is missing");
      await revokeServerDevice(serverUrl, id);
      await refreshWebDevices(serverUrl);
    },
    [baseSyncUrl, refreshWebDevices],
  );

  const manualSyncNow = useCallback(async () => {
    const engine = engineRef.current;
    if (engine) await engine.syncNow();
    await peopleManagerRef.current?.syncNow();
    await backgroundSyncRef.current?.syncAllNow();
    await discoverOutlines();
    void peopleManagerRef.current?.processQueue();
  }, [discoverOutlines]);

  const handleReminder = useCallback(
    (reminder: ScheduledReminder) => {
      pushToast(`Reminder: ${reminder.nodeText}`);
      try {
        if (typeof Notification !== "undefined" && Notification.permission === "granted") {
          new Notification("au-outline reminder", { body: reminder.nodeText });
        }
      } catch {
        // Notifications are best-effort; the in-app toast already fired.
      }
    },
    [pushToast],
  );

  const importParsed = useCallback(
    async (content: string, fileName: string, target: "new" | "append") => {
      try {
        const roots = parseImport(content, detectImportFormat(fileName));
        if (roots.length === 0) throw new Error("no outline items found");
        if (target === "append") {
          const current = sessionRef.current;
          if (!current) throw new Error("no outline is open");
          commitRef.current?.();
          const ids = current.store.pasteNodes(null, null, roots);
          if (ids.length === 0) throw new Error("nothing imported");
          void current.flush();
          pushToast(`Imported ${ids.length} item${ids.length === 1 ? "" : "s"} into the outline`);
          return;
        }
        const id = newId();
        const outlineTitle = fileName.replace(/\.[^.]+$/, "").trim().slice(0, 200) || "Imported outline";
        const token = ++openTokenRef.current;
        commitRef.current?.();
        setSession(null);
        await closeCurrent();
        const storage = storageRef.current;
        await acquireWebLock(id);
        const created = await createOutline(id, outlineTitle, storage, sessionOptions);
        if (token !== openTokenRef.current) {
          created.session.dispose();
          created.store.close();
          void storage.remove(id).catch(() => {});
          return;
        }
        const ids = created.store.pasteNodes(null, null, roots);
        if (ids.length === 0) {
          created.session.dispose();
          created.store.close();
          void storage.remove(id).catch(() => {});
          throw new Error("nothing imported");
        }
        await created.session.flush();
        const latest = indexRef.current ?? emptyIndex();
        const next: OutlineIndexFile = {
          ...latest,
          outlines: [
            ...latest.outlines,
            { id, title: outlineTitle, updatedAt: Date.now(), role: "owner" },
          ],
          lastOpenedId: id,
        };
        writeIndexSoon(next);
        activate(created, next);
        pushToast(`Imported ${ids.length} top-level item${ids.length === 1 ? "" : "s"}`);
      } catch (e) {
        pushToast(`Import failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
    [acquireWebLock, activate, closeCurrent, pushToast, sessionOptions, writeIndexSoon],
  );

  const importFile = useCallback(
    async (file: File, target: "new" | "append") => {
      if (file.size > MAX_IMPORT_BYTES) {
        pushToast("Import failed: file is too large (limit 5 MB)");
        return;
      }
      try {
        const content = await file.text();
        await importParsed(content, file.name, target);
      } catch (e) {
        pushToast(`Import failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
    [importParsed, pushToast],
  );

  const triggerImport = useCallback(
    async (target: "new" | "append") => {
      if (!isTauri) {
        importModeRef.current = target;
        const input = importInputRef.current;
        if (input) {
          input.value = "";
          input.click();
        }
        return;
      }
      try {
        // Tauri-only module: static import would pull native shell code into the web bundle.
        const { open } = await import("@tauri-apps/plugin-dialog");
        const path = await open({
          multiple: false,
          filters: [{ name: "Outline", extensions: ["md", "markdown", "opml", "xml"] }],
        });
        if (!path || Array.isArray(path)) return;
        const content = await readTextFile(path);
        const name =
          (await invoke<string>("file_display_name", { path }).catch(() => "")) ||
          path.split(/[\\/]/).pop() ||
          "import.md";
        await importParsed(content, name, target);
      } catch (e) {
        pushToast(`Import failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
    [importParsed, pushToast],
  );

  const doExport = useCallback(async (format: ExportFormat) => {
    const current = sessionRef.current;
    if (!current) return;
    const store = current.store;
    const ids = store.topLevelIds();
    const outlineTitle = store.title() || "outline";
    const nodes = buildClipboardNodes(store.state, ids, (id) => store.getText(id));
    let contents: string;
    let ext: string;
    let label: string;
    if (format === "markdown") {
      contents = `${store.markdown(ids)}\n`;
      ext = "md";
      label = "Markdown";
    } else if (format === "opml") {
      contents = toOpml(nodes, outlineTitle);
      ext = "opml";
      label = "OPML";
      } else {
        contents = JSON.stringify(
          { kind: "au-outline/export", version: 1, title: outlineTitle, nodes: stripMentionLinks(nodes) },
          null,
          2,
        );
      ext = "json";
      label = "JSON";
    }
    const safeTitle = outlineTitle.replace(/[\\/:*?"<>|]+/g, "-").trim() || "outline";
    const fileName = `${safeTitle}.${ext}`;
    if (isTauri) {
      try {
        // Tauri-only module: static import would pull native shell code into the web bundle.
        const { save } = await import("@tauri-apps/plugin-dialog");
        const path = await save({
          defaultPath: fileName,
          filters: [{ name: label, extensions: [ext] }],
        });
        if (!path) return;
        await writeTextFile(path, contents);
      } catch (e) {
        pushToast(`Export failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    } else {
      const blob = new Blob([contents], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      // Revoking synchronously can cancel the download in Chromium-based webviews.
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    }
  }, [pushToast]);

  const focusEditor = useCallback(() => {
    focusRef.current?.();
  }, []);

  const handleImportFile = useCallback(
    (file: File) => {
      void importFile(file, importModeRef.current);
    },
    [importFile],
  );

  const commitTitle = useCallback(() => {
    const idx = indexRef.current;
    if (idx) void writeIndexNow(idx);
    flushLocal();
  }, [flushLocal, writeIndexNow]);

  if (!isTauri && webAuth === "checking") {
    return (
      <div className="auth-loading" role="status">
        Loading…
      </div>
    );
  }
  if (!isTauri && webAuth === "anonymous") {
    return <HomePage onLogin={webLogin} onSignup={webSignup} />;
  }

  const syncAuth = isTauri ? tokenPresent : webUser !== null;
  const syncConfigured = Boolean(settings?.syncUrl && syncAuth);
  let syncText: string;
  if (!settings?.syncUrl) syncText = "Local only";
  else if (!syncAuth) syncText = "Local only";
  else if (encryptionEnabled && !encryptionUnlocked) syncText = "Sync locked";
  else if (!syncStatus) syncText = "Sync starting…";
  else if (syncStatus.phase === "syncing") syncText = "Syncing…";
  else if (syncStatus.phase === "offline") {
    syncText = syncStatus.pending > 0 ? `Sync offline · ${syncStatus.pending} pending` : "Sync offline";
  } else if (syncStatus.phase === "pending") syncText = `Sync pending ${syncStatus.pending}`;
  else syncText = "Synced";

  const overlays = (
    <>
      {settingsOpen && settings && (
        <Settings
          syncUrl={settings.syncUrl}
          syncUsername={settings.syncUsername}
          syncDeviceName={settings.syncDeviceName}
          webMode={!isTauri}
          webUser={webUser}
          tokenPresent={tokenPresent}
          devices={webDevices}
          webSessions={webSessions}
          onWebUpdateUsername={webUpdateUsername}
          onWebChangePassword={webChangePassword}
          onWebRevokeSession={webRevokeSession}
          onWebDeleteAccount={webDeleteAccount}
          onLoadWebSessions={refreshWebSessions}
          onDesktopLogin={desktopLogin}
          onDesktopLogout={desktopLogout}
          onWebLogout={webLogout}
          onCreateDevice={createWebDevice}
          onRevokeDevice={revokeWebDevice}
          encryptionEnabled={encryptionEnabled}
          encryptionUnlocked={encryptionUnlocked}
          mcpAllowWrites={settings.mcpAllowWrites === true}
          mcpStatus={mcpOnlineStatus}
          mcpAuthToken={onlineMcpAuthToken}
          onSetMcpWrites={setMcpWrites}
          onSave={applySyncSettings}
          onSyncNow={syncSettingsNow}
          onCleanLocal={cleanLocal}
          onCleanRemote={cleanRemote}
          onDeleteRemote={deleteEverywhere}
          onSetupEncryption={setupEncryption}
          onUnlockEncryption={unlockEncryptionWithPassphrase}
          onUseRecoveryKey={useRecoveryKey}
          onChangePassphrase={changeEncryptionPassphrase}
          onLockEncryption={lockEncryption}
          theme={theme}
          palette={palette}
          font={font}
          onSetTheme={(next) => void applyTheme(next)}
          onSetPalette={(next) => void applyPalette(next)}
          onSetFont={(next) => void applyFont(next)}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      {historyOpen && session && (
        <HistoryModal
          outlineId={session.id}
          store={session.store}
          storage={storageRef.current}
          onClose={() => setHistoryOpen(false)}
          onRestored={onHistoryRestored}
        />
      )}
      {allSearchOpen && (
        <GlobalSearch
          index={getGlobalSearch()}
          onSelect={(hit) => void openGlobalHit(hit)}
          onClose={() => setAllSearchOpen(false)}
        />
      )}
      {helpOpen && <ShortcutHelp onClose={() => setHelpOpen(false)} />}
      {peopleOpen && (
        <PeopleDirectory
          manager={peopleManager}
          initialPersonId={peopleOpen.personId}
          initialNewName={peopleOpen.newName}
          onClose={() => setPeopleOpen(null)}
        />
      )}
      {mentionProfile && (
        <PersonProfileCard
          manager={peopleManager}
          personId={mentionProfile.personId}
          fallbackName={mentionProfile.fallbackName}
          onEdit={() => {
            const personId = mentionProfile.personId;
            setMentionProfile(null);
            setPeopleOpen({ personId });
          }}
          onClose={() => setMentionProfile(null)}
        />
      )}
      {nodeShareDialog && (
        <NodeShareDialog
          api={nodeShareDialog.api}
          store={nodeShareDialog.store}
          outlineId={nodeShareDialog.outlineId}
          nodeId={nodeShareDialog.nodeId}
          nodeTitle={nodeShareDialog.nodeTitle}
          shareBaseUrl={nodeShareDialog.shareBaseUrl}
          onClose={() => setNodeShareDialog(null)}
          onChanged={() => setPublicShareVersion((value) => value + 1)}
        />
      )}
      {shareDialog && (
        <ShareDialog
          api={shareDialog.api}
          outlineId={shareDialog.outlineId}
          outlineTitle={title}
          role={
            index?.outlines.find((o) => o.id === shareDialog.outlineId)?.role ??
            shareDialog.role
          }
          encryptionEnabled={shareDialog.encryptionEnabled}
          onClose={() => setShareDialog(null)}
          onLeft={async () => {
            await removeOutlinesLocally([shareDialog.outlineId], { commitActive: true });
          }}
        />
      )}
      <Toasts toasts={toasts} onDismiss={dismissToast} />
    </>
  );

  if (!isTauri || isMobileApp) {
    return (
      <PeopleUiContext.Provider value={peopleUiValue}>
      <WebShell
        index={index}
        session={session}
        title={title}
        syncText={syncText}
        syncStatus={syncStatus}
        syncConfigured={syncConfigured}
        theme={theme}
        palette={palette}
        onNew={newOutline}
        onSelect={switchTo}
        onDelete={deleteOutline}
        onPalette={(next) => void applyPalette(next)}
        onRename={rename}
        onTitleBlur={commitTitle}
        onFocusEditor={focusEditor}
        onSearchAll={() => setAllSearchOpen(true)}
        onOpenHistory={() => void openHistory()}
        onExport={doExport}
        onImport={triggerImport}
        importInputRef={importInputRef}
        onImportFile={handleImportFile}
        onSyncNow={manualSyncNow}
        onToggleTheme={toggleTheme}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenHelp={() => setHelpOpen(true)}
        onOpenPeople={() => setPeopleOpen({})}
        onShare={() => void openShare()}
        onShareNode={activeRole === "owner" ? (nodeId) => void openNodeShare(nodeId) : undefined}
        readOnly={activeReadOnly}
        live={liveSession}
        commitRef={commitRef}
        focusRef={focusRef}
        pendingReveal={pendingReveal}
        onClearReveal={clearReveal}
        onFlushSave={flushLocal}
        onReminder={handleReminder}
        onRemoteMergeConflict={reportMergeConflict}
      >
        {overlays}
      </WebShell>
      </PeopleUiContext.Provider>
    );
  }

  return (
    <PeopleUiContext.Provider value={peopleUiValue}>
    <div className="app">
      <Sidebar
        index={index}
        currentId={session?.id ?? null}
        onNew={newOutline}
        onSelect={switchTo}
        onDelete={deleteOutline}
        palette={palette}
        onPalette={(next) => void applyPalette(next)}
      />
      <main className="main">
        {session ? (
          <>
            <header className="topbar">
              <div className="topbar-title">
                  <input
                    className="title-input"
                    aria-label="Outline title"
                    value={title}
                    readOnly={activeReadOnly}
                    spellCheck={false}
                  onChange={(e) => rename(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      e.currentTarget.blur();
                      focusRef.current?.();
                    }
                  }}
                  onBlur={() => {
                    const idx = indexRef.current;
                    if (idx) void writeIndexNow(idx);
                    flushLocal();
                  }}
                />
              </div>
              <div className="topbar-actions">
                <button
                  type="button"
                  className="topbar-button"
                  aria-label="Search all outlines"
                  onClick={() => setAllSearchOpen(true)}
                >
                  <Icon name="search" />
                  Search all
                </button>
                <button
                  type="button"
                  className="topbar-button"
                  onClick={() => void openHistory()}
                >
                  <Icon name="history" />
                  History
                </button>
                <button
                  type="button"
                  className="topbar-button"
                  aria-label="Share outline"
                  onClick={() => void openShare()}
                >
                  <Icon name="users" />
                  Share
                </button>
                <span className="select-field">
                  <select
                    className="export-select"
                    aria-label="Export outline"
                    value=""
                    onChange={(e) => {
                      const value = e.target.value as ExportFormat | "";
                      e.target.value = "";
                      if (value) void doExport(value);
                    }}
                  >
                    <option value="">Export…</option>
                    <option value="markdown">Markdown</option>
                    <option value="opml">OPML</option>
                    <option value="json">JSON</option>
                  </select>
                  <Icon name="chevronDown" size={12} />
                </span>
                <span className="select-field">
                  <select
                    className="export-select"
                    aria-label="Import outline"
                    value=""
                    onChange={(e) => {
                      const value = e.target.value as "new" | "append" | "";
                      e.target.value = "";
                      if (value) void triggerImport(value);
                    }}
                  >
                    <option value="">Import…</option>
                    <option value="new">Markdown/OPML as new outline</option>
                    <option value="append">Append to open outline</option>
                  </select>
                  <Icon name="chevronDown" size={12} />
                </span>
                <button
                  type="button"
                  className="topbar-button"
                  disabled={!syncConfigured || syncStatus?.phase === "syncing"}
                  onClick={() => void manualSyncNow()}
                >
                  <Icon name="sync" />
                  Sync now
                </button>
                <button
                  type="button"
                  className="topbar-button"
                  disabled={!settings}
                  aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
                  title={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
                  onClick={() => void toggleTheme()}
                >
                  <Icon name={theme === "dark" ? "sun" : "moon"} />
                </button>
                <button
                  type="button"
                  className="topbar-button"
                  disabled={!settings}
                  onClick={() => setSettingsOpen(true)}
                >
                  <Icon name="settings" />
                  Settings
                </button>
                <div className="topbar-more-wrap" ref={desktopMoreRef}>
                  <button
                    type="button"
                    className="topbar-button icon-only"
                    aria-label="More actions"
                    aria-haspopup="true"
                    aria-expanded={desktopMoreOpen}
                    title="More actions"
                    onClick={() => setDesktopMoreOpen((open) => !open)}
                  >
                    <Icon name="more" />
                  </button>
                  {desktopMoreOpen && (
                    <div className="topbar-more-menu" role="menu" aria-label="More actions">
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setDesktopMoreOpen(false);
                          setPeopleOpen({});
                        }}
                      >
                        <Icon name="users" size={15} />
                        <span>People</span>
                      </button>
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  className="topbar-button icon-only"
                  aria-label="Keyboard shortcuts"
                  title="Keyboard shortcuts (F1)"
                  onClick={() => setHelpOpen(true)}
                >
                  <Icon name="help" />
                </button>
              </div>
            </header>
              <input
                ref={importInputRef}
                type="file"
                accept=".md,.markdown,.opml,.xml,text/markdown,text/xml"
                aria-label="Import file"
                hidden
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  const target = importModeRef.current;
                  e.target.value = "";
                  if (file) void importFile(file, target);
                }}
              />
            <OutlineView
              key={session.id}
              store={session.store}
              outlineId={session.id}
              outlineTitle={title}
              commitRef={commitRef}
              focusRef={focusRef}
              reveal={pendingReveal?.outlineId === session.id ? pendingReveal : null}
              onRevealHandled={clearReveal}
              onFlushSave={flushLocal}
              onReminder={handleReminder}
              onRemoteMergeConflict={reportMergeConflict}
              readOnly={activeReadOnly}
              live={liveSession}
              onShareNode={activeRole === "owner" ? (nodeId) => void openNodeShare(nodeId) : undefined}
            />
          </>
        ) : (
          <div className="loading">Loading…</div>
        )}
      </main>
      <footer className="status" role="status" aria-live="polite">
        <span className="storage-status">
          {storageError
            ? `Storage error: ${storageError}`
            : status === "saving"
              ? "Saving…"
              : status === "error"
                ? "Save failed — retrying"
                : "Saved locally"}
        </span>
        {" · "}
        <span className="sync-status" data-testid="sync-status" title={syncStatus?.error ?? undefined}>
          {syncText}
        </span>
      </footer>
      {overlays}
    </div>
    </PeopleUiContext.Provider>
  );
}
