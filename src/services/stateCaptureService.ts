import type { ApplicationStateRecord, SectionId } from '../types/application';
import { saveApplicationState } from './localPersistenceService';

type SaveCallback = (saved: ApplicationStateRecord) => void | Promise<void>;
type ErrorCallback = (error: unknown) => void;

const FORM_DEBOUNCE_MS = 350;
const SCROLL_DEBOUNCE_MS = 180;

class StateCaptureService {
  private formTimer: ReturnType<typeof setTimeout> | null = null;
  private scrollTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingRecord: ApplicationStateRecord | null = null;
  private pendingOnSaved: SaveCallback | null = null;
  private pendingCreateSnapshot = false;
  private latestScrollSnapshot: {
    applicationId: string;
    sectionId: SectionId;
    scrollY: number;
  } | null = null;
  private pendingScrollGetLatest: (() => ApplicationStateRecord | null) | null = null;
  private pendingScrollOnCaptured: SaveCallback | null = null;
  private inFlightFlushPromise: Promise<ApplicationStateRecord | null> | null = null;
  private errorHandler: ErrorCallback | null = null;

  setErrorHandler(handler: ErrorCallback | null): void {
    this.errorHandler = handler;
  }

  private reportError(error: unknown): void {
    try {
      this.errorHandler?.(error);
    } catch {
      // Never allow an error callback to cause an unhandled rejection
    }
  }

  /**
   * Schedules a short-debounced durable write to IndexedDB so rapid typing never drops frames
   * while guaranteeing edits are committed promptly.
   */
  scheduleSave(
    record: ApplicationStateRecord,
    onSaved?: SaveCallback,
    options?: { immediate?: boolean; createInternalSnapshot?: boolean }
  ): void {
    // Never blend a scroll snapshot from another user's applicationId into this record
    if (this.latestScrollSnapshot && this.latestScrollSnapshot.applicationId !== record.id) {
      this.latestScrollSnapshot = null;
    }
    this.pendingRecord = this.applyLatestScroll(record);
    this.pendingOnSaved = onSaved ?? null;
    if (options?.createInternalSnapshot) {
      this.pendingCreateSnapshot = true;
    }

    if (options?.immediate) {
      void this.flushNow().catch((err) => this.reportError(err));
      return;
    }

    if (this.formTimer) {
      clearTimeout(this.formTimer);
    }

    this.formTimer = setTimeout(() => {
      void this.flushNow().catch((err) => this.reportError(err));
    }, FORM_DEBOUNCE_MS);
  }

  /**
   * Captures the user's current vertical scroll position for the active section
   * without racing against pending form saves, bumping localVersion so working-context
   * updates synchronize reliably even when form fields did not change.
   */
  scheduleScrollCapture(
    getLatestRecord: () => ApplicationStateRecord | null,
    sectionId: SectionId,
    scrollY: number,
    onCaptured?: SaveCallback
  ): void {
    const current = getLatestRecord();
    if (!current) return;

    const roundedY = Math.max(0, Math.round(scrollY));
    this.latestScrollSnapshot = {
      applicationId: current.id,
      sectionId,
      scrollY: roundedY,
    };
    this.pendingScrollGetLatest = getLatestRecord;
    this.pendingScrollOnCaptured = onCaptured ?? null;

    // Keep any queued form save aligned with the newest scroll position (only for same applicationId)
    if (this.pendingRecord && this.pendingRecord.id === current.id) {
      this.pendingRecord = this.applyLatestScroll(this.pendingRecord);
    }

    if (this.scrollTimer) {
      clearTimeout(this.scrollTimer);
    }

    this.scrollTimer = setTimeout(() => {
      void this.flushScrollCapture().catch((err) => this.reportError(err));
    }, SCROLL_DEBOUNCE_MS);
  }

