import { ChevronLeft } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Card } from '@/components/ui';

/**
 * Values the sports office and AU legal still have to give (issue #103). Each one is a
 * `{{TO_CONFIRM: ...}}` marker so `grep -rn "TO_CONFIRM" frontend/src docs` finds every gap;
 * filling one in is a text-only change to this block. Keep the notice text below in step with
 * docs/07-operations/privacy-and-data.md.
 */
const NOTICE = {
  version: '0.1 (draft, not yet approved)',
  effective:
    '{{TO_CONFIRM: effective date, after approval by the sports office manager and AU legal}}',
  officeEmail: '{{TO_CONFIRM: sports office request inbox address}}',
  grievanceName: '{{TO_CONFIRM: AU legal / data protection contact name}}',
  grievanceEmail: '{{TO_CONFIRM: AU legal / data protection contact email}}',
  bookingRecordsKept: '{{TO_CONFIRM: how long booking records are kept, decided in #109}}',
} as const;

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <Card as="section" padding="lg" className="mt-4" aria-labelledby={id}>
      <h2 id={id} className="text-lg font-bold text-ink">
        {title}
      </h2>
      <div className="mt-3 flex flex-col gap-3 text-[1.0625rem] text-ink">{children}</div>
    </Card>
  );
}

const List = ({ items }: { items: ReactNode[] }) => (
  <ul className="ml-5 flex list-disc flex-col gap-2 marker:text-au-red">
    {items.map((item, i) => (
      <li key={i} className="pl-1">
        {item}
      </li>
    ))}
  </ul>
);

/** Public privacy notice (`/privacy`, works signed out). English only for V1. */
export default function PrivacyPage() {
  return (
    <main id="main" className="min-h-dvh bg-canvas">
      <div className="mx-auto max-w-2xl px-4 py-8 md:py-12">
        <Link to="/" className="inline-flex min-h-11 items-center gap-1 font-semibold text-au-red">
          <ChevronLeft aria-hidden="true" size={20} strokeWidth={2} />
          Back to AU Sports Booking
        </Link>
        <h1 className="mt-4 font-display text-3xl leading-tight font-bold text-ink md:text-4xl">
          How we use your data
        </h1>
        <p className="mt-3 text-[1.0625rem] text-slate">
          Version {NOTICE.version}. In force from {NOTICE.effective}.
        </p>

        <Section id="who" title="Who we are">
          <p>
            This app is run by the Ahmedabad University (AU) sports office so you can book sports
            courts. The sports office decides what data we keep and why.
          </p>
        </Section>

        <Section id="collect" title="What we collect and why">
          <List
            items={[
              'Your name and your @ahduni.edu.in email, from your Google sign-in. So we know who is booking.',
              'Your programme and the year you joined (and, if you give it, your graduation year). So staff can check them against your ID card.',
              'Photos of the front and back of your AU ID card. So staff can confirm you are an AU student. You must tick a box to agree before you send them.',
              'The date you agreed to us keeping the photos.',
              'Your ID check: whether it was approved, when, and by whom.',
              'Your bookings: court, time, and whether you played, did not turn up or cancelled (and why).',
              'Emails we send you about your bookings and ID check, and a record of what staff did to your account.',
              'Technical logs of requests to the app, with your account and IP address, kept for a short time to keep the app running safely.',
            ]}
          />
          <p>
            We do not collect your phone number, enrolment number or location. There is no
            advertising or analytics tracking, and fonts and icons come from our own server. The
            only cookies are the ones that keep you signed in and protect your forms. They are
            needed for the app to work, so there is no cookie banner. Google is the only other
            company involved: it signs you in, and our emails are sent through a Gmail account for
            now.
          </p>
        </Section>

        <Section id="see" title="Who can see it">
          <List
            items={[
              'Other students never see your name. When you look at a court, you only see how many spots are booked (for example “2 of 4 booked”), never who booked them.',
              'Your ID card photos are shown only to the sports office staff who check IDs (Reception admins and Super admins). They are never shown to other students and are not on any public web address.',
              'Sports office staff can see your name, email, programme, year and booking history so they can run the courts.',
              'Super admins can also see the activity log of what staff did.',
            ]}
          />
          <p>
            Photos are saved as compressed images on a private disk of the AU sports server. Nobody
            outside the people above sees them.
          </p>
        </Section>

        <Section id="keep" title="How long we keep it">
          <p>
            Your ID card photos, name, email and other details are deleted 6 months after your
            access ends (when your ID check runs out or is withdrawn and you do not renew). If you
            renew, the 6 months start again from the next time your access ends.
          </p>
          <p>
            Booking records and the staff activity log are kept for now. Period:{' '}
            {NOTICE.bookingRecordsKept}. Request logs are kept for 30 days. Backups are encrypted,
            kept away from the server, and old ones disappear after about 5 weeks.
          </p>
          <p>
            You can ask for your ID photos to be deleted earlier (see below). When you renew your
            access (every 6 months) you will be asked to accept these terms again.
          </p>
        </Section>

        <Section id="choices" title="Your choices">
          <List
            items={[
              'See and correct your details: your name and email come from Google; ask the sports office to fix your programme or year.',
              <>
                Ask us to delete your ID photos, or take back your consent: write to{' '}
                <strong>{NOTICE.officeEmail}</strong> from your own @ahduni.edu.in email. We aim to
                do it within 7 days and tell you when it is done.
              </>,
              'What happens then: your photos are deleted, and any bookings you have coming up are cancelled (you get an email about them). Copies in encrypted backups disappear within about 5 weeks. To book again you must upload new photos and agree again.',
            ]}
          />
        </Section>

        <Section id="contact" title="Contact and complaints">
          <p>
            Questions or requests: the sports office at <strong>{NOTICE.officeEmail}</strong>, or
            visit the sports office (ground floor, SAC).
          </p>
          <p>
            Complaints: AU’s legal / data protection contact,{' '}
            <strong>{NOTICE.grievanceName}</strong>, <strong>{NOTICE.grievanceEmail}</strong>. If
            you are not happy with the answer, you may complain to the Data Protection Board of
            India.
          </p>
        </Section>
      </div>
    </main>
  );
}
