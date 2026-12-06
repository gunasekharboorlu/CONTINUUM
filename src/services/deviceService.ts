import type { CloudErrorKind, DeviceInfo } from '../types/application';
import { getCurrentDeviceInfo } from '../utils/device';
import {
  getStoredDevices,
  replaceStoredDevicesForUser,
  saveLocalDevice,
} from './localPersistenceService';
import {
  classifySupabaseError,
  ensureAuthenticatedSession,
  getSupabaseClient,
  isSupabaseConfigured,
} from './supabaseClient';

export interface CloudDeviceRow {
  user_id?: string;
  device_id: string;
  device_name: string;
  browser: string;
  os: string;
  device_type: 'desktop' | 'tablet' | 'mobile';
  last_active_at: string;
  last_synced_at: string | null;
  revoked: boolean;
}

export interface DeviceRegistrationResult {
  devices: DeviceInfo[];
  currentDeviceRevoked: boolean;
  error: string | null;
  errorKind?: CloudErrorKind | null;
}

export interface DeviceServiceTransport {
  isConfigured(): boolean;
  isOnline(): boolean;
  fetchCurrentDeviceRevocation(
    userId: string,
    deviceId: string
  ): Promise<{ revoked: boolean | null; error: string | null; errorKind?: CloudErrorKind | null }>;
  upsertDevice(payload: {
    user_id: string;
    device_id: string;
    device_name: string;
    browser: string;
    os: string;
    device_type: 'desktop' | 'tablet' | 'mobile';
    last_active_at: string;
    last_synced_at: string | null;
    revoked: boolean;
  }): Promise<{ error: string | null; errorKind?: CloudErrorKind | null }>;
  listDevices(
    userId: string
  ): Promise<{ rows: CloudDeviceRow[] | null; error: string | null; errorKind?: CloudErrorKind | null }>;
  revokeDevice(
    userId: string,
    deviceId: string
  ): Promise<{ error: string | null; errorKind?: CloudErrorKind | null }>;
}

export const defaultSupabaseDeviceTransport: DeviceServiceTransport = {
  isConfigured: () => isSupabaseConfigured && getSupabaseClient() !== null,
  isOnline: () => (typeof navigator === 'undefined' ? true : navigator.onLine),

  async fetchCurrentDeviceRevocation(userId: string, deviceId: string) {
    const supabase = getSupabaseClient();
    if (!supabase) {
      return { revoked: null, error: 'Supabase client is not configured.', errorKind: 'unknown' };
    }

    const sessionCheck = await ensureAuthenticatedSession(userId);
    if (!sessionCheck.ok || !sessionCheck.userId) {
      return {
        revoked: null,
        error: sessionCheck.error ?? 'Authentication session is not ready.',
        errorKind: sessionCheck.errorKind ?? 'auth',
      };
    }

    const { data, error } = await supabase
      .from('user_devices')
      .select('revoked')
      .eq('user_id', sessionCheck.userId)
      .eq('device_id', deviceId)
      .maybeSingle<{ revoked: boolean }>();

    if (error) {
      return {
        revoked: null,
        error: error.message,
        errorKind: classifySupabaseError(error),
      };
    }
    return { revoked: data ? Boolean(data.revoked) : false, error: null, errorKind: null };
  },

  async upsertDevice(payload) {
    const supabase = getSupabaseClient();
    if (!supabase) {
      return { error: 'Supabase client is not configured.', errorKind: 'unknown' };
    }

    const sessionCheck = await ensureAuthenticatedSession(payload.user_id);
    if (!sessionCheck.ok || !sessionCheck.userId) {
      return {
        error: sessionCheck.error ?? 'Authentication session is not ready.',
        errorKind: sessionCheck.errorKind ?? 'auth',
      };
    }

    const { error } = await supabase
      .from('user_devices')
      .upsert(
        {
          ...payload,
          user_id: sessionCheck.userId,
        },
        { onConflict: 'user_id,device_id' }
      );

    return {
      error: error ? error.message : null,
      errorKind: error ? classifySupabaseError(error) : null,
    };
  },

  async listDevices(userId: string) {
    const supabase = getSupabaseClient();
    if (!supabase) {
      return { rows: null, error: 'Supabase client is not configured.', errorKind: 'unknown' };
    }

    const sessionCheck = await ensureAuthenticatedSession(userId);
    if (!sessionCheck.ok || !sessionCheck.userId) {
      return {
        rows: null,
        error: sessionCheck.error ?? 'Authentication session is not ready.',
        errorKind: sessionCheck.errorKind ?? 'auth',
      };
    }

    const { data, error } = await supabase
      .from('user_devices')
      .select('*')
      .eq('user_id', sessionCheck.userId)
      .order('last_active_at', { ascending: false })
      .returns<CloudDeviceRow[]>();

    if (error) {
      return {
        rows: null,
        error: error.message,
        errorKind: classifySupabaseError(error),
      };
    }

    // Defensive ownership filter ensuring no foreign device row can ever surface
    const ownedRows = (data ?? []).filter(
      (row) => !row.user_id || row.user_id === sessionCheck.userId
    );
    return { rows: ownedRows, error: null, errorKind: null };
  },

  async revokeDevice(userId: string, deviceId: string) {
    const supabase = getSupabaseClient();
    if (!supabase) {
      return { error: 'Supabase client is not configured.', errorKind: 'unknown' };
    }

    const sessionCheck = await ensureAuthenticatedSession(userId);
    if (!sessionCheck.ok || !sessionCheck.userId) {
      return {
        error: sessionCheck.error ?? 'Authentication session is not ready.',
        errorKind: sessionCheck.errorKind ?? 'auth',
      };
    }

    const { error } = await supabase
      .from('user_devices')
      .update({
        revoked: true,
        revoked_at: new Date().toISOString(),
      })
      .eq('user_id', sessionCheck.userId)
      .eq('device_id', deviceId);

    return {
      error: error ? error.message : null,
      errorKind: error ? classifySupabaseError(error) : null,
    };
  },
};

