'use client';
import { Suspense } from 'react';
import { AuthFrame } from '../AuthFrame';
import { SetPasswordForm } from '../SetPasswordForm';

export default function ResetPasswordPage() {
  return (
    <AuthFrame>
      <Suspense>
        <SetPasswordForm
          endpoint="/api/auth/reset-password"
          title="Choose a new password"
          done="Your password has been changed. Other devices have been signed out."
        />
      </Suspense>
    </AuthFrame>
  );
}
