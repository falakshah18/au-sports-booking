import { ShieldCheck } from 'lucide-react';
import { Button, Sheet } from '@/components/ui';
import { SUPER_ADMIN_POWERS } from './roleCopy';

/** Granting Super admin asks once more, naming what they will be able to change. */
export function SuperAdminConfirm({
  who,
  confirmLabel,
  loading,
  onConfirm,
  onCancel,
}: {
  who: string;
  confirmLabel: string;
  loading?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Sheet
      open
      onClose={onCancel}
      role="alertdialog"
      size="sm"
      title={`Make ${who} a Super admin?`}
      footer={
        <>
          <Button leadingIcon={ShieldCheck} loading={loading} onClick={onConfirm}>
            {confirmLabel}
          </Button>
          <Button variant="secondary" onClick={onCancel}>
            Go back
          </Button>
        </>
      }
    >
      <p className="text-ink">
        They will be able to change {SUPER_ADMIN_POWERS}. Only give this to people who run the
        sports office.
      </p>
    </Sheet>
  );
}
