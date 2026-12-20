import { Check, Copy, Download, Share2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useSession } from '@/auth/useSession';
import { Wordmark } from '@/components/brand/Wordmark';
import { Button, Sheet, useToast, type ButtonSize, type ButtonVariant } from '@/components/ui';
import {
  inviteCardAlt,
  inviteCardModel,
  inviteMessage,
  renderInviteCard,
  type InviteBooking,
  type InviteCardModel,
} from './inviteCard';
import { canShare, copyText, downloadFile, shareInvite } from './invite';

export interface InviteFriendsButtonProps {
  booking: InviteBooking;
  variant?: ButtonVariant;
  size?: ButtonSize;
  fullWidth?: boolean;
  className?: string;
}

/**
 * "Invite friends" opens a share card (like music apps do): a picture with the sport, court, day
 * and time, plus a ready-made message ending in the invite link (chat apps show the server's
 * preview picture for it, ADR-018). One booking takes the whole court, so friends just come
 * along; there is nothing for them to book.
 */
export function InviteFriendsButton({
  booking,
  variant = 'soft',
  size = 'md',
  fullWidth,
  className,
}: InviteFriendsButtonProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant={variant}
        size={size}
        fullWidth={fullWidth}
        leadingIcon={Share2}
        onClick={() => setOpen(true)}
        className={className}
      >
        Invite friends
      </Button>
      {open && <InviteSheet booking={booking} onClose={() => setOpen(false)} />}
    </>
  );
}

function InviteSheet({ booking, onClose }: { booking: InviteBooking; onClose: () => void }) {
  const { me } = useSession();
  const toast = useToast();
  const model = inviteCardModel(booking, me?.full_name);
  const message = inviteMessage(model);
  const shareable = canShare();
  // The picture is drawn as soon as the sheet opens, so "Share" can open the share sheet straight
  // from the tap (browsers refuse share() once the tap is too far in the past).
  const [file, setFile] = useState<File | null | undefined>(undefined);
  const [copied, setCopied] = useState(false);

  const { sport, court, day, time, host, link } = model;
  useEffect(() => {
    let active = true;
    renderInviteCard({ sport, court, day, time, host, link }).then(
      (picture) => active && setFile(picture),
      () => active && setFile(null),
    );
    return () => {
      active = false;
    };
  }, [sport, court, day, time, host, link]);

  const drawing = file === undefined;

  async function share() {
    const result = await shareInvite({
      title: `${sport} · ${court}`,
      text: message,
      file: file ?? null,
    });
    if (result === 'shared') onClose();
    else if (result === 'failed' || result === 'unsupported') await copy();
  }

  async function copy() {
    if (await copyText(message)) {
      setCopied(true);
      toast.show({ id: 'invite-message', message: 'Message copied', icon: Copy });
    } else {
      toast.show({
        id: 'invite-message',
        message: "We couldn't copy it. Select the message and copy it yourself.",
        icon: Copy,
      });
    }
  }

  function save() {
    if (!file) return;
    downloadFile(file);
    toast.show({ id: 'invite-image', message: 'Image saved', icon: Download });
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title="Invite friends"
      description="Send this card to the friends you're playing with."
      size="sm"
      footer={
        <>
          {shareable && (
            <Button leadingIcon={Share2} loading={drawing} onClick={() => void share()}>
              Share
            </Button>
          )}
          {file && (
            <Button
              variant={shareable ? 'secondary' : 'primary'}
              leadingIcon={Download}
              onClick={save}
            >
              Save image
            </Button>
          )}
          <Button
            variant={shareable || file ? 'ghost' : 'primary'}
            leadingIcon={copied ? Check : Copy}
            onClick={() => void copy()}
          >
            {copied ? 'Copied' : 'Copy message'}
          </Button>
        </>
      }
    >
      <InviteCardPreview model={model} />
      <p className="mt-4 rounded-lg bg-offwhite px-4 py-3 text-[0.9375rem] whitespace-pre-line text-slate select-all [overflow-wrap:anywhere]">
        {message}
      </p>
    </Sheet>
  );
}

/** On-screen version of the card picture (same layout, live text for screen readers). */
export function InviteCardPreview({ model }: { model: InviteCardModel }) {
  return (
    <figure
      aria-label={inviteCardAlt(model)}
      className="relative mx-auto aspect-[4/5] w-full max-w-[18rem] overflow-hidden rounded-2xl bg-gradient-to-br from-au-red to-[#3f0809] p-5 text-white shadow-lg"
    >
      {/* Faint court lines, as on the picture. */}
      <div
        aria-hidden="true"
        className="absolute inset-x-[11%] top-[35%] bottom-[-4%] border-2 border-white/10"
      >
        <div className="absolute inset-x-0 top-1/2 border-t-2 border-white/10" />
        <div className="absolute inset-y-0 left-1/2 border-l-2 border-white/10" />
      </div>
      <div className="relative flex h-full flex-col">
        <Wordmark />
        <p className="mt-auto text-[0.6875rem] font-bold tracking-wider text-[#dcc69b]">
          YOU&apos;RE INVITED TO PLAY
        </p>
        <p className="truncate font-display text-[2.25rem] leading-tight font-bold">
          {model.sport}
        </p>
        <p className="truncate text-lg font-semibold text-white/90">{model.court}</p>
        <div className="mt-4 rounded-xl bg-white px-4 py-3 shadow-md">
          <p className="truncate text-sm font-semibold text-ink">{model.day}</p>
          <p className="truncate text-2xl font-bold text-au-red">{model.time}</p>
        </div>
        <p className="mt-4 truncate text-xs font-semibold text-white/80">
          {model.host ? `${model.host} booked the whole court` : 'The whole court is booked'} · See
          you there
        </p>
      </div>
    </figure>
  );
}
