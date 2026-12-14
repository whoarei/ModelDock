import { execFileSync } from "node:child_process";

// Piped output alone doesn't suppress Windows Terminal for console helpers.
export function runTool(program, args, options = {}) {
  return execFileSync(program, args, { ...options, windowsHide: true });
}
