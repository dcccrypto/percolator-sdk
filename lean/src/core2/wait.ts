/** ms; an answer of the node that takes longer is none */
export const ANSWER_MS = 20_000;
/** What the node answers, or a throw after `ms`. A connection can stall for ever, and web3.js sets no limit: so every question to a node is waited for in here. */
export function inTime<T>(answer: Promise<T>, ms = ANSWER_MS, text = `the node has not answered for ${ms / 1000} seconds: read again`): Promise<T> {
  let t: ReturnType<typeof setTimeout>;
  return Promise.race([answer, new Promise<never>((_, no) => { t = setTimeout(() => no(new Error(text)), ms); })]).finally(() => clearTimeout(t));
}
