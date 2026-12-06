import { AlertCircle, Check, Clock, Loader2, RefreshCw, WifiOff } from 'lucide-react';
import type { SimpleSyncIndicator } from '../types/application';

interface StatusIndicatorProps {
  status: SimpleSyncIndicator;
  inverted?: boolean;
}

export function StatusIndicator({ status, inverted = false }: StatusIndicatorProps) {
  const baseTone = inverted ? 'text-[#E4E4E7]' : 'text-[#27272A]';
  const strongTone = inverted ? 'text-white font-semibold' : 'text-[#0B0B0C] font-semibold';
  const mutedTone = inverted ? 'text-[#B5B5BA]' : 'text-[#52525B]';

  if (status === 'Offline') {
    return (
      <span
        className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap shrink-0 ${mutedTone}`}
        aria-live="polite"
      >
        <WifiOff className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>Offline</span>
      </span>
    );
  }

  if (status === 'Saving...') {
    return (
      <span
        className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap shrink-0 ${mutedTone}`}
        aria-live="polite"
      >
        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
        <span>Saving...</span>
      </span>
    );
  }

  if (status === 'Syncing') {
    return (
      <span
        className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap shrink-0 ${baseTone}`}
        aria-live="polite"
      >
        <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
        <span>Syncing</span>
      </span>
    );
  }

  if (status === 'Sync error') {
    return (
      <span
        className={`inline-flex items-center gap-1.5 text-xs whitespace-nowrap shrink-0 ${strongTone}`}
        aria-live="polite"
      >
        <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>Sync failed</span>
      </span>
    );
  }

  if (status === 'Saved locally') {
    return (
      <span
        className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap shrink-0 ${baseTone}`}
        aria-live="polite"
      >
        <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>Saved locally</span>
      </span>
    );
  }

  return (
    <span
      className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap shrink-0 ${baseTone}`}
      aria-live="polite"
    >
      <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      <span>Saved</span>
    </span>
  );
}
