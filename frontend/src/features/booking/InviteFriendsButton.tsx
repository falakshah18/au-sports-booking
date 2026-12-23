import { Check, Copy, Download, Share2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useSession } from '@/auth/useSession';
import auLogo from '@/assets/brand/au-logo.webp';
import { sportMeta } from '@/components/brand/sportMeta';
import { Button, Sheet, useToast, type ButtonSize, type ButtonVariant } from '@/components/ui';
import {
  CARD,
  CARD_HEIGHT,
  CARD_WIDTH,
  inviteAddress,
  inviteCardAlt,
  inviteDetails,
  inviteHostLine,
  invitePhoto,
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
      closeOnBack
      variant="native"
      eyebrow="Share your booking"
      title="Invite friends"
      description="The whole court is yours. Send this card to the friends you're playing with."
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
      <p className="mt-5 text-[0.8125rem] text-slate">Message</p>
      <p className="mt-1.5 rounded-md border border-line bg-white px-3.5 py-3 text-[0.875rem] leading-relaxed whitespace-pre-line text-charcoal select-all [overflow-wrap:anywhere]">
        {message}
      </p>
    </Sheet>
  );
}

/** Picture pixels (1080 wide) → container width units, so the preview scales the card exactly. */
const u = (px: number) => `${(px / 10.8).toFixed(3)}cqw`;

/** On-screen version of the card picture: the same layout (`CARD`), with live text. */
export function InviteCardPreview({ model }: { model: InviteCardModel }) {
  const meta = sportMeta(model.sport);
  const picture = invitePhoto(model.sport);
  const M = CARD.margin;
  const top = (baseline: number, size: number) => u(baseline - size * 0.8);
  return (
    <figure
      aria-label={inviteCardAlt(model)}
      className="@container mx-auto w-full max-w-[19rem] overflow-hidden rounded-[10px] border border-line bg-paper shadow-[0_1px_2px_rgba(30,34,34,0.06),0_12px_28px_-16px_rgba(30,34,34,0.35)]"
    >
      <div
        aria-hidden="true"
        className="relative"
        style={{ aspectRatio: `${CARD_WIDTH} / ${CARD_HEIGHT}` }}
      >
        <div
          className="absolute overflow-hidden bg-[#efebe5]"
          style={{
            left: u(M),
            right: u(M),
            top: u(CARD.photo.y),
            height: u(CARD.photo.h),
            borderRadius: u(CARD.photo.radius),
          }}
        >
          {picture.src ? (
            <img
              src={picture.src}
              alt=""
              width={952}
              height={640}
              className="block size-full object-cover saturate-[.94] contrast-[1.04]"
              style={{ objectPosition: picture.focus }}
            />
          ) : (
            <span
              className="grid size-full place-items-center font-display text-au-red"
              style={{ fontSize: u(180) }}
            >
              {meta.initials}
            </span>
          )}
        </div>
        <p
          className="absolute leading-none text-slate"
          style={{ left: u(M), top: top(CARD.invitedBaseline, 34), fontSize: u(34) }}
        >
          You&apos;re invited to play
        </p>
        <p
          className="absolute truncate font-display leading-none text-ink"
          style={{
            left: u(M - 3),
            right: u(M),
            top: top(CARD.sportBaseline, 112),
            fontSize: u(model.sport.length > 12 ? 96 : 120),
          }}
        >
          {model.sport}
        </p>
        <div
          className="absolute border-y border-line"
          style={{
            left: u(M),
            right: u(M),
            top: u(CARD.rule1),
            height: u(CARD.rule2 - CARD.rule1 + 2),
          }}
        >
          <dl className="grid h-full grid-cols-3 content-center" style={{ gap: u(24) }}>
            {inviteDetails(model).map(([label, value]) => (
              <div key={label} className="min-w-0">
                <dt className="leading-none text-slate" style={{ fontSize: u(28) }}>
                  {label}
                </dt>
                <dd
                  // Two lines rather than "Badminton Co…": the court number is the key detail.
                  className="line-clamp-2 leading-[1.1] font-semibold break-words text-ink"
                  style={{ fontSize: u(40), marginTop: u(16) }}
                >
                  {value}
                </dd>
              </div>
            ))}
          </dl>
        </div>
        <p
          className="absolute truncate leading-none text-slate"
          style={{ left: u(M), right: u(M), top: top(CARD.hostBaseline, 30), fontSize: u(30) }}
        >
          {inviteHostLine(model, meta.where || null)}
        </p>
        <div
          className="absolute flex items-end justify-between"
          style={{ left: u(M), right: u(M), top: u(CARD.logo.y), height: u(CARD.logo.h) }}
        >
          <img src={auLogo} alt="" className="h-full w-auto" />
          {inviteAddress() && (
            <span
              className="leading-none font-semibold text-au-red"
              style={{ fontSize: u(26), marginBottom: u(10) }}
            >
              {inviteAddress()}
            </span>
          )}
        </div>
      </div>
    </figure>
  );
}
