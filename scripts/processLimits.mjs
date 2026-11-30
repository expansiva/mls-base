// processLimits.mjs — the one output limit of the child processes whose output the build keeps in memory.
//
// `execFile`, `execFileSync` and `spawnSync` keep stdout/stderr in memory and kill the child at 1 MiB by default
// (`stdout maxBuffer length exceeded`). Some outputs grow with the number of files of the project: `git ls-tree -r HEAD`
// (1.9 MB in the 102047, rt346), `tsc --listFiles`, `git status --porcelain`, one line per CSS file. A limit that a
// project outgrows must not be the default of the runtime: every such call passes this constant, and an overflow is
// reported with the command and the limit (`bufferOverflowMessage`), never as a mute failure.

/** 64 MiB: ~30x the biggest output measured (git ls-tree of the 102047, 1.9 MB), and still bounded. */
export const PROCESS_MAX_BUFFER = 64 * 1024 * 1024;

/** True when a child process error is the output limit (spawnSync: `ENOBUFS`; execFile: `ERR_CHILD_PROCESS_STDIO_MAXBUFFER`). */
export function isBufferOverflow(error) {
  const code = error?.code;
  return code === 'ENOBUFS' || code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' || /maxBuffer/u.test(String(error?.message ?? ''));
}

/** The message that names the command that overflowed and the limit. */
export function bufferOverflowMessage(command) {
  return `\`${command}\` printed more than ${PROCESS_MAX_BUFFER} bytes (PROCESS_MAX_BUFFER, scripts/processLimits.mjs)`;
}
