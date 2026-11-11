import { useState } from "react";
import Dialog from "./Dialog";
import { downloadAndInstall, openUpdateDownload } from "../services/update";

interface Props {
  versionName: string;
  changelog: string;
  apkUrl: string;
  /** Linux flatpak: the button opens the download instead of installing. */
  manual?: boolean;
  onDismiss: () => void;
}

export default function UpdateDialog({ versionName, changelog, apkUrl, manual, onDismiss }: Props) {
  const [downloading, setDownloading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [total, setTotal] = useState(0);

  const handleUpdate = async () => {
    if (manual) {
      try { await openUpdateDownload(apkUrl); } catch { /* ignore */ }
      onDismiss();
      return;
    }
    setDownloading(true);
    try {
      await downloadAndInstall(apkUrl, (downloaded, totalSize) => {
        setProgress(downloaded);
        setTotal(totalSize);
      });
      onDismiss();
    } catch {
      setDownloading(false);
    }
  };

  const pct = total > 0 ? Math.round((progress / total) * 100) : 0;

  return (
    <Dialog
      title="Update available"
      onClose={downloading ? undefined : onDismiss}
      keepOnBackdrop
      actions={<>
        <button className="btn btn-primary" onClick={handleUpdate} disabled={downloading}>
          {downloading ? "Downloading\u2026" : manual ? "Download" : "Update"}
        </button>
        <button className="btn btn-secondary" onClick={onDismiss} disabled={downloading}>
          Later
        </button>
      </>}
    >
      <p className="dialog-body">
        Version <strong>{versionName}</strong> is ready to install.
      </p>
      {manual && (
        <p className="dialog-body dialog-note">
          Download the new .flatpak and install it the same way as before. Your settings carry over.
        </p>
      )}
      <div className="dialog-scroll">{changelog}</div>
      {downloading && (
        <div className="dialog-progress" aria-live="polite">
          <div className="profiles-loading-bar-track">
            <div className="profiles-loading-bar-fill" style={{ width: `${pct}%` }} />
          </div>
          <div className="profiles-loading-count">Downloading{"\u2026"} {pct}%</div>
        </div>
      )}
    </Dialog>
  );
}
