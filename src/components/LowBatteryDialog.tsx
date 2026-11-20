import Dialog from "./Dialog";
import { IconBatteryLow } from "./Icons";

interface LowBatteryDialogProps {
  battery: number;
  onDontShowAgain: () => void;
  onDismiss: () => void;
}

export default function LowBatteryDialog({ battery, onDontShowAgain, onDismiss }: LowBatteryDialogProps) {
  return (
    <Dialog
      title={<><IconBatteryLow />Low battery</>}
      onClose={onDismiss}
      actions={<>
        <button className="btn btn-primary" onClick={onDismiss}>OK</button>
        <button className="btn btn-secondary" onClick={onDontShowAgain}>Don&apos;t show again</button>
      </>}
    >
      <p className="dialog-body">
        Your Switch is at <strong>{battery}%</strong> battery remaining.
      </p>
    </Dialog>
  );
}
