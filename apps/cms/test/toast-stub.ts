/**
 * sonner as a store test that mocks it with this module sees it (`vi.mock('sonner', () => import('./toast-stub'))`):
 * each toast asked for, with its Undo.
 */
export const toasts: { message: string; undo: () => void }[] = [];

/** A toast with an action, kept in `toasts`. */
export const toast = (message: string, opts: { action: { onClick: () => void } }) => toasts.push({ message, undo: opts.action.onClick });