  private async flushScrollCapture(): Promise<ApplicationStateRecord | null> {
    if (this.scrollTimer) {
      clearTimeout(this.scrollTimer);
      this.scrollTimer = null;
    }

    const getLatest = this.pendingScrollGetLatest;
    const onCaptured = this.pendingScrollOnCaptured;
    const snapshot = this.latestScrollSnapshot;

    this.pendingScrollGetLatest = null;
    this.pendingScrollOnCaptured = null;

    if (!snapshot || !getLatest) return null;

    // If a form/context save is already queued for the SAME application, applyLatestScroll updates it;
    // wait for flushNow to commit both atomically with the already-bumped localVersion.
    if (this.pendingRecord) {
      if (this.pendingRecord.id === snapshot.applicationId) {
        this.pendingRecord = this.applyLatestScroll(this.pendingRecord);
      }
      return null;
    }

    const latest = getLatest();
    if (!latest || latest.id !== snapshot.applicationId) return null;

    const prevSectionScroll = latest.workingContext.sectionScrollPositions[snapshot.sectionId] ?? 0;
    const isActiveSection = latest.workingContext.currentSection === snapshot.sectionId;
    const scrollChanged =
      prevSectionScroll !== snapshot.scrollY ||
      (isActiveSection && latest.workingContext.scrollPosition !== snapshot.scrollY);

    if (!scrollChanged) {
      return null;
    }

    const updatedBase = this.applyLatestScroll(latest);
    const updated: ApplicationStateRecord = {
      ...updatedBase,
      localVersion: latest.localVersion + 1,
      lastEditedAt: new Date().toISOString(),
      hasUnsyncedChanges: true,
    };

    const run = async (): Promise<ApplicationStateRecord | null> => {
      try {
        const saved = await saveApplicationState(updated);
        await onCaptured?.(saved);
        return saved;
      } catch (err) {
        this.reportError(err);
        return null;
      }
    };

    const promise = run();
    this.inFlightFlushPromise = promise;
    try {
      return await promise;
    } finally {
      if (this.inFlightFlushPromise === promise) {
        this.inFlightFlushPromise = null;
      }
    }
  }

  private applyLatestScroll(record: ApplicationStateRecord): ApplicationStateRecord {
    if (!this.latestScrollSnapshot || this.latestScrollSnapshot.applicationId !== record.id) {
      return record;
    }
    const { sectionId, scrollY } = this.latestScrollSnapshot;
    const isActiveSection = record.workingContext.currentSection === sectionId;

    return {
      ...record,
      workingContext: {
        ...record.workingContext,
        scrollPosition: isActiveSection ? scrollY : record.workingContext.scrollPosition,
        sectionScrollPositions: {
          ...record.workingContext.sectionScrollPositions,
          [sectionId]: scrollY,
        },
      },
    };
  }

  /**
   * Flushes any pending debounced write (including pending scroll capture and any in-flight flush)
   * immediately (used on section switch, blur, pagehide, visibilitychange, and pre-sync).
   */
  async flushNow(): Promise<ApplicationStateRecord | null> {
    if (this.inFlightFlushPromise) {
      await this.inFlightFlushPromise.catch(() => null);
    }

    if (this.formTimer) {
      clearTimeout(this.formTimer);
      this.formTimer = null;
    }

    if (!this.pendingRecord) {
      if (this.scrollTimer || this.pendingScrollGetLatest) {
        return this.flushScrollCapture();
      }
      return null;
    }

    if (this.scrollTimer) {
      clearTimeout(this.scrollTimer);
      this.scrollTimer = null;
      this.pendingScrollGetLatest = null;
      this.pendingScrollOnCaptured = null;
    }

    const recordToPersist = this.applyLatestScroll(this.pendingRecord);
    const callback = this.pendingOnSaved;
    const createSnapshot = this.pendingCreateSnapshot;

    this.pendingRecord = null;
    this.pendingOnSaved = null;
    this.pendingCreateSnapshot = false;

    const run = async (): Promise<ApplicationStateRecord | null> => {
      try {
        const saved = await saveApplicationState(recordToPersist, {
          createInternalSnapshot: createSnapshot,
        });
        await callback?.(saved);
        return saved;
      } catch (err) {
        this.reportError(err);
        return null;
      }
    };

    const promise = run();
    this.inFlightFlushPromise = promise;
    try {
      return await promise;
    } finally {
      if (this.inFlightFlushPromise === promise) {
        this.inFlightFlushPromise = null;
      }
    }
  }

  cancelAll(): void {
    if (this.formTimer) {
      clearTimeout(this.formTimer);
      this.formTimer = null;
    }
    if (this.scrollTimer) {
      clearTimeout(this.scrollTimer);
      this.scrollTimer = null;
    }
    this.pendingRecord = null;
    this.pendingOnSaved = null;
    this.pendingCreateSnapshot = false;
    this.latestScrollSnapshot = null;
    this.pendingScrollGetLatest = null;
    this.pendingScrollOnCaptured = null;
  }
}

export const stateCaptureService = new StateCaptureService();
