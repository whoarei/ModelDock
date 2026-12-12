import { Boxes, type LucideIcon } from "lucide-react";
import { terminal, stateLabel } from "../types";
export function Badge({ state }: { state: string }) {
  return (
    <span
      className={
        "badge " +
        (state === "SUCCEEDED" || state === "ready" || state === "online"
          ? "success"
          : state === "FAILED" || state === "failed" || state === "invalid"
            ? "danger"
            : !terminal.has(state) &&
                [
                  "RUNNING",
                  "PREPARING",
                  "preparing",
                  "validating",
                  "CANCEL_REQUESTED",
                ].includes(state)
              ? "working"
              : "neutral")
      }
    >
      <i />
      {stateLabel[state] || state}
    </span>
  );
}
export function Empty({
  icon: Icon = Boxes,
  title,
  description,
  action,
}: {
  icon?: LucideIcon;
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="empty-state">
      <div className="empty-icon">
        <Icon size={29} />
      </div>
      <h3>{title}</h3>
      <p>{description}</p>
      {action}
    </div>
  );
}
