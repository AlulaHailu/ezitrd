'use client';
import { Suspense } from 'react';
import { AuthFrame } from '../AuthFrame';
import { SetPasswordForm } from '../SetPasswordForm';
import { t } from '@/lib/i18n';

export default function ResetPasswordPage() {
  return (
    <AuthFrame>
      <Suspense>
        <SetPasswordForm
          endpoint="/api/auth/reset-password"
          title={t('resetPassword.list.chooseANewPassword')}
          done={t('resetPassword.list.yourPasswordHasBeenChanged')}
        />
      </Suspense>
    </AuthFrame>
  );
}
