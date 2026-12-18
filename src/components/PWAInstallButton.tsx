import React, { useState } from 'react';
import { Download, Share, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  compact?: boolean;
  fullWidth?: boolean;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  compact = false,
  fullWidth = false,
}) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        title="Install PVFCS app"
        aria-label="Install PVFCS app"
        className={`inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#A70002] hover:bg-[#8B0002] text-white font-semibold transition-colors shrink-0 ${
          compact
            ? 'p-2 text-xs'
            : fullWidth
              ? 'w-full px-3 py-2 text-xs'
              : 'px-2.5 py-1.5 text-xs'
        }`}
      >
        <Download className="w-3.5 h-3.5 shrink-0" />
        {!compact && <span className="truncate">Install PVFCS</span>}
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          title="Add PVFCS to Home Screen"
          aria-label="Add PVFCS to Home Screen"
          className={`inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#A70002]/25 bg-[#A70002]/8 hover:bg-[#A70002]/15 text-[#A70002] font-semibold transition-colors shrink-0 ${
            compact
              ? 'p-2 text-xs'
              : fullWidth
                ? 'w-full px-3 py-2 text-xs'
                : 'px-2.5 py-1.5 text-xs'
          }`}
        >
          <Smartphone className="w-3.5 h-3.5 shrink-0" />
          {!compact && <span className="truncate">Add to Home</span>}
        </button>

        {showIOSGuide && (
          <div
            className="fixed inset-0 z-50 bg-slate-900/55 flex items-center justify-center p-4"
            onClick={() => setShowIOSGuide(false)}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="ios-install-title"
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm rounded-xl bg-white border border-slate-200 shadow-xl overflow-hidden"
            >
              <div className="bg-[#A70002] text-white px-4 py-2.5 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <img
                    src="/apple-touch-icon.png"
                    alt="PVFCS app icon"
                    className="w-7 h-7 rounded-md shrink-0"
                  />
                  <h3 id="ios-install-title" className="font-display font-bold text-sm tracking-wide truncate">
                    Install PVFCS on iPhone / iPad
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  aria-label="Close"
                  className="p-1 rounded-md text-white/85 hover:text-white hover:bg-white/15 shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="p-5 space-y-3 text-sm text-slate-700">
                <p className="flex items-start gap-2.5">
                  <span className="w-5 h-5 rounded-full bg-slate-100 text-slate-800 text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">
                    1
                  </span>
                  <span>
                    Tap the <strong className="inline-flex items-center gap-1 text-slate-900"><Share className="w-3.5 h-3.5" /> Share</strong> button in Safari&apos;s toolbar.
                  </span>
                </p>
                <p className="flex items-start gap-2.5">
                  <span className="w-5 h-5 rounded-full bg-slate-100 text-slate-800 text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">
                    2
                  </span>
                  <span>
                    Scroll down and tap <strong className="text-slate-900">Add to Home Screen</strong>, then tap <strong className="text-slate-900">Add</strong>.
                  </span>
                </p>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  className="mt-2 w-full rounded-lg bg-slate-100 hover:bg-slate-200 py-2 text-xs font-semibold text-slate-800 transition-colors"
                >
                  Got it
                </button>
              </div>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};
