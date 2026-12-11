import { execFile } from 'node:child_process';

// Holds something off for as long as a run is driven; calling the returned function lets it go.
export type KeepAwake = () => () => void;

// macOS: no idle sleep while a run is driven (a sleeping Mac cut two eval runs mid-gate, M2-17).
// -w ties caffeinate to this process, so it also ends if the process dies. Closing the lid still sleeps.
export const caffeinate: KeepAwake = () => {
  const child = execFile('caffeinate', ['-i', '-w', String(process.pid)], () => {
    // A missing caffeinate must never break a run.
  });
  return () => {
    child.kill();
  };
};
