interface LowBatteryDialogProps {
  battery: number;
  onDontShowAgain: () => void;
  onDismiss: () => void;
}

export default function LowBatteryDialog({ battery, onDontShowAgain, onDismiss }: LowBatteryDialogProps) {
  return (
    <div className="disclaimer-overlay">
      <div className="disclaimer-box">
        <h2 className="disclaimer-title">🔋 Low Battery</h2>
        <p className="disclaimer-body" style={{ textAlign: "center" }}>
          Your Switch is at <strong>{battery}%</strong> battery remaining.
        </p>
        <div className="clean-btn-row">
          <button
            className="disclaimer-btn"
            style={{ flex: 1, background: "#0066cc" }}
            onClick={onDontShowAgain}
          >
            Don&apos;t show again
          </button>
          <button
            className="disclaimer-btn clean-dismiss-btn"
            style={{ flex: 1 }}
            onClick={onDismiss}
          >
            Dismiss
          </button>
        </div>
      </div>
    </div>
  );
}