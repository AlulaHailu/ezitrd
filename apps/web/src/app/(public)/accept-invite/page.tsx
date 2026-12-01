'use client';
import { Suspense } from 'react';
import { AuthFrame } from '../AuthFrame';
import { SetPasswordForm } from '../SetPasswordForm';
import { t } from '@/lib/i18n';

export default function AcceptInvitePage() {
  return (
    <AuthFrame>
      <Suspense>
        <SetPasswordForm
          endpoint="/api/auth/accept-invite"
          title={t('acceptInvite.list.welcomeChooseYourPassword')}
          done={t('acceptInvite.list.yourAccountIsReady')}
        />
      </Suspense>
    </AuthFrame>
  );
}
