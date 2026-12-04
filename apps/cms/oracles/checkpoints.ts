/**
 * The driver and checkpoint mechanics the CMS's oracles share: run each step of a driver and observe its answer or what
 * it threw, read a checkpoint back, compare it whole, and declare a property's histories.
 */
import { type ConstructedHistory, differs, type Observation, pass } from '@tanstack/oracles';
import type fc from 'fast-check';

type Observe = (checkpoint: string, value: unknown) => void;

/** Observes what `run` returns at `checkpoint`, or what it threw, so one failing step leaves the others observed. */
export const stepper = (observe: Observe) => (checkpoint: string, run: () => unknown) => {
  try {
    observe(checkpoint, run());
  } catch (error) {
    observe(checkpoint, { threw: String(error) });
  }
};

/** The value observed at `checkpoint`. */
export const seen = (trace: readonly Observation[], checkpoint: string) => trace.find((o) => o.checkpoint === checkpoint)?.value;

/** A check that the value observed at `checkpoint` is the expected one, whole. */
export const whole =
  <E>(checkpoint: keyof E & string, law: string) =>
  (_plan: unknown, trace: readonly Observation[], expected: E) =>
    differs(checkpoint, law, seen(trace, checkpoint), expected[checkpoint]) ?? pass;

/** Replaces one checkpoint's value: a calibration's wrong answer. */
export const replaced = (checkpoint: string, value: (v: unknown) => unknown) => (trace: readonly Observation[]) =>
  trace.map((o) => (o.checkpoint === checkpoint ? { ...o, value: value(o.value) } : o));

/**
 * A property's histories: the `required` states, each entered by its constructed history, and the rest of `all`
 * counted. `test` runs 100 per seed; a nightly run scales it with ORACLE_RUNS_MULTIPLIER.
 */
export const histories =
  <H, S extends string>(arbitrary: fc.Arbitrary<H>, all: readonly S[], build: Record<S, (h: H) => H>) =>
  (required: readonly S[]) => ({
    arbitrary,
    runs: 100,
    fixedSeeds: [20261203],
    states: required,
    measured: all.filter((s) => !required.includes(s)),
    constructed: required.map((s): ConstructedHistory<H> => ({ name: s, enters: [s], build: build[s] })),
  });