function mapCloudDevices(
  rows: CloudDeviceRow[],
  currentDeviceId: string,
  userId: string
): DeviceInfo[] {
  return rows
    .filter((row) => !row.user_id || row.user_id === userId)
    .map((row) => ({
      deviceId: row.device_id,
      userId,
      deviceName: row.device_name,
      browser: row.browser,
      os: row.os,
      deviceType: row.device_type ?? 'desktop',
      lastActiveAt: row.last_active_at,
      lastSyncedAt: row.last_synced_at,
      isCurrentDevice: row.device_id === currentDeviceId,
      revoked: Boolean(row.revoked),
    }));
}

export async function registerAndLoadDevices(
  userId: string | null,
  lastSyncedAt: string | null,
  transport: DeviceServiceTransport = defaultSupabaseDeviceTransport
): Promise<DeviceRegistrationResult> {
  const current: DeviceInfo = {
    ...getCurrentDeviceInfo(lastSyncedAt),
    userId,
  };
  await saveLocalDevice(current, userId);

  if (!transport.isConfigured() || !userId || !transport.isOnline()) {
    const cached = userId ? await getStoredDevices(userId) : [];
    return {
      devices: cached.length > 0 ? cached : [current],
      currentDeviceRevoked: false,
      error: null,
      errorKind: null,
    };
  }

  try {
    // 1. Check whether this device was already revoked before upserting.
    // Never upsert revoked: false if the check failed or the device is revoked.
    const revocationCheck = await transport.fetchCurrentDeviceRevocation(
      userId,
      current.deviceId
    );
    if (revocationCheck.error) {
      const cached = await getStoredDevices(userId);
      return {
        devices: cached.length > 0 ? cached : [current],
        currentDeviceRevoked: false,
        error: revocationCheck.error,
        errorKind:
          revocationCheck.errorKind ?? classifySupabaseError({ message: revocationCheck.error }),
      };
    }

    if (revocationCheck.revoked) {
      const revokedLocal: DeviceInfo = { ...current, revoked: true };
      await saveLocalDevice(revokedLocal, userId);
      const listRes = await transport.listDevices(userId);
      const mapped = listRes.rows
        ? mapCloudDevices(listRes.rows, current.deviceId, userId)
        : [revokedLocal];
      if (listRes.rows) {
        await replaceStoredDevicesForUser(userId, mapped);
      }
      return {
        devices: mapped,
        currentDeviceRevoked: true,
        error: listRes.error,
        errorKind: listRes.error
          ? (listRes.errorKind ?? classifySupabaseError({ message: listRes.error }))
          : null,
      };
    }

    // 2. Register or update heartbeat for non-revoked device, checking upsert error strictly
    const upsertRes = await transport.upsertDevice({
      user_id: userId,
      device_id: current.deviceId,
      device_name: current.deviceName,
      browser: current.browser,
      os: current.os,
      device_type: current.deviceType,
      last_active_at: current.lastActiveAt,
      last_synced_at: lastSyncedAt,
      revoked: false,
    });

    if (upsertRes.error) {
      const cached = await getStoredDevices(userId);
      return {
        devices: cached.length > 0 ? cached : [current],
        currentDeviceRevoked: false,
        error: upsertRes.error,
        errorKind: upsertRes.errorKind ?? classifySupabaseError({ message: upsertRes.error }),
      };
    }

    // 3. Load all devices for the account, checking select error strictly
    const listRes = await transport.listDevices(userId);
    if (listRes.error || !listRes.rows) {
      const cached = await getStoredDevices(userId);
      const errMsg = listRes.error ?? 'Failed to load registered devices.';
      return {
        devices: cached.length > 0 ? cached : [current],
        currentDeviceRevoked: false,
        error: errMsg,
        errorKind: listRes.errorKind ?? classifySupabaseError({ message: errMsg }),
      };
    }

    const mapped = mapCloudDevices(listRes.rows, current.deviceId, userId);
    await replaceStoredDevicesForUser(userId, mapped);

    const currentEntry = mapped.find((d) => d.isCurrentDevice);
    const currentDeviceRevoked = Boolean(currentEntry?.revoked);

    return {
      devices: mapped,
      currentDeviceRevoked,
      error: null,
      errorKind: null,
    };
  } catch (err) {
    const cached = await getStoredDevices(userId);
    return {
      devices: cached.length > 0 ? cached : [current],
      currentDeviceRevoked: false,
      error: err instanceof Error ? err.message : 'Unable to register device.',
      errorKind: classifySupabaseError(err),
    };
  }
}

export async function revokeDeviceSession(
  userId: string | null,
  deviceId: string,
  transport: DeviceServiceTransport = defaultSupabaseDeviceTransport
): Promise<{ ok: boolean; error?: string; errorKind?: CloudErrorKind | null }> {
  if (!transport.isConfigured() || !userId) {
    return {
      ok: false,
      error: 'Cloud device revocation requires an active signed-in cloud account.',
      errorKind: 'auth',
    };
  }

  const { error, errorKind } = await transport.revokeDevice(userId, deviceId);
  if (error) {
    return {
      ok: false,
      error,
      errorKind: errorKind ?? classifySupabaseError({ message: error }),
    };
  }
  return { ok: true, errorKind: null };
}
