// The sign-in slice's code step says what the API's notice says: while part of the day's mail is spent, a code may not
// come (apps/api src/auth/code-limits.ts), and the page says so whatever the email.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';
import { createSignInSlice, type SignInSlice } from '../src/state/sign-in';

const auth = vi.hoisted(() => ({ emailOtp: { sendVerificationOtp: vi.fn() } }));
vi.mock('~/lib/auth-client', async (original) => ({ ...(await original<typeof import('../src/lib/auth-client')>()), authClient: auth }));

const NOTICE = 'If no code arrives within two minutes, email sign-in may be paused until 00:00 UTC.';

function signInStore() {
  return createStore<SignInSlice>()((set, get) => createSignInSlice(set as never, get as never, { router: {}, queryClient: {} } as never));
}

beforeEach(() => vi.clearAllMocks());

describe('asking for a code', () => {
  it('shows the API’s notice on the code step, and nothing when there is none', async () => {
    const store = signInStore();
    store.getState().editEmail('a@x.test');
    auth.emailOtp.sendVerificationOtp.mockResolvedValueOnce({ data: { success: true, notice: NOTICE }, error: null });
    await store.getState().startSignIn();
    expect(store.getState().signIn).toMatchObject({ step: 'code', notice: NOTICE });

    auth.emailOtp.sendVerificationOtp.mockResolvedValueOnce({ data: { success: true, notice: NOTICE }, error: null });
    await store.getState().resendCode();
    expect(store.getState().signIn.notice).toBe(`We sent a new code. ${NOTICE}`);

    auth.emailOtp.sendVerificationOtp.mockResolvedValueOnce({ data: { success: true }, error: null });
    await store.getState().resendCode();
    expect(store.getState().signIn.notice).toBe('We sent a new code.');
  });
});
