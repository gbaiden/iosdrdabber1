import { useState } from "react";
import { downloadAndInstall } from "../services/update";

interface Props {
  versionName: string;
  changelog: string;
  apkUrl: string;
  onDismiss: () => void;
}

export default function UpdateDialog({ versionName, changelog, apkUrl, onDismiss }: Props) {
  const [downloading, setDownloading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [total, setTotal] = useState(0);

  const handleUpdate = async () => {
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
    <div className="disclaimer-overlay">
      <div className="disclaimer-box">
        <h2 className="disclaimer-title">Update Available</h2>
        <p className="disclaimer-body">
          Version <strong>{versionName}</strong> is ready to install.
        </p>
        <div className="disclaimer-body" style={{
          background: "rgba(255,255,255,0.05)",
          borderRadius: 8,
          padding: "10px 14px",
          margin: "10px 0",
          maxHeight: 200,
          overflowY: "auto",
          whiteSpace: "pre-line",
          fontSize: 13,
          lineHeight: 1.5,
        }}>
          {changelog}
        </div>
        {downloading && (
          <div style={{ margin: "10px 0" }}>
            <div style={{
              height: 6,
              background: "rgba(255,255,255,0.1)",
              borderRadius: 3,
              overflow: "hidden",
            }}>
              <div style={{
                width: `${pct}%`,
                height: "100%",
                background: "linear-gradient(90deg, #4CAF50, #81C784)",
                borderRadius: 3,
                transition: "width 0.2s",
              }} />
            </div>
            <p style={{ fontSize: 12, margin: "6px 0 0", opacity: 0.7 }}>
              Downloading... {pct}%
            </p>
          </div>
        )}
        <div className="clean-btn-row">
          <button className="disclaimer-btn" onClick={handleUpdate} disabled={downloading}>
            {downloading ? "Downloading..." : "Update"}
          </button>
          <button className="disclaimer-btn clean-dismiss-btn" onClick={onDismiss} disabled={downloading}>
            Later
          </button>
        </div>
      </div>
    </div>
  );
}

