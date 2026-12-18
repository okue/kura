// Run the kura command in-process and collect what it printed.

import { io } from "../src/cli.ts";

/** [exit code, standard output, standard error] of fn. */
export async function capture(fn: () => Promise<number>): Promise<[number, string, string]> {
  let out = "";
  let err = "";
  const saved = { ...io };
  io.out = (s) => {
    out += s;
  };
  io.err = (s) => {
    err += s;
  };
  try {
    return [await fn(), out, err];
  } finally {
    Object.assign(io, saved);
  }
}
