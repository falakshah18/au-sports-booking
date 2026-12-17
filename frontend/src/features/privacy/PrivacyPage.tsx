import { ChevronLeft } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Card } from '@/components/ui';
import { env } from '@/lib/env';

/**
 * Values the sports office and AU legal still have to give (issue #103). Each one is a
 * `{{TO_CONFIRM: ...}}` marker so `grep -rn "TO_CONFIRM" frontend/src docs` finds every gap;
 * filling one in is a text-only change to this block. While any marker is left the version must
 * say "draft" (a test checks). Keep the notice text below in step with
 * docs/07-operations/privacy-and-data.md; backend/tests/unit/test_privacy_notice.py checks the
 * claims the backend decides (email copies period, cookies, who sees photos, no phone or birth
 * date).
 *
 * The grievance contact is NOT in this file: it comes from configuration
 * (`VITE_PRIVACY_CONTACT_EMAIL`, built from the root `.env` `PRIVACY_CONTACT_EMAIL`; the API
 * refuses to start in production without it). Decision of 17 Dec 2026 (reverses the 14 Dec H5
 * decision for now): interim value is the Super admin's address; it must become an official AU
 * legal / privacy address before launch. Unset shows a visible "not configured" state.
 *
 * Decisions: F5 (English only for V1; approved by the sports office manager and AU legal), H5
 * (students under 18 are covered explicitly and AU legal must say whether a parent or guardian
 * must agree: a launch blocker), F6 (requests at the sports office until it has an inbox it
 * reads; never the team's Gmail), A2/G28/G29 (retention), F10 (no phone), R7 (faculty and staff
 * who play use the same flow).
 */
const NOTICE = {
  version: '0.1 (draft, not yet approved)',
  effective:
    '{{TO_CONFIRM: effective date, after the sports office manager and AU legal approve this notice}}',
  officeInbox:
    "{{TO_CONFIRM: the sports office's request inbox, an address the office reads (never the team's Gmail)}}",
  under18Answer:
    "{{TO_CONFIRM: AU legal's written answer: must a parent or guardian also agree (verifiable parental consent) before a student under 18 sends ID card photos? Launch blocker}}",
} as const;

