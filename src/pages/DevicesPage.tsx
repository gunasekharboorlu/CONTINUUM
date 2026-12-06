import { Laptop, Smartphone, Tablet } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { isSupabaseConfigured } from '../services/supabaseClient';
import { useApplicationStore } from '../stores/useApplicationStore';
import type { DeviceInfo } from '../types/application';
import { formatRelativeTime, formatTimestamp } from '../utils/format';

function DeviceIcon({ type }: { type: DeviceInfo['deviceType'] }) {
  if (type === 'mobile') {
    return <Smartphone className="w-5 h-5 text-white" aria-hidden="true" />;
  }
  if (type === 'tablet') {
    return <Tablet className="w-5 h-5 text-white" aria-hidden="true" />;
  }
  return <Laptop className="w-5 h-5 text-white" aria-hidden="true" />;
}

export function DevicesPage() {
  const devices = useApplicationStore((s) => s.devices);
  const isLoadingDevices = useApplicationStore((s) => s.isLoadingDevices);
  const deviceError = useApplicationStore((s) => s.deviceError);
  const authUser = useApplicationStore((s) => s.authUser);
  const isOnline = useApplicationStore((s) => s.isOnline);
  const isHydrated = useApplicationStore((s) => s.isHydrated);
  const isHydrating = useApplicationStore((s) => s.isHydrating);
  const refreshDevices = useApplicationStore((s) => s.refreshDevices);
  const revokeDevice = useApplicationStore((s) => s.revokeDevice);

  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const revokingRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isHydrated || isHydrating) return;
    void refreshDevices();
  }, [isHydrated, isHydrating, authUser?.id, refreshDevices]);

  const handleRevoke = async (deviceId: string) => {
    if (revokingRef.current) return;
    revokingRef.current = deviceId;
    setRevokingId(deviceId);
    setError(null);
    try {
      const res = await revokeDevice(deviceId);
      if (!res.ok && res.error) {
        setError(res.error);
      }
    } finally {
      revokingRef.current = null;
      setRevokingId(null);
    }
  };

  const displayError = error ?? deviceError;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-xl sm:text-2xl font-bold tracking-tight text-[#111113]">
          Devices
        </h1>
        <p className="mt-1 text-sm text-[#4A4A4F]">
          Browsers and devices associated with your student application session.
        </p>
      </div>

      {displayError && (
        <div
          className="surface-matte-black rounded-xl border border-black px-4 py-3 text-sm text-[#F4F4F5]"
          role="alert"
        >
          {displayError}
        </div>
      )}

      <div className="surface-paper rounded-xl overflow-hidden">
        <div className="surface-silver border-x-0 border-t-0 px-5 sm:px-6 py-3.5 flex items-center justify-between">
          <h2 className="text-xs font-semibold text-[#27272A]">
            Active and Registered Devices
          </h2>
          <span className="font-mono text-xs font-medium text-[#3F3F46] tabular-nums">
            {devices.length} {devices.length === 1 ? 'device' : 'devices'}
          </span>
        </div>

        {isLoadingDevices && devices.length === 0 ? (
          <div className="p-8 text-center text-sm text-[#59595E]">
            Loading devices...
          </div>
        ) : (
          <ul className="divide-y divide-[#E2E1DC]">
            {devices.map((device) => {
              const syncText = device.revoked
                ? 'Session revoked'
                : !isSupabaseConfigured || !authUser
                  ? 'Local storage only'
                  : !isOnline && device.isCurrentDevice
                    ? 'Offline'
                    : device.lastSyncedAt
                      ? `Last synced ${formatRelativeTime(device.lastSyncedAt)}`
                      : 'Pending cloud sync';

              return (
                <li
                  key={device.deviceId}
                  className="px-5 sm:px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                >
                  <div className="flex items-start gap-3.5 min-w-0">
                    <div className="surface-folder w-10 h-10 rounded-lg flex items-center justify-center shrink-0 mt-0.5">
                      <DeviceIcon type={device.deviceType} />
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                        <p className="text-sm font-semibold text-[#111113]">
                          {device.deviceName}
                        </p>
                        {device.isCurrentDevice && (
                          <span className="font-mono text-[11px] font-semibold text-[#111113] underline underline-offset-4">
                            Current device
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#59595E] mt-1">
                        <span>
                          Last active {formatTimestamp(device.lastActiveAt)}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span
                          className={
                            device.revoked ? 'text-[#111113] font-semibold' : 'text-[#4A4A4F]'
                          }
                        >
                          {syncText}
                        </span>
                      </div>
                    </div>
                  </div>

                  {isSupabaseConfigured && authUser && !device.revoked && (
                    <button
                      type="button"
                      disabled={revokingId === device.deviceId}
                      onClick={() => void handleRevoke(device.deviceId)}
                      className="btn-white self-start sm:self-center rounded-lg px-3.5 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0"
                    >
                      {revokingId === device.deviceId
                        ? 'Revoking...'
                        : device.isCurrentDevice
                          ? 'Sign out device'
                          : 'Revoke session'}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {(!isSupabaseConfigured || !authUser) && (
        <p className="text-xs text-[#59595E] leading-relaxed">
          {isSupabaseConfigured
            ? 'Log in to view and manage other devices signed in to your account.'
            : 'This portal is currently operating with local browser storage. Connect a Supabase account configuration to register multiple devices.'}
        </p>
      )}
    </div>
  );
}
