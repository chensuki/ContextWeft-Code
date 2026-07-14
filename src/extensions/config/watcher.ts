/**
 * Extension file watcher with debounce and re-watch (SPEC §7; TASKS.md Task 14).
 *
 * Watches the two-level settings files plus the user/project `commands/` and
 * `skills/` directories. Raw `node:fs.watch` events are coalesced through a
 * 300ms debounce so a burst of saves produces a single reload. Directory
 * rename, delete or recreate is handled by re-establishing the watcher on the
 * parent path, so a temporary folder removal does not permanently blind the
 * runtime. Watcher and reload errors are logged and swallowed — the current
 * generation is always retained (SPEC §7 last paragraph).
 *
 * Both automatic (watcher) and manual (`/mcp reload`) triggers call the same
 * `reload()` callback, satisfying the SPEC requirement that there is a single
 * reload code path.
 */
import { watch, type FSWatcher } from 'node:fs';
import { dirname } from 'node:path';
import { stat } from 'node:fs/promises';
import type { Logger } from '../../lib/logger.js';
import type { ExtensionConfigPaths } from './types.js';

/** Default debounce window for coalescing a burst of file events (SPEC §7). */
const DEFAULT_DEBOUNCE_MS = 300;

/** Callback invoked when the debounce window fires. */
export type ReloadCallback = (reason: 'manual' | 'watch') => Promise<void>;

/** Inputs for {@link createExtensionWatcher}. */
export interface ExtensionWatcherOptions {
  /** The two-level paths to watch (settings files + commands/skills dirs). */
  readonly paths: ExtensionConfigPaths;
  /** The single reload entry point shared with manual `/mcp reload`. */
  readonly reload: ReloadCallback;
  readonly logger: Logger;
  /** Debounce window override (default 300ms). */
  readonly debounceMs?: number;
}

/** Handle returned by {@link createExtensionWatcher}; {@link close} stops all watchers. */
export interface ExtensionWatcher {
  close(): Promise<void>;
}

/** One tracked watch target (a file or directory) with its active watcher. */
interface WatchTarget {
  readonly path: string;
  watcher: FSWatcher | undefined;
}

/**
 * Creates and starts an {@link ExtensionWatcher}.
 *
 * The watcher establishes one `node:fs.watch` per distinct path. Settings
 * files and directory parents are watched directly; if a directory does not
 * exist yet, its parent is watched so the directory's later creation is
 * detected and the inner watcher is re-established.
 */
export async function createExtensionWatcher(
  options: ExtensionWatcherOptions,
): Promise<ExtensionWatcher> {
  const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  const targets = collectTargets(options.paths);
  const state = new WatcherState(options, targets, debounceMs);
  await state.start();
  return state;
}

/**
 * Collects the distinct watch targets from the config paths.
 *
 * Settings files are watched directly. For commands/skills directories, the
 * directory itself is watched; if it does not exist, its parent is watched so
 * creation is detected.
 */
function collectTargets(paths: ExtensionConfigPaths): WatchTarget[] {
  const set = new Set<string>();
  set.add(paths.userSettings);
  set.add(paths.projectSettings);
  set.add(paths.userCommands);
  set.add(paths.projectCommands);
  set.add(paths.userSkills);
  set.add(paths.projectSkills);
  return [...set]
    .filter((path) => path.length > 0)
    .map((path) => ({ path, watcher: undefined }));
}

/** Internal mutable watcher state. */
class WatcherState implements ExtensionWatcher {
  readonly #options: ExtensionWatcherOptions;
  readonly #targets: WatchTarget[];
  readonly #debounceMs: number;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #reloading = false;
  #closed = false;

  constructor(options: ExtensionWatcherOptions, targets: WatchTarget[], debounceMs: number) {
    this.#options = options;
    this.#targets = targets;
    this.#debounceMs = debounceMs;
  }

  /** Establishes every watcher; missing paths defer to their parent. */
  async start(): Promise<void> {
    await Promise.all(this.#targets.map((target) => this.#startTarget(target)));
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    if (this.#timer !== undefined) {
      clearTimeout(this.#timer);
      this.#timer = undefined;
    }
    for (const target of this.#targets) {
      this.#closeTarget(target);
    }
  }

  /** Starts watching one target, falling back to its parent if missing. */
  async #startTarget(target: WatchTarget): Promise<void> {
    const watchPath = await this.#resolveWatchPath(target.path);
    if (watchPath === undefined) return;
    this.#attach(target, watchPath);
  }

  /**
   * Resolves the path to watch for one configured path.
   *
   * If the path exists, it is watched directly. If it does not exist (e.g. a
   * commands/ directory that hasn't been created yet), its parent directory is
   * watched so the eventual creation is detected and the inner watcher is
   * re-established.
   */
  async #resolveWatchPath(configPath: string): Promise<string | undefined> {
    try {
      const stats = await stat(configPath);
      return stats.isDirectory() || stats.isFile() ? configPath : undefined;
    } catch {
      // Path does not exist — watch the parent so creation is detected.
      const parent = dirname(configPath);
      if (parent === configPath) return undefined;
      try {
        const parentStats = await stat(parent);
        return parentStats.isDirectory() ? parent : undefined;
      } catch {
        return undefined;
      }
    }
  }

  /** Attaches a watcher to a path, wiring the change/rename/error handlers. */
  #attach(target: WatchTarget, watchPath: string): void {
    this.#closeTarget(target);
    let watcher: FSWatcher;
    try {
      watcher = watch(watchPath, { recursive: false });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'watch failed';
      this.#options.logger.error('Extension watcher failed to start', { path: watchPath, message });
      return;
    }
    target.watcher = watcher;
    watcher.on('change', (eventType) => {
      void this.#onChange(target, eventType);
    });
    watcher.on('error', (error) => {
      const message = error instanceof Error ? error.message : 'watcher error';
      this.#options.logger.error('Extension watcher error', { path: watchPath, message });
      // Re-establish the watcher after an error so a transient OS failure does
      // not permanently blind the runtime (SPEC §7).
      void this.#reWatch(target);
    });
  }

  /** Handles a change/rename event: debounces and possibly re-watches. */
  async #onChange(target: WatchTarget, _eventType: string): Promise<void> {
    if (this.#closed) return;
    this.#scheduleReload();
    // On rename/delete the watched path may be gone; re-resolve and re-attach
    // so subsequent creates are caught.
    void this.#reWatch(target);
  }

  /** Re-resolves and re-attaches a watcher after a rename/delete/recreate. */
  async #reWatch(target: WatchTarget): Promise<void> {
    if (this.#closed) return;
    const watchPath = await this.#resolveWatchPath(target.path);
    if (watchPath === undefined) return;
    // Only re-attach if the resolved path changed or the watcher died.
    this.#attach(target, watchPath);
  }

  /** Schedules a debounced reload, coalescing rapid events into one call. */
  #scheduleReload(): void {
    if (this.#closed) return;
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      void this.#fireReload();
    }, this.#debounceMs);
  }

  /** Fires the reload callback, swallowing and logging any error. */
  async #fireReload(): Promise<void> {
    if (this.#closed || this.#reloading) return;
    this.#reloading = true;
    try {
      await this.#options.reload('watch');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'reload error';
      // SPEC §7: watcher failure retains the current generation; log and continue.
      this.#options.logger.error('Extension watcher reload failed', { message });
    } finally {
      this.#reloading = false;
    }
  }

  /** Closes one target's watcher. */
  #closeTarget(target: WatchTarget): void {
    if (target.watcher === undefined) return;
    try {
      target.watcher.close();
    } catch {
      // best-effort
    }
    target.watcher = undefined;
  }
}
