// Self-signup from the ezitrd.com landing page (D-17, D-147). D-152: no address field; the server makes an internal
// workspace code from the business name. The landing page checks the same rules in the browser
// for convenience; the server checks them again (and the reserved list, which only the server has).
import { z } from 'zod';
import { email } from './schemas';

/** Workspace address for NEW workspaces: 3-30 characters, a-z 0-9 "-", starts with a letter, no "--", no trailing
 *  "-". Stricter than SUBDOMAIN_RE (which older tenants created by hand may use). Same rule as migration 0020. */
export const NEW_WORKSPACE_RE = /^[a-z][a-z0-9-]{1,28}[a-z0-9]$/;

export const workspaceName = z
  .string()
  .trim()
  .toLowerCase()
  .refine((v) => NEW_WORKSPACE_RE.test(v) && !v.includes('--'), {
    message: 'Use 3 to 30 characters: lowercase letters, numbers and hyphens, starting with a letter.',
  });

export const SIGNUP_PLANS = ['trial', 'starter', 'business'] as const;
export type SignupPlan = (typeof SIGNUP_PLANS)[number];

export const signupSchema = z.object({
  business: z.string().trim().min(1, 'Enter your business name.').max(120),
  name: z.string().trim().min(1, 'Enter your name.').max(120),
  // "+251" and 9 digits, or empty.
  phone: z
    .string()
    .trim()
    .max(20)
    .refine((v) => v === '' || /^\+251[0-9]{9}$/.test(v), {
      message: 'Enter 9 digits, for example 911 234 567.',
    })
    .default(''),
  email,
  acceptedTerms: z.literal(true, { message: 'Tick the box to continue.' }),
  language: z.enum(['en', 'am']).default('en'),
  /** 'trial' = 30 days free (no payment); a plan code = pay first, the workspace opens after payment. */
  plan: z.enum(SIGNUP_PLANS).default('trial'),
  period: z.enum(['month', 'year']).default('month'),
  /** Honeypot: hidden on the page, people leave it empty. */
  website: z.string().max(200).optional(),
});
export type SignupInput = z.infer<typeof signupSchema>;

export const signupConfirmSchema = z.object({ token: z.string().min(10).max(200) });