/** The configured grievance address as a mail link, or a visible gap while it is not set. */
function GrievanceContact({ email }: { email: string }) {
  if (!email) {
    return (
      <strong>
        {'{{TO_CONFIRM: grievance contact not configured yet (set PRIVACY_CONTACT_EMAIL)}}'}
      </strong>
    );
  }
  return (
    <a className="font-semibold break-all text-au-red underline" href={`mailto:${email}`}>
      {email}
    </a>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <Card as="section" padding="lg" className="mt-4" aria-labelledby={id}>
      <h2 id={id} className="scroll-mt-4 text-lg font-bold text-ink">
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

/** Public privacy notice (`/privacy`, works signed out and at every stage). English only for V1. */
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

        <Section id="who-we-are" title="Who we are">
          <p>
            This app is run by the Ahmedabad University (AU) sports office so that students, faculty
            and staff who play can book sports courts. The sports office decides what data we keep
            and why.
          </p>
        </Section>

        <Section id="what-we-collect" title="What we collect and why">
          <List
            items={[
              'Your name and your @ahduni.edu.in email, from your Google sign-in. So we know who is booking.',
              'Your programme, the year you joined and your graduation year. So staff can check them against your ID card.',
              'Photos of the front and back of your AU ID card. So staff can confirm you are a current AU student, faculty or staff member. You must tick a box to agree before you send them.',
              'When you agreed to us keeping the photos, and when and which version of the terms and conditions you accepted.',
              'Your ID check: whether it was approved and until when, who decided, and the reason, if it was rejected or your access was stopped.',
              'Your bookings: court, time, and whether you played, did not turn up or cancelled (and why).',
              'Emails we send you about your bookings and ID check, and a record of what staff did to your account.',
              'Technical logs of requests to the app, with your account and IP address, kept for a short time to keep the app running safely.',
            ]}
          />
          <p>
            We do not collect your phone number, enrolment number, date of birth or location. There
            is no advertising or analytics tracking, and fonts and icons come from our own server.
            The only cookies are the one that keeps you signed in and the one that protects your
            forms. They are needed for the app to work, so there is no cookie banner. Google is the
            only other company involved: it signs you in, and our emails are sent through a Gmail
            account for now.
          </p>
        </Section>

        <Section id="who-can-see" title="Who can see it">
          <List
            items={[
              'Other students never see your name. When you look at a court, you only see how many spots are booked (for example “2 of 4 booked”), never who booked them.',
              'Your ID card photos are shown only to the sports office staff who check IDs (Super admins, and Reception admins when the office lets them check IDs). They are never shown to other students and are not on any public web address.',
              'Sports office staff can see your name, email, programme, years and booking history so they can run the courts.',
              'Super admins can also see the activity log of what staff did.',
            ]}
          />
          <p>
            Photos are saved as compressed images on a private disk of the AU sports server. Nobody
            outside the people above sees them.
          </p>
        </Section>

        <Section id="how-long" title="How long we keep it">
          <p>
            Your ID card photos, name, email and other details are deleted 6 months after your
            access ends (when your ID check runs out, or your access is stopped, and you do not
            renew). If you renew, the 6 months start again from the next time your access ends.
          </p>
          <p>
            If your ID is never approved, your details and photos are deleted 6 months after your
            last upload or rejection (or your last sign-in, if you never sent photos).
          </p>
          <p>
            Your bookings and the staff activity log are kept so the sports office can run and check
            the courts, but once your details are deleted they are no longer linked to your name or
            email.
          </p>
          <p>
            Copies of the emails we send you are deleted after 90 days. Request logs are kept for 30
            days. Backups are encrypted, kept away from the server, and old ones disappear after
            about 5 weeks, so anything deleted is gone from the backups within that time.
          </p>
          <p>
            You can ask for your ID photos to be deleted earlier (see below). Everyone checks their
            ID again every 6 months and accepts the terms and conditions again each time.
          </p>
        </Section>

        <Section id="your-choices" title="Your choices">
          <List
            items={[
              'See and correct your details: your name and email come from Google; ask the sports office to fix your programme or years.',
              <>
                Ask us to delete your ID photos, or take back your consent: visit the sports office
                (ground floor, SAC) and bring your AU ID card. Once the office has an inbox for
                these requests you can also write to <strong>{NOTICE.officeInbox}</strong> from your
                own @ahduni.edu.in email. We aim to do it within 7 days and tell you when it is
                done.
              </>,
              'What happens then: your photos are deleted, and any bookings you have coming up are cancelled (you get an email about them). Copies in encrypted backups disappear within about 5 weeks. To book again you must upload new photos and agree again.',
              'Please don’t reply to our emails: nobody reads the replies yet. Visit the sports office instead.',
            ]}
          />
        </Section>

        <Section id="under-18" title="If you are under 18">
          <p>
            This section is for students under 18 (for example, some first-year undergraduates).
            Everything in this notice applies to you: we collect the same details, use them only to
            check your ID and run the courts, and delete them on the same schedule. We never track
            you or show you advertising.
          </p>
          <p>
            We don’t ask for your date of birth. Whether a parent or guardian must also agree before
            you send your ID card photos is being confirmed with AU’s legal office:{' '}
            <strong>{NOTICE.under18Answer}</strong>
          </p>
        </Section>

        <Section id="contact" title="Contact and complaints">
          <p>
            Questions or requests: visit the sports office (ground floor, SAC). Once it has an inbox
            for these requests: <strong>{NOTICE.officeInbox}</strong>.
          </p>
          <p>
            Complaints: write to <GrievanceContact email={env.privacyContactEmail} />. If you are
            not happy with the answer, you may complain to the Data Protection Board of India.
          </p>
        </Section>
      </div>
    </main>
  );
}
