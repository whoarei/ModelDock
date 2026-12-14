import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useState } from "react";

export default function WindowControls({
  onError,
}: {
  onError: (error: unknown) => void;
}) {
  const [win] = useState(getCurrentWindow);
  const [maximized, setMaximized] = useState(false);

  // The OS can also resize the window via double-click, snapping or Win+Arrow.
  useEffect(() => {
    let disposed = false;
    let frame = 0;
    const sync = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        win
          .isMaximized()
          .then((value) => {
            if (!disposed) setMaximized(value);
          })
          .catch(onError);
      });
    };
    sync();
    window.addEventListener("resize", sync);
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", sync);
    };
  }, [win]);

  return (
    <div
      className="window-controls"
      role="group"
      aria-label="窗口控制"
      data-tauri-drag-region="false"
    >
      <button
        type="button"
        title="最小化"
        aria-label="最小化"
        onClick={() => win.minimize().catch(onError)}
      >
        <svg viewBox="0 0 12 12" aria-hidden="true">
          <path d="M1 6.5h10" />
        </svg>
      </button>
      <button
        type="button"
        title={maximized ? "还原" : "最大化"}
        aria-label={maximized ? "还原" : "最大化"}
        onClick={() =>
          win
            .toggleMaximize()
            .then(() => win.isMaximized())
            .then(setMaximized)
            .catch(onError)
        }
      >
        <svg viewBox="0 0 12 12" aria-hidden="true">
          {maximized ? (
            <path d="M3.5 3.5v-2h7v7h-2m-7-5h7v7h-7z" />
          ) : (
            <rect x="1.5" y="1.5" width="9" height="9" rx="1" />
          )}
        </svg>
      </button>
      <button
        type="button"
        className="window-close"
        title="关闭窗口"
        aria-label="关闭窗口"
        onClick={() => win.close().catch(onError)}
      >
        <svg viewBox="0 0 12 12" aria-hidden="true">
          <path d="m1.5 1.5 9 9m0-9-9 9" />
        </svg>
      </button>
    </div>
  );
}
