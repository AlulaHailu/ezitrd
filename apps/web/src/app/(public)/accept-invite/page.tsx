'use client';
import { Suspense } from 'react';
import { AuthFrame } from '../AuthFrame';
import { SetPasswordForm } from '../SetPasswordForm';

export default function AcceptInvitePage() {
  return (
    <AuthFrame>
      <Suspense>
        <SetPasswordForm
          endpoint="/api/auth/accept-invite"
          title="Welcome — choose your password"
          done="Your account is ready."
        />
      </Suspense>
    </AuthFrame>
  );
}
